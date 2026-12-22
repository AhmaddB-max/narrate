"use client";

import { toast } from "sonner";
import { logDiag, registerDiagnosticsSection } from "@/lib/diagnostics";
import { isNativeApp } from "@/lib/platform/native";
import { usePlayerStore, type PlayerStatus } from "@/lib/store/player-store";
import { useProgressStore } from "@/lib/store/progress-store";
import { useSettingsStore } from "@/lib/store/settings-store";
import type { NarrationIndex } from "@/lib/text/narration";
import type { SpokenSentence } from "@/lib/text/pronounce";
import { usePronunciationStore } from "@/lib/store/pronunciation-store";
import { BookSpeech, tokenTimes } from "../speech-plan";
import { estimateWords, isClipTiming, nextWordChange, wordAt, wordTimes, type ClipTiming, type WordTime } from "../timing";
import { useKokoroStore } from "../kokoro/engine";
import { useOfflineStore } from "../kokoro/offline";
import { DEFAULT_KOKORO_VOICE } from "../kokoro/voices";
import {
  NarrateAudio,
  type NativeModelInfo,
  type NativeNeedSectionsEvent,
  type NativeOfflineInfo,
  type NativePlanReply,
  type NativeProgressEvent,
  type NativeSnapshot,
  type NativeStateEvent,
} from "./bridge";
import { nativePlan, sectionJson, type NativePlan } from "./speech";

/**
 * The narration controller's path for the iPhone app: the whole book goes to
 * the native side, which plays it on its own (so it keeps going with the screen
 * locked), and this mirrors what it reports into the same stores the web
 * player uses (highlighting, auto-scroll, progress, the narrator's download
 * state, offline saving). Commands are sent in order, one after another.
 *
 * Turning text into sounds happens here (`BookSpeech`), because the native side
 * has no text rules of its own. iOS stops this page when the screen is locked,
 * so the whole book's plan is sent as soon as it's ready, section by section,
 * the listener's part first. The native side stores it; opened again, only one
 * section is sent, to check that it would still sound the same.
 */

interface BookInfo {
  id: string;
  index: NarrationIndex;
  meta: { title: string; author?: string; chapterTitles: string[] };
  start: number;
  /** (Pauses are part of the plan now.) */
  pauseAfterMs?: (i: number) => number;
  /** The words of sentence i with a guess of what is said for each (used until the real times are here). */
  sentence: (i: number) => SpokenSentence;
  /** Changes when your pronunciations change (the book is sent again). */
  version: number;
}

interface ControllerHooks {
  /** Is the native narrator the voice in use right now? */
  isActive: () => boolean;
  onError: (err: Error) => void;
}

/** The open book as the current voice speaks it. */
interface Speech {
  bookId: string;
  book: BookSpeech;
  plan: NativePlan;
  /** Sections the native side still needs. */
  missing: Set<number>;
  /** The listener's place: sections from there on go first. */
  near: number;
  /** One section has been sent, so a stored plan has been checked. */
  checked: boolean;
  sending: boolean;
}

/** Fewer sentences of old audio than this aren't worth a message. */
const WORTH_MENTIONING = 40;

class NativeNarration {
  private started = false;
  private book: BookInfo | null = null;
  private attached: { id: string; index: NarrationIndex; version: number; voice: string } | null = null;
  private speech: Speech | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private hooks: ControllerHooks | null = null;
  /** Word times per sentence: real ones from the stored clip's durations, or an estimate until they arrive. */
  private words = new Map<number, { times: WordTime[]; real: boolean; seconds: number }>();
  private asked = new Set<number>();
  private lastState: string | null = null;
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
    void NarrateAudio.addListener("needSections", (e) => this.onNeedSections(e));
    void NarrateAudio.addListener("improved", (e) => {
      if (e.sentences >= WORTH_MENTIONING && this.book?.id === e.bookId) toast("Improved narration", { description: "This book's audio is being made again." });
    });
    registerDiagnosticsSection(async () => (await NarrateAudio.diagnostics()).text);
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

  private voice(): string {
    return useSettingsStore.getState().voices.kokoro ?? DEFAULT_KOKORO_VOICE;
  }

  /** Work out (lazily) how the book is spoken with this voice and your pronunciations. */
  private speak(b: BookInfo, voice: string): Speech {
    const overrides = usePronunciationStore.getState().entries;
    const book = new BookSpeech(b.index.segments, { voice, overrides });
    this.speech = { bookId: b.id, book, plan: nativePlan(book, b.index.segments, overrides), missing: new Set(), near: 0, checked: false, sending: false };
    this.words.clear();
    this.asked.clear();
    return this.speech;
  }

  private ensureAttached() {
    const b = this.book;
    const a = this.attached;
    const voice = this.voice();
    const sameBook = b && a?.id === b.id && a.index === b.index;
    if (!b || (sameBook && a.version === b.version && a.voice === voice)) return;
    this.attached = { id: b.id, index: b.index, version: b.version, voice };
    const speech = this.speak(b, voice);
    if (sameBook) {
      void this.replan(speech);
      return;
    }
    void this.run("loadBook", async () => {
      const s = useSettingsStore.getState();
      const p = usePlayerStore.getState();
      const segs = b.index.segments;
      const reply = await NarrateAudio.loadBook({
        bookId: b.id,
        texts: segs.map((x) => x.text),
        blockEnds: segs.map((x) => (x.endsBlock || x.isHeading ? 1 : 0)),
        headings: segs.map((x) => (x.isHeading ? 1 : 0)),
        chapters: segs.map((x) => x.chapterIndex),
        chapterTitles: b.meta.chapterTitles,
        title: b.meta.title,
        author: b.meta.author,
        startIndex: p.bookId === b.id ? p.index : b.start,
        startUpdatedAt: useProgressStore.getState().progress[b.id]?.updatedAt ?? 0,
        rate: s.rate,
        volume: s.muted ? 0 : s.volume,
        plan: speech.plan,
      });
      logDiag("native-load", undefined, { sentences: segs.length, at: reply.index, state: reply.state, missing: `${reply.missing?.length ?? "?"}/${speech.plan.sectionStarts.length}` });
      this.applySnapshot(reply, true);
      this.planReplied(speech, reply);
    });
  }

  /**
   * Same book, but another voice or other pronunciations: it carries on where it is. The part
   * being heard goes along, so there's no wait for it.
   */
  private replan(speech: Speech) {
    return this.run("setPlan", async () => {
      const at = this.clamp(usePlayerStore.getState().index);
      await speech.book.ensure(at);
      if (this.speech !== speech) return; // changed again meanwhile
      const reply = await NarrateAudio.setPlan({ bookId: speech.bookId, plan: { ...speech.plan, sections: [sectionJson(speech.book, at)] } });
      speech.checked = true;
      this.applySnapshot(reply);
      this.planReplied(speech, reply);
    });
  }

  // ── The book's plan ──────────────────────────────────────────────────────

  private planReplied(speech: Speech, reply: NativePlanReply) {
    if (this.speech !== speech) return;
    speech.missing = new Set(reply.missing);
    speech.near = this.clamp(reply.index);
    void this.sendSections(speech);
  }

  private onNeedSections(e: NativeNeedSectionsEvent) {
    const speech = this.speech;
    if (!speech || speech.bookId !== e.bookId || speech.plan.key !== e.planKey) return;
    speech.missing = new Set(e.missing);
    void this.sendSections(speech);
  }

  /** Prepare and send what's missing, from the listener onwards and then from the start. One at a time, in small slices. */
  private async sendSections(speech: Speech) {
    if (speech.sending) return; // the loop below picks up what changed
    speech.sending = true;
    const { plan, book } = speech;
    try {
      while (this.speech === speech) {
        const p = usePlayerStore.getState();
        if (p.bookId === speech.bookId) speech.near = this.clamp(p.index); // the listener may have moved on
        const here = plan.sectionStarts.findLastIndex((from) => from <= speech.near);
        // The listener's section goes even if it's stored there already: the native side compares
        // it, so a plan made by an earlier version of the app is noticed.
        const next = !speech.checked ? here : ([...speech.missing].sort((a, b) => a - b).find((k) => k >= here) ?? Math.min(...speech.missing));
        if (!Number.isFinite(next)) break;
        const from = plan.sectionStarts[next];
        await book.ensure(from);
        if (this.speech !== speech) return;
        const reply = await NarrateAudio.sendSections({ bookId: speech.bookId, planKey: plan.key, sections: [sectionJson(book, from)] });
        const first = !speech.checked;
        speech.checked = true;
        speech.missing.delete(next);
        // A stored plan was out of date: everything is wanted again.
        if (first) for (const k of reply.missing) if (k !== next) speech.missing.add(k);
      }
      if (this.speech === speech) logDiag("native-plan", undefined, { sections: plan.sectionStarts.length });
    } catch (err) {
      logDiag("error", `Native sendSections: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      speech.sending = false;
    }
  }

  /** The book was closed (or another voice was chosen): stop and let go of it natively. */
  detach() {
    if (!this.started) return;
    this.book = null;
    this.attached = null;
    this.speech = null;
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

  /** Another narrator voice, from the current sentence on. */
  setVoice(voice: string) {
    const b = this.book;
    if (!b || !this.attached || this.attached.voice === voice) return;
    this.attached = { ...this.attached, voice };
    void this.replan(this.speak(b, voice));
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
   * `retry`: the sentence may not be made yet, so a "none" answer is asked again later.
   */
  private requestTimings(i: number, retry: boolean) {
    const b = this.book;
    const speech = this.speech;
    if (!b || !speech || i >= b.index.segments.length || this.asked.has(i) || this.timingsUnavailable) return;
    this.asked.add(i);
    // Not through the command queue: this is a quick read and must not wait behind a play/seek.
    NarrateAudio.wordTimings({ bookId: b.id, index: i })
      .then(async (r) => {
        if (this.speech !== speech) return;
        if (!r?.timing || !isClipTiming(r.timing)) {
          if (retry) this.asked.delete(i); // perhaps not made yet: ask again when it's heard
          return;
        }
        await speech.book.ensure(i);
        const times = this.exactTimes(speech.book, i, r.timing) ?? this.alignedTimes(b, i, r.timing);
        if (times && this.speech === speech) {
          this.words.set(i, { times, real: true, seconds: r.seconds ?? 0 });
          if (this.last?.index === i) this.showWord();
        }
      })
      .catch(() => {
        // An app build without word timings: stop asking, estimates are used.
        this.timingsUnavailable = true;
      });
  }

  /** The sounds were made from these very words, so their times can be counted off. */
  private exactTimes(book: BookSpeech, i: number, timing: ClipTiming): WordTime[] | null {
    const unit = book.unit(i);
    const t = unit && tokenTimes(unit.tokens, unit.phonemes, timing);
    return t?.length ? t.map((x) => ({ start: x.start, end: x.end, t0: x.from, t1: x.to })) : null;
  }

  /** When they don't add up: match them by likeness. */
  private alignedTimes(b: BookInfo, i: number, timing: ClipTiming): WordTime[] | null {
    const s = b.sentence(i);
    const t = wordTimes(s.display, s.words, timing, 0);
    return t.real ? t.times : null;
  }

  private timesFor(i: number, duration: number): WordTime[] {
    const known = this.words.get(i);
    if (known?.real) {
      if (!known.seconds || Math.abs(known.seconds - duration) < 0.05) return known.times;
      // This sentence was made again since (first alone to start sooner, later with its passage): ask once more.
      this.words.delete(i);
      this.asked.delete(i);
      this.requestTimings(i, true);
      return known.times;
    }
    if (known && Math.abs(known.seconds - duration) < 0.5) return known.times;
    const s = this.book?.sentence(i);
    if (!s || !(duration > 0)) return [];
    const times = estimateWords(s.display, s.words, duration, 0.06);
    this.words.set(i, { times, real: false, seconds: duration });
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
            slow: Boolean(o.slow),
            readySeconds: o.readySeconds,
          },
        },
        paused,
      };
    });
  }
}

export const nativeNarration = new NativeNarration();
