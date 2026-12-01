"use client";

import { logDiag, registerDiagnosticsSection } from "@/lib/diagnostics";
import { isNativeApp } from "@/lib/platform/native";
import { usePlayerStore, type PlayerStatus } from "@/lib/store/player-store";
import { useProgressStore } from "@/lib/store/progress-store";
import { useSettingsStore } from "@/lib/store/settings-store";
import type { NarrationIndex } from "@/lib/text/narration";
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
}

interface ControllerHooks {
  /** Is the native narrator the voice in use right now? */
  isActive: () => boolean;
  onError: (err: Error) => void;
}

class NativeNarration {
  private started = false;
  private book: BookInfo | null = null;
  private attached: { id: string; index: NarrationIndex } | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private hooks: ControllerHooks | null = null;
  private wordStarts = new Map<number, number[]>();
  private lastState: string | null = null;

  /** Listen to the native side (once). Does nothing outside the app. */
  start() {
    if (this.started || !isNativeApp()) return;
    this.started = true;
    void NarrateAudio.addListener("state", (e) => this.onState(e));
    void NarrateAudio.addListener("progress", (e) => this.onProgress(e));
    void NarrateAudio.addListener("model", (e) => this.onModel(e));
    void NarrateAudio.addListener("offline", (e) => this.onOffline(e));
    registerDiagnosticsSection(async () => (await NarrateAudio.diagnostics()).text);
    void NarrateAudio.modelStatus()
      .then((m) => this.onModel(m))
      .catch(() => {});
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
    if (!b || (this.attached?.id === b.id && this.attached.index === b.index)) return;
    this.attached = { id: b.id, index: b.index };
    this.wordStarts.clear();
    void this.run("loadBook", async () => {
      const s = useSettingsStore.getState();
      const p = usePlayerStore.getState();
      const segs = b.index.segments;
      const snap = await NarrateAudio.loadBook({
        bookId: b.id,
        texts: segs.map((x) => x.text),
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
    });
  }

  /** The book was closed (or another voice was chosen): stop and let go of it natively. */
  detach() {
    if (!this.started) return;
    this.book = null;
    this.attached = null;
    this.wordStarts.clear();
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

  saveOffline(bookId: string) {
    void this.run("saveBookOffline", async () => this.onOffline(await NarrateAudio.saveBookOffline({ bookId })));
  }

  stopSaving(bookId: string) {
    void this.run("stopSaving", async () => this.onOffline(await NarrateAudio.stopSaving({ bookId })));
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
    if (p.status !== "playing" || !useSettingsStore.getState().wordHighlight || !(e.duration > 0)) return;
    const text = this.book?.index.segments[i]?.text;
    if (!text) return;
    // Estimate the word from how far into the sentence the audio is.
    let starts = this.wordStarts.get(i);
    if (!starts) {
      starts = [];
      for (const m of text.matchAll(/\S+/g)) starts.push(m.index ?? 0);
      this.wordStarts.set(i, starts);
    }
    if (!starts.length) return;
    const approx = Math.min(1, Math.max(0, e.position / e.duration)) * text.length;
    let w = 0;
    for (let k = 0; k < starts.length; k++) if (starts[k] <= approx) w = k;
    const start = starts[w];
    const end = Math.max(start + 1, (starts[w + 1] ?? text.length + 1) - 1);
    const word = usePlayerStore.getState().word;
    if (!word || word[0] !== start || word[1] !== end) usePlayerStore.setState({ word: [start, end] });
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
        jobs: { ...s.jobs, [o.bookId]: { done: o.done, total: o.total, running: o.running, voice: o.voice, auto: true } },
        paused,
      };
    });
  }
}

export const nativeNarration = new NativeNarration();
