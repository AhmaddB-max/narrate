"use client";

import { logDiag, registerDiagnosticsSection } from "@/lib/diagnostics";
import { isNativeApp } from "@/lib/platform/native";
import { usePlayerStore, type PlayerStatus } from "@/lib/store/player-store";
import { useProgressStore } from "@/lib/store/progress-store";
import { useSettingsStore } from "@/lib/store/settings-store";
import type { NarrationIndex } from "@/lib/text/narration";
import { nativeLexicon, type SpokenSentence } from "@/lib/text/pronounce";
import { estimateWords, isClipTiming, nextWordChange, wordAt, wordTimes, type WordTime } from "../timing";
import { useKokoroStore } from "../kokoro/engine";
import { useOfflineStore } from "../kokoro/offline";
import { DEFAULT_KOKORO_VOICE } from "../kokoro/voices";
import { NarrateAudio, type NativeModelInfo, type NativeOfflineInfo, type NativeProgressEvent, type NativeSnapshot, type NativeStateEvent } from "./bridge";

/**
 * The narration controller's path for the iPhone app: the whole book goes to
 * the native side, which plays it on its own (so it keeps going with the screen
 * locked), and this mirrors what it reports into the same stores the web
 * player uses (highlighting, auto-scroll, progress, the narrator's download
 * state, offline saving). Commands are sent in order, one after another.
 */

interface BookInfo {
  id: string;
  index: NarrationIndex;
  meta: { title: string; author?: string; chapterTitles: string[] };
  start: number;
  pauseAfterMs: (i: number) => number;
  /** What the narrator reads for sentence i, and its words. */
  sentence: (i: number) => SpokenSentence;
  /** Changes when your pronunciations change (the book is sent again). */
  version: number;
}

interface ControllerHooks {
  /** Is the native narrator the voice in use right now? */
  isActive: () => boolean;
  onError: (err: Error) => void;
}

class NativeNarration {
  private started = false;
  private book: BookInfo | null = null;
  private attached: { id: string; index: NarrationIndex; version: number } | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private hooks: ControllerHooks | null = null;
  /** Word times per sentence: real ones from the stored clip's durations, or an estimate until they arrive. */
  private words = new Map<number, { times: WordTime[]; real: boolean }>();
  private asked = new Set<number>();
  private lastState: string | null = null;
  private lexiconSent: Promise<unknown> | null = null;
  /** Last position report, to move the highlight on between reports (they come at most twice a second). */
  private last: { index: number; position: number; duration: number; at: number } | null = null;
  /** Timer for the next word: one wake-up per word, none while the page is hidden. */
  private wordTimer: ReturnType<typeof setTimeout> | null = null;
  private timingsUnavailable = false;

  /** Listen to the native side (once). Does nothing outside the app. */
  start() {
    if (this.started || !isNativeApp()) return;
    this.started = true;
    void NarrateAudio.addListener("state", (e) => this.onState(e));
    void NarrateAudio.addListener("progress", (e) => this.onProgress(e));
    void NarrateAudio.addListener("model", (e) => this.onModel(e));
    void NarrateAudio.addListener("offline", (e) => this.onOffline(e));
    registerDiagnosticsSection(async () => (await NarrateAudio.diagnostics()).text);
    this.sendLexicon();
    this.sendPowerPolicy();
    useSettingsStore.subscribe((s, prev) => {
      if (s.backgroundSave !== prev.backgroundSave) this.sendPowerPolicy();
    });
    // Hidden (app in the background, screen locked): no word work. Visible again: catch up at once.
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") this.stopFollowing();
      else this.showWord();
    });
    void NarrateAudio.modelStatus()
      .then((m) => this.onModel(m))
      .catch(() => {});
  }

  /**
   * Give the native voice Narrate's pronunciation dictionary (once per launch;
   * the native side also keeps it, so it applies before the page is awake):
   * common inflected words FluidAudio would otherwise guess ("countries"), and
   * the alternative readings of heteronyms ("we live" vs "a live show").
   */
  private sendLexicon() {
    // Sent directly, not through the command queue: loadBook (queued) waits for it.
    this.lexiconSent ??= nativeLexicon()
      .then((entries) => NarrateAudio.setLexicon({ entries }))
      .catch((err: unknown) => logDiag("error", `Native setLexicon: ${err instanceof Error ? err.message : String(err)}`));
    return this.lexiconSent;
  }

  /** "Save the whole book in the background" lives natively too, so it applies while the page sleeps. */
  private sendPowerPolicy() {
    const backgroundSave = useSettingsStore.getState().backgroundSave;
    NarrateAudio.setPowerPolicy({ backgroundSave }).catch((err: unknown) =>
      // An app build from before this setting: it keeps saving as it always did.
      logDiag("error", `Native setPowerPolicy: ${err instanceof Error ? err.message : String(err)}`),
    );
  }

  bind(hooks: ControllerHooks) {
    this.hooks = hooks;
  }

  /** Commands run strictly in order (a play never overtakes the book it plays). */
  private run<T>(label: string, fn: () => Promise<T>): Promise<T | undefined> {
    const p = this.chain.then(fn).catch((err: unknown) => {
      logDiag("error", `Native ${label}: ${err instanceof Error ? err.message : String(err)}`);
      return undefined;
    });
    this.chain = p;
    return p;
  }

  // ── Book ─────────────────────────────────────────────────────────────────

  /** Remember the open book; send it to the native side now if the native narrator is in use. */
  setBook(book: BookInfo, sendNow: boolean) {
    this.start();
    this.book = book;
    if (sendNow) this.ensureAttached();
  }

  private ensureAttached() {
    const b = this.book;
    if (!b || (this.attached?.id === b.id && this.attached.index === b.index && this.attached.version === b.version)) return;
    // Only your pronunciations changed: the same book with some sentences reworded. Keep playing from here.
    const resume = this.attached?.id === b.id && this.attached.index === b.index && usePlayerStore.getState().status === "playing";
    this.attached = { id: b.id, index: b.index, version: b.version };
    this.words.clear();
    this.asked.clear();
    const lexicon = this.sendLexicon();
    void this.run("loadBook", async () => {
      await lexicon; // the dictionary decides each sentence's stored-audio key, so it comes first
      const s = useSettingsStore.getState();
      const p = usePlayerStore.getState();
      const segs = b.index.segments;
      const spoken = segs.map((_, i) => b.sentence(i));
      const snap = await NarrateAudio.loadBook({
        bookId: b.id,
        texts: spoken.map((x) => x.spoken),
        cacheKeys: spoken.map((x) => x.cacheKey),
        pausesMs: segs.map((_, i) => b.pauseAfterMs(i)),
        chapters: segs.map((x) => x.chapterIndex),
        chapterTitles: b.meta.chapterTitles,
        title: b.meta.title,
        author: b.meta.author,
        startIndex: p.bookId === b.id ? p.index : b.start,
        startUpdatedAt: useProgressStore.getState().progress[b.id]?.updatedAt ?? 0,
        voice: s.voices.kokoro ?? DEFAULT_KOKORO_VOICE,
        rate: s.rate,
        volume: s.muted ? 0 : s.volume,
      });
      logDiag("native-load", undefined, { sentences: segs.length, at: snap.index, state: snap.state });
      this.applySnapshot(snap, true);
      if (resume && snap.state !== "playing") this.applySnapshot(await NarrateAudio.play({ index: usePlayerStore.getState().index }));
    });
  }

  /** The book was closed (or another voice was chosen): stop and let go of it natively. */
  detach() {
    if (!this.started) return;
    this.book = null;
    this.attached = null;
    this.words.clear();
    this.asked.clear();
    this.stopFollowing();
    void this.run("unloadBook", () => NarrateAudio.unloadBook());
  }

  // ── Transport ────────────────────────────────────────────────────────────

  play(index: number) {
    this.ensureAttached();
    void this.run("play", async () => this.applySnapshot(await NarrateAudio.play({ index })));
  }

  pause() {
    if (!this.attached) return;
    void this.run("pause", async () => this.applySnapshot(await NarrateAudio.pause()));
  }

  seek(index: number, play: boolean) {
    this.ensureAttached();
    void this.run("seek", async () => this.applySnapshot(await NarrateAudio.seek({ index, play })));
  }

  setRate(rate: number) {
    void this.run("setRate", () => NarrateAudio.setRate({ rate }));
  }

  setVolume(volume: number) {
    void this.run("setVolume", () => NarrateAudio.setVolume({ volume }));
  }

  setVoice(voice: string) {
    // Another voice has its own audio, so its own word timings.
    this.words.clear();
    this.asked.clear();
    void this.run("setVoice", () => NarrateAudio.setVoice({ voice }));
  }

  setRouting(mode: "auto" | "cpu") {
    void this.run("setRouting", () => NarrateAudio.setRouting({ mode }));
  }

  // ── Model and offline ────────────────────────────────────────────────────

  /** Download (first time) and load the voice model. */
  prepareModel() {
    this.start();
    void this.run("prepareModel", async () => this.onModel(await NarrateAudio.prepareModel()));
  }

  refreshOffline(bookId: string) {
    void this.run("offlineProgress", async () => this.onOffline(await NarrateAudio.offlineProgress({ bookId })));
  }

  /** `force`: save now even if the setting would wait for the charger. */
  saveOffline(bookId: string, force = false) {
    void this.run("saveBookOffline", async () => this.onOffline(await NarrateAudio.saveBookOffline({ bookId, force })));
  }

  stopSaving(bookId: string) {
    void this.run("stopSaving", async () => this.onOffline(await NarrateAudio.stopSaving({ bookId })));
  }

  /** "Prepare whole book now" (the Mac): every sentence, at full speed. */
  prepareBook(bookId: string) {
    this.start();
    void this.run("prepareBook", async () => this.onOffline(await NarrateAudio.prepareBook({ bookId })));
  }

  stopPreparing(bookId: string) {
    void this.run("stopPreparing", async () => this.onOffline(await NarrateAudio.stopPreparing({ bookId })));
  }

  deleteBook(bookId: string) {
    if (!isNativeApp()) return;
    void this.run("deleteBook", () => NarrateAudio.deleteBook({ bookId }));
  }

  // ── Events from the native side ──────────────────────────────────────────

  private active(bookId: string | null): boolean {
    const p = usePlayerStore.getState();
    return Boolean(bookId) && bookId === p.bookId && bookId === this.attached?.id && (this.hooks?.isActive() ?? false);
  }

  private clamp(i: number): number {
    const n = this.book?.index.segments.length ?? 0;
    return Math.min(Math.max(0, i), Math.max(0, n - 1));
  }

  private onState(e: NativeStateEvent) {
    if (!this.active(e.bookId)) return;
    if (e.state !== this.lastState) {
      this.lastState = e.state;
      logDiag("native-state", e.state, { at: e.index, ...(e.error ? { error: e.error } : {}) });
    }
    if (e.state === "error") {
      usePlayerStore.setState({ index: this.clamp(e.index), word: null });
      this.hooks?.onError(new Error(e.error ?? "Narration stopped."));
      return;
    }
    const p = usePlayerStore.getState();
    const status: PlayerStatus = e.state === "idle" ? (p.status === "playing" || p.status === "loading" ? "paused" : p.status) : e.state;
    usePlayerStore.setState({ status, index: this.clamp(e.index), ...(status === "playing" ? {} : { word: null }), ...(status !== "error" ? { error: null } : {}) });
  }

  private applySnapshot(snap: NativeSnapshot, fromLoad = false) {
    if (snap.model) this.onModel(snap.model);
    if (!this.active(snap.bookId)) return;
    if (fromLoad) {
      // Opening the book: take the native side's place (it may be newer than the page's)
      // and, if it kept playing while the page was reloaded, show that.
      const keepGoing = snap.state === "playing" || snap.state === "loading";
      usePlayerStore.setState({ index: this.clamp(snap.index), ...(keepGoing ? { status: snap.state as PlayerStatus } : {}) });
      return;
    }
    this.onState({ bookId: snap.bookId, state: snap.state, index: snap.index, error: snap.error });
  }

  private onProgress(e: NativeProgressEvent) {
    if (!this.active(e.bookId)) return;
    const p = usePlayerStore.getState();
    const i = this.clamp(e.index);
    if (i !== p.index) usePlayerStore.setState({ index: i, word: null });
    this.last = { index: i, position: e.position, duration: e.duration, at: performance.now() };
    this.requestTimings(i, false);
    this.requestTimings(i + 1, true);
    this.showWord();
  }

  /**
   * Ask the native side for a sentence's word timings (stored with its audio), once.
   * `retry`: the sentence may not be generated yet, so a "none" answer is asked again
   * later; for the sentence being heard "none" is final (audio stored before timings existed).
   */
  private requestTimings(i: number, retry: boolean) {
    const b = this.book;
    if (!b || i >= b.index.segments.length || this.asked.has(i) || this.timingsUnavailable) return;
    this.asked.add(i);
    const bookId = b.id;
    // Not through the command queue: this is a quick read and must not wait behind a play/seek.
    NarrateAudio.wordTimings({ bookId, index: i })
      .then((r) => {
        if (this.book?.id !== bookId || !r?.timing || !isClipTiming(r.timing)) {
          if (retry) this.asked.delete(i); // perhaps not generated yet: ask again when it's heard
          return;
        }
        const s = b.sentence(i);
        const t = wordTimes(s.display, s.words, r.timing, 0);
        if (t.real) this.words.set(i, t);
      })
      .catch(() => {
        // An app build without word timings: stop asking, estimates are used.
        this.timingsUnavailable = true;
      });
  }

  private timesFor(i: number, duration: number): WordTime[] {
    const known = this.words.get(i);
    if (known?.real) return known.times;
    if (known && known.times.length && Math.abs((known.times.at(-1)?.t1 ?? 0) - duration) < 0.5) return known.times;
    const s = this.book?.sentence(i);
    if (!s || !(duration > 0)) return [];
    const times = estimateWords(s.display, s.words, duration, 0.06);
    this.words.set(i, { times, real: false });
    return times;
  }

  /**
   * Light the word being said, from the last report moved on by the time since
   * (at the playback speed), and set a timer for when the next word starts.
   */
  private showWord() {
    this.stopFollowing();
    const l = this.last;
    const p = usePlayerStore.getState();
    if (!l || p.status !== "playing" || !useSettingsStore.getState().wordHighlight || !(l.duration > 0) || l.index !== p.index) return;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    const rate = useSettingsStore.getState().rate;
    const t = Math.min(l.duration, l.position + ((performance.now() - l.at) / 1000) * rate);
    const times = this.timesFor(l.index, l.duration);
    const w = wordAt(times, t);
    const next = nextWordChange(times, t);
    if (next !== null) {
      // At most a second without a report-free check, so drift is caught.
      const ms = Math.min(1000, Math.max(15, ((next - t) / Math.max(0.25, rate)) * 1000));
      this.wordTimer = setTimeout(() => {
        this.wordTimer = null;
        this.showWord();
      }, ms);
    }
    const word = p.word;
    if (w < 0) {
      if (word) usePlayerStore.setState({ word: null });
      return;
    }
    const start = times[w].start;
    const end = times[w].end;
    if (!word || word[0] !== start || word[1] !== end) usePlayerStore.setState({ word: [start, end] });
  }

  private stopFollowing() {
    if (this.wordTimer) clearTimeout(this.wordTimer);
    this.wordTimer = null;
  }

  private onModel(m: NativeModelInfo) {
    const prev = useKokoroStore.getState();
    useKokoroStore.setState({
      status: m.status,
      progress: m.progress,
      error: m.error,
      speed: m.speed ?? prev.speed,
      device: undefined,
    });
  }

  private onOffline(o: NativeOfflineInfo | undefined) {
    if (!o) return;
    useOfflineStore.setState((s) => {
      const paused = { ...s.paused };
      if (o.paused) paused[o.bookId] = true;
      else delete paused[o.bookId];
      return {
        jobs: {
          ...s.jobs,
          [o.bookId]: {
            done: o.done,
            total: o.total,
            running: o.running,
            voice: o.voice,
            auto: true,
            held: o.paused ? null : (o.held ?? null),
            preparing: Boolean(o.preparing),
            etaSeconds: o.etaSeconds,
          },
        },
        paused,
      };
    });
  }
}

export const nativeNarration = new NativeNarration();
