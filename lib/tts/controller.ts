"use client";

import { flushDiagnostics, logDiag, registerDiagnosticsContext } from "@/lib/diagnostics";
import { isNativeApp } from "@/lib/platform/native";
import { usePlayerStore } from "@/lib/store/player-store";
import { usePronunciationStore } from "@/lib/store/pronunciation-store";
import { useSettingsStore } from "@/lib/store/settings-store";
import { speakable, type SpokenSentence } from "@/lib/text/pronounce";
import { countWords, splitSentences } from "@/lib/text/sentences";
import { nextBlockStart, prevBlockStart, WORDS_PER_MINUTE, type NarrationIndex } from "@/lib/text/narration";
import { toast } from "sonner";
import { forgetOldClips } from "./kokoro/clip-cache";
import { applyDevicePreference, engineHealth, restartWorker, useKokoroStore } from "./kokoro/engine";
import { DEFAULT_KOKORO_VOICE } from "./kokoro/voices";
import { nativeNarration } from "./native/driver";
import { getProvider } from "./registry";
import { BookSpeech } from "./speech-plan";
import type { ContinuousHandle, ContinuousSource, SpeechHandle, TTSProvider } from "./types";

/**
 * NarrationController — the single owner of "what is being spoken".
 *
 * It sequences sentences through whichever TTS provider is selected, inserts
 * natural pauses (longer after headings and paragraphs), publishes state to
 * the player store for the UI, and reacts to settings changes live.
 *
 * Every speak call gets a generation number. Callbacks from an older
 * generation (a sentence we've since skipped or stopped) are ignored, which is
 * what makes rapid skipping, seeking and provider switching race-free.
 *
 * Providers that support continuous playback (the on-device narrator) play
 * whole runs of sentences on their own; the controller follows along. A
 * watchdog notices when the playhead stops moving and recovers by itself,
 * escalating: nudge the audio, restart the voice worker, read the sentence
 * with the device voice, and on returning to the app resume from the saved
 * sentence. Every step is written to the diagnostics log.
 *
 * In the iPhone app the natural narrator is native: the whole book is handed
 * to it (./native/driver.ts), it plays and recovers on its own, and the
 * controller only sends commands and follows its events.
 */

interface BookMetaForMedia {
  title: string;
  author?: string;
  chapterTitles: string[];
}

/** Pauses for voices that speak sentence by sentence and end each with silence of their own (the narrator's are in ./passages.ts). */
const PAUSE_AFTER_HEADING_MS = 750;
const PAUSE_AFTER_PARAGRAPH_MS = 320;

/** How long the playhead may stand still before the watchdog steps in (visible / hidden page). */
const STALL_PLAYING_MS = { visible: 8_000, hidden: 25_000 } as const;
const STALL_WAITING_MS = { visible: 20_000, hidden: 45_000 } as const;
/** Tell people their saved audio is being replaced only if there was a fair amount of it (sentences). */
const WORTH_MENTIONING = 40;
/** Give up (and show an error) after this many full rounds of recovery without any progress. */
const MAX_RECOVERY_ROUNDS = 3;

class NarrationController {
  private index: NarrationIndex | null = null;
  private meta: BookMetaForMedia | null = null;
  private handle: SpeechHandle | null = null;
  private gen = 0;
  private gapTimer: ReturnType<typeof setTimeout> | null = null;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private asideGen = 0;
  private asideHandle: SpeechHandle | null = null;
  private unsubscribeSettings: (() => void) | null = null;
  private lastMediaChapter = -1;
  /** Set while the provider plays continuously (on-device narrator). */
  private session: ContinuousHandle | null = null;
  /** The open book as each voice speaks it (phonemes, passages, pauses). Made again when the text or your pronunciations change. */
  private speech: { index: NarrationIndex; entries: unknown; byVoice: Map<string, BookSpeech> } | null = null;
  private spoken = new Map<number, SpokenSentence>();
  private spokenIndex: NarrationIndex | null = null;
  /** Bumped whenever your pronunciations change. */
  private pronunciationVersion = 0;
  private unsubscribePronunciations: (() => void) | null = null;
  /** Last sign of life from sentence-by-sentence providers (and the device-voice fallback). */
  private lastProgressAt = 0;
  private watchdogTimer: ReturnType<typeof setInterval> | null = null;
  private stall = { level: 0, at: 0, rounds: 0 };
  /** Reading one sentence with the device voice because the narrator is stuck. */
  private fallbackActive = false;
  private fallbackTimes: number[] = [];
  private persistHandler: (() => void) | null = null;

  // ── Setup ────────────────────────────────────────────────────────────────

  private ensureSettingsSubscription() {
    if (this.unsubscribeSettings) return;
    this.installLifecycleHandlers();
    nativeNarration.bind({ isActive: () => this.native(), onError: (err) => this.handleNarratorError(err) });
    registerDiagnosticsContext("Player", () => {
      const p = usePlayerStore.getState();
      const s = useSettingsStore.getState();
      return {
        status: p.status,
        at: `${p.index}/${p.total}`,
        provider: s.provider,
        native: isNativeApp(),
        fallback: this.narratorUnavailable,
        rate: s.rate,
        hidden: document.visibilityState === "hidden",
        session: this.session?.health(),
        stall: this.stall,
      };
    });
    this.unsubscribePronunciations = usePronunciationStore.subscribe((s, prev) => {
      if (s.entries !== prev.entries) this.pronunciationsChanged();
    });
    this.unsubscribeSettings = useSettingsStore.subscribe((s, prev) => {
      if (s.narratorDevice !== prev.narratorDevice) {
        if (isNativeApp()) nativeNarration.setRouting(s.narratorDevice === "cpu" ? "cpu" : "auto");
        else applyDevicePreference();
      }
      const playing = usePlayerStore.getState().status === "playing" || usePlayerStore.getState().status === "loading";
      if (s.provider !== prev.provider || s.voices[s.provider] !== prev.voices[prev.provider]) {
        if (s.provider === "kokoro") this.narratorUnavailable = false;
        if (s.provider !== prev.provider) getProvider(prev.provider).dispose?.();
        if (isNativeApp()) {
          if (s.provider !== prev.provider) {
            // Moving to or from the native narrator: hand the book over (or take it back).
            if (prev.provider === "kokoro") nativeNarration.detach();
            if (this.native()) this.attachNative();
          } else if (this.native()) {
            // Another narrator voice: the native side switches by itself, from the current sentence.
            nativeNarration.setVoice(s.voices.kokoro ?? DEFAULT_KOKORO_VOICE);
            return;
          }
        }
        if (playing) this.restartSoon(0);
        return;
      }
      if (s.rate !== prev.rate) {
        if (this.native()) nativeNarration.setRate(s.rate);
        else {
          const applied = this.handle?.setRate?.(s.rate) ?? false;
          if (!applied && playing) this.restartSoon(350);
        }
      }
      if (s.volume !== prev.volume || s.muted !== prev.muted) {
        // Device voices can't change volume mid-sentence; the next sentence picks it up.
        if (this.native()) nativeNarration.setVolume(this.volume());
        else this.handle?.setVolume?.(this.volume());
      }
    });
  }

  /** A sentence's words with a guess of what is said for each: what the iPhone app's highlight goes by until the real times arrive. */
  private spokenFor(index: NarrationIndex, i: number): SpokenSentence {
    if (this.spokenIndex !== index) {
      this.spoken.clear();
      this.spokenIndex = index;
    }
    let s = this.spoken.get(i);
    if (!s) {
      s = speakable(index.segments[i]?.text ?? "", "web", usePronunciationStore.getState().entries);
      this.spoken.set(i, s);
    }
    return s;
  }

  /**
   * The book as one of the narrator's voices speaks it. The player, offline saving and the
   * offline button share one, so each sentence is turned into sounds once.
   */
  speechFor(index: NarrationIndex, voice: string): BookSpeech {
    const entries = usePronunciationStore.getState().entries;
    if (this.speech?.index !== index || this.speech.entries !== entries) this.speech = { index, entries, byVoice: new Map() };
    let book = this.speech.byVoice.get(voice);
    if (!book) {
      this.speech.byVoice.clear(); // one voice at a time is plenty to keep
      book = new BookSpeech(index.segments, { voice, overrides: entries });
      this.speech.byVoice.set(voice, book);
    }
    return book;
  }

  /** Your pronunciations changed: re-read affected sentences from the one being heard on. */
  private pronunciationsChanged() {
    this.pronunciationVersion++;
    this.spoken.clear();
    const playing = usePlayerStore.getState().status === "playing" || usePlayerStore.getState().status === "loading";
    if (this.native()) this.attachNative();
    else if (playing) this.restartSoon(0);
  }

  /** Audio stored before passages can't be found any more: clear it out when its book is opened, and say so. */
  private async replaceOldAudio(bookId: string) {
    if (isNativeApp()) return;
    const n = await forgetOldClips(bookId).catch(() => 0);
    if (!n) return;
    logDiag("audio-replaced", "Removed this book's audio from before the improved narration", { sentences: n });
    if (n >= WORTH_MENTIONING) toast("Improved narration", { description: "This book's audio is being made again." });
  }

  /** Set when the on-device narrator can't load (e.g. its one-time download failed). */
  private narratorUnavailable = false;

  /** The iPhone app's native narrator is the voice in use (it then owns playback). */
  private native(): boolean {
    return isNativeApp() && this.provider().id === "kokoro";
  }

  /** Tell the native side about the open book (it only loads it when the native narrator is in use). */
  private attachNative(start?: number) {
    const index = this.index;
    const meta = this.meta;
    const bookId = usePlayerStore.getState().bookId;
    if (!isNativeApp() || !index || !meta || !bookId) return;
    nativeNarration.setBook(
      {
        id: bookId,
        index,
        meta,
        start: start ?? usePlayerStore.getState().index,
        sentence: (i) => this.spokenFor(index, i),
        version: this.pronunciationVersion,
      },
      this.native(),
    );
  }

  private provider(): TTSProvider {
    const id = useSettingsStore.getState().provider;
    if (id === "kokoro" && this.narratorUnavailable) return getProvider("web-speech");
    return getProvider(id);
  }

  private volume(): number {
    const s = useSettingsStore.getState();
    return s.muted ? 0 : s.volume;
  }

  private speakOptions() {
    const s = useSettingsStore.getState();
    return { voiceId: s.voices[s.provider], rate: s.rate, volume: this.volume(), overrides: usePronunciationStore.getState().entries };
  }

  load(bookId: string, index: NarrationIndex, start: number, meta: BookMetaForMedia) {
    this.ensureSettingsSubscription();
    const state = usePlayerStore.getState();
    if (state.bookId === bookId && this.index === index) return;
    this.halt();
    this.index = index;
    this.meta = meta;
    this.lastMediaChapter = -1;
    usePlayerStore.setState({
      bookId,
      index: clamp(start, 0, Math.max(0, index.segments.length - 1)),
      total: index.segments.length,
      status: "idle",
      word: null,
      error: null,
    });
    this.setupMediaSession();
    this.startWatchdog();
    this.attachNative(start);
    void this.replaceOldAudio(bookId);
  }

  /** The reader registers how to save the reading position; called at moments a crash could follow. */
  setPersistHandler(fn: (() => void) | null) {
    this.persistHandler = fn;
  }

  private persist() {
    try {
      // Catch up with the audio first: while the screen is off, position events may not have run.
      this.session?.sync();
      this.persistHandler?.();
    } catch {
      /* never let saving break playback */
    }
  }

  /** Swap in a rebuilt index (after edits) without losing the place. */
  reindex(index: NarrationIndex, at: number) {
    const wasPlaying = usePlayerStore.getState().status === "playing";
    this.halt();
    this.index = index;
    usePlayerStore.setState({ index: clamp(at, 0, Math.max(0, index.segments.length - 1)), total: index.segments.length });
    this.attachNative(at);
    if (wasPlaying) this.play();
    else usePlayerStore.setState({ status: "paused" });
  }

  unload() {
    this.persist();
    if (isNativeApp()) nativeNarration.detach();
    this.halt();
    this.stopAside();
    this.stopWatchdog();
    this.index = null;
    this.speech = null;
    usePlayerStore.setState({ bookId: null, status: "idle", word: null, total: 0, index: 0 });
    if (typeof navigator !== "undefined" && "mediaSession" in navigator) navigator.mediaSession.metadata = null;
  }

  // ── Transport ────────────────────────────────────────────────────────────

  play() {
    if (!this.index || this.index.segments.length === 0) return;
    this.provider().unlock?.();
    this.stopAside();
    const { status, index } = usePlayerStore.getState();
    if (status === "ended") usePlayerStore.setState({ index: 0 });
    else usePlayerStore.setState({ index: clamp(index, 0, this.index.segments.length - 1) });
    logDiag("play", undefined, { at: usePlayerStore.getState().index, provider: this.provider().id });
    this.resetStall();
    this.speakCurrent();
  }

  pause() {
    if (this.native()) nativeNarration.pause();
    this.session?.sync();
    this.halt();
    usePlayerStore.setState({ status: "paused", word: null });
    this.updateMediaState();
    this.persist();
  }

  toggle() {
    const { status } = usePlayerStore.getState();
    if (status === "playing" || status === "loading") this.pause();
    else this.play();
  }

  /** Jump to a segment. Keeps playing if we were playing (or if autoplay is set). */
  seek(target: number, opts: { autoplay?: boolean } = {}) {
    if (!this.index) return;
    const { status } = usePlayerStore.getState();
    const keepPlaying = opts.autoplay ?? (status === "playing" || status === "loading");
    if (opts.autoplay) this.provider().unlock?.();
    this.halt();
    this.resetStall();
    usePlayerStore.setState({ index: clamp(target, 0, this.index.segments.length - 1), word: null });
    if (keepPlaying) this.speakCurrent();
    else {
      if (this.native()) nativeNarration.seek(usePlayerStore.getState().index, false);
      usePlayerStore.setState({ status: status === "idle" ? "idle" : "paused" });
    }
  }

  next() {
    this.seek(usePlayerStore.getState().index + 1);
  }
  prev() {
    this.seek(usePlayerStore.getState().index - 1);
  }
  nextParagraph() {
    if (!this.index) return;
    const i = usePlayerStore.getState().index;
    const target = nextBlockStart(this.index, i);
    this.seek(target === i ? i + 1 : target);
  }
  prevParagraph() {
    if (!this.index) return;
    this.seek(prevBlockStart(this.index, usePlayerStore.getState().index));
  }

  // ── Core loop ────────────────────────────────────────────────────────────

  private halt() {
    this.gen++;
    if (this.gapTimer) clearTimeout(this.gapTimer);
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.gapTimer = this.restartTimer = null;
    this.handle?.stop();
    this.handle = null;
    this.session = null;
    this.fallbackActive = false;
  }

  private sourceFor(index: NarrationIndex): ContinuousSource {
    const voice = useSettingsStore.getState().voices.kokoro ?? DEFAULT_KOKORO_VOICE;
    return { count: index.segments.length, book: this.speechFor(index, voice), text: (i) => index.segments[i]?.text ?? "" };
  }

  /** Continuous playback: the provider plays on its own; we follow its position. */
  private startContinuous(provider: TTSProvider, i: number, token: number) {
    const index = this.index;
    if (!index || !provider.playContinuous) return;
    const session = provider.playContinuous(this.sourceFor(index), i, this.speakOptions(), {
      onPlaying: () => {
        if (token !== this.gen) return;
        if (usePlayerStore.getState().status !== "playing") {
          usePlayerStore.setState({ status: "playing", error: null });
          this.updateMediaState();
        }
      },
      onWaiting: () => {
        if (token !== this.gen) return;
        usePlayerStore.setState({ status: "loading", word: null });
      },
      onSegment: (k) => {
        if (token !== this.gen) return;
        usePlayerStore.setState({ index: k, word: null });
        const seg = index.segments[k];
        if (seg) this.updateMediaMetadata(seg.chapterIndex);
      },
      onBoundary: (k, charIndex, charLength) => {
        if (token !== this.gen || !useSettingsStore.getState().wordHighlight || usePlayerStore.getState().index !== k) return;
        usePlayerStore.setState({ word: [charIndex, charIndex + charLength] });
      },
      onWordClear: () => {
        if (token !== this.gen || !usePlayerStore.getState().word) return;
        usePlayerStore.setState({ word: null });
      },
      onEnd: () => {
        if (token !== this.gen) return;
        this.handle = this.session = null;
        usePlayerStore.setState({ status: "ended", word: null });
        this.updateMediaState();
        this.persist();
        logDiag("ended");
      },
      onError: (err) => {
        if (token !== this.gen) return;
        logDiag("error", err.message, { at: usePlayerStore.getState().index });
        this.halt();
        this.handleNarratorError(err);
      },
      onExternalPause: () => {
        if (token !== this.gen) return;
        // The system paused us (call, headphones out, another app): respect it rather than fight it.
        this.pause();
      },
    });
    if (token !== this.gen) {
      session.stop();
      return;
    }
    this.session = session;
    this.handle = session;
  }

  private handleNarratorError(err: Error) {
    if (this.provider().id === "kokoro" && useKokoroStore.getState().status === "error" && !this.narratorUnavailable) {
      // Keep reading with the device's own voice instead of stopping.
      this.narratorUnavailable = true;
      logDiag("fallback-voice", "Narrator unavailable; using the device voice", { error: useKokoroStore.getState().error });
      toast("Using your device's voice for now", {
        description: "The natural narrator couldn't be loaded. Check your connection, then choose it again in Settings.",
      });
      this.speakCurrent();
      return;
    }
    usePlayerStore.setState({ status: "error", error: err.message, word: null });
    this.updateMediaState();
    this.persist();
  }

  private restartSoon(delay: number) {
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = setTimeout(() => {
      this.halt();
      this.resetStall(); // a settings change is a fresh start, not a continuing stall
      this.speakCurrent();
    }, delay);
  }

  private speakCurrent() {
    const index = this.index;
    if (!index) return;
    const i = usePlayerStore.getState().index;
    const seg = index.segments[i];
    if (!seg) {
      usePlayerStore.setState({ status: "ended", word: null });
      return;
    }
    const token = ++this.gen;
    const provider = this.provider();
    const bookId = usePlayerStore.getState().bookId;
    if (bookId) provider.setBook?.(bookId);
    if (!provider.isSupported()) {
      usePlayerStore.setState({ status: "error", error: "Speech isn't supported in this browser. Try Chrome, Edge or Safari." });
      return;
    }
    usePlayerStore.setState({ status: usePlayerStore.getState().status === "playing" ? "playing" : "loading", error: null, word: null });
    this.updateMediaMetadata(seg.chapterIndex);
    this.lastProgressAt = performance.now();
    if (this.native()) {
      // The native side plays the book from here on, by itself.
      nativeNarration.play(i);
      return;
    }
    if (provider.playContinuous) {
      this.startContinuous(provider, i, token);
      return;
    }
    const options = this.speakOptions();

    this.handle = provider.speak(seg.text, options, {
      onStart: () => {
        if (token !== this.gen) return;
        this.markProgress();
        usePlayerStore.setState({ status: "playing" });
        this.updateMediaState();
      },
      onBoundary: (charIndex, charLength) => {
        if (token !== this.gen) return;
        this.markProgress();
        if (!useSettingsStore.getState().wordHighlight) return;
        const len = charLength ?? (seg.text.slice(charIndex).match(/^\S+/)?.[0].length ?? 1);
        usePlayerStore.setState({ word: [charIndex, charIndex + len] });
      },
      onEnd: () => {
        if (token !== this.gen) return;
        this.handle = null;
        this.markProgress();
        const nextIndex = i + 1;
        if (nextIndex >= index.segments.length) {
          usePlayerStore.setState({ status: "ended", word: null });
          this.updateMediaState();
          return;
        }
        const rate = useSettingsStore.getState().rate;
        const pause = plainPause(index, i);
        usePlayerStore.setState({ index: nextIndex, word: null });
        if (pause > 0) {
          this.gapTimer = setTimeout(() => token === this.gen && this.speakCurrent(), pause / rate);
        } else {
          this.speakCurrent();
        }
      },
      onError: (err) => {
        if (token !== this.gen) return;
        this.handle = null;
        logDiag("error", err.message, { provider: provider.id, at: i });
        this.handleNarratorError(err);
      },
    });

    // Let network providers fetch the next sentences while this one plays.
    provider.prefetch?.(
      index.segments.slice(i + 1, i + 1 + (provider.prefetchDepth ?? 2)).map((s) => s.text),
      options,
    );
  }

  // ── Watchdog: notice a stuck player and recover by itself ────────────────

  private markProgress() {
    this.lastProgressAt = performance.now();
  }

  private resetStall() {
    this.stall = { level: 0, at: 0, rounds: 0 };
  }

  private startWatchdog() {
    if (this.watchdogTimer || typeof window === "undefined") return;
    this.watchdogTimer = setInterval(() => this.checkStall(), 1000);
  }

  private stopWatchdog() {
    if (this.watchdogTimer) clearInterval(this.watchdogTimer);
    this.watchdogTimer = null;
    this.resetStall();
  }

  /** What the playhead is doing now: how long it's been still, how long we tolerate that, and the last real progress. */
  private assess(): { kind: "playing" | "waiting" | "sentence"; idle: number; limit: number; progressAt: number } | null {
    const now = performance.now();
    const hidden = document.visibilityState === "hidden";
    if (this.session && !this.fallbackActive) {
      const h = this.session.health();
      if (h.mode === "playing") {
        return { kind: "playing", idle: now - Math.max(h.progressAt, h.modeSince), limit: hidden ? STALL_PLAYING_MS.hidden : STALL_PLAYING_MS.visible, progressAt: h.progressAt };
      }
      if (h.mode === "waiting" || h.mode === "starting") {
        const engine = engineHealth();
        // Downloading or starting the model shows its own progress; that isn't a stall.
        if (engine.status !== "ready") return null;
        // Slow devices need more time for long passages: allow three times the expected work
        // (what's being made now, which can't be interrupted, or what we're waiting for).
        const speed = useKokoroStore.getState().speed ?? 0.5;
        const seconds = Math.max(h.pendingSeconds ?? 0, engine.runningSeconds);
        const expected = (seconds / Math.max(0.1, speed)) * 1000 * 3;
        const base = hidden ? STALL_WAITING_MS.hidden : STALL_WAITING_MS.visible;
        // The worker talking (finishing other passages) also counts as alive.
        const idle = Math.min(now - h.modeSince, engine.silentForMs);
        return { kind: "waiting", idle, limit: Math.max(base, expected), progressAt: h.progressAt };
      }
      return null;
    }
    // Sentence-by-sentence providers (and the device-voice fallback): allow for long sentences without word events.
    const seg = this.index?.segments[usePlayerStore.getState().index];
    const rate = useSettingsStore.getState().rate;
    const est = seg ? ((countWords(seg.text) / WORDS_PER_MINUTE) * 60_000) / rate : 10_000;
    return { kind: "sentence", idle: now - this.lastProgressAt, limit: 15_000 + 2 * est, progressAt: this.lastProgressAt };
  }

  private checkStall() {
    const { status, aside } = usePlayerStore.getState();
    if ((status !== "playing" && status !== "loading") || aside !== "idle" || !this.index || this.native()) {
      // (The native narrator watches over itself.)
      if (this.stall.level) this.resetStall();
      return;
    }
    const a = this.assess();
    if (!a) return;
    if (this.stall.level > 0 && a.progressAt > this.stall.at) {
      logDiag("recovered", undefined, { level: this.stall.level, at: usePlayerStore.getState().index });
      this.persist();
      this.resetStall();
    }
    if (a.idle < a.limit) return;
    // Give the previous step a full period to work before the next one.
    if (this.stall.level > 0 && performance.now() - this.stall.at < a.limit) return;
    this.escalate(a.kind, a.idle);
  }

  private escalate(kind: "playing" | "waiting" | "sentence", idle: number) {
    const i = usePlayerStore.getState().index;
    const hidden = document.visibilityState === "hidden";
    let level = this.stall.level + 1;
    if (level > 3) {
      level = 1;
      this.stall.rounds++;
    }
    this.stall.level = level;
    this.stall.at = performance.now();
    logDiag("stall", `${kind}: no progress for ${Math.round(idle / 1000)} s`, { level, at: i, hidden, rounds: this.stall.rounds });
    this.persist();
    if (this.stall.rounds >= MAX_RECOVERY_ROUNDS) {
      logDiag("error", "Gave up recovering");
      this.halt();
      usePlayerStore.setState({ status: "error", error: "Narration stopped responding. Press play to try again.", word: null });
      this.updateMediaState();
      this.resetStall();
      return;
    }

    if (kind === "sentence") {
      if (this.fallbackActive) {
        // The device voice is stuck too: move on to the next sentence with the narrator.
        logDiag("recover", "device voice stuck; moving on", { at: i });
        this.halt();
        this.advanceAfterFallback(i);
        return;
      }
      logDiag("recover", "restarting the sentence", { at: i });
      this.halt();
      this.speakCurrent();
      return;
    }

    if (level === 1 && this.session) {
      logDiag("recover", `level 1: ${this.session.kick()}`, { at: i });
      return;
    }
    if (level <= 2) {
      const engine = engineHealth();
      if (kind === "waiting" || (engine.busy && engine.silentForMs > 15_000)) restartWorker("the player was waiting on it");
      logDiag("recover", "level 2: restarted playback from the current sentence", { at: i, workerRestarted: kind === "waiting" });
      this.halt();
      this.speakCurrent();
      return;
    }
    logDiag("recover", "level 3: reading this sentence with the device voice", { at: i });
    this.speakWithDeviceVoice(i);
  }

  /** Read one sentence with the device's own voice, then hand back to the narrator. */
  private speakWithDeviceVoice(i: number) {
    const seg = this.index?.segments[i];
    const ws = getProvider("web-speech");
    this.halt();
    if (!seg || !ws.isSupported()) {
      this.speakCurrent();
      return;
    }
    const now = performance.now();
    this.fallbackTimes = this.fallbackTimes.filter((t) => now - t < 5 * 60_000);
    this.fallbackTimes.push(now);
    if (this.fallbackTimes.length >= 3 && !this.narratorUnavailable) {
      // The narrator keeps getting stuck: let the device voice carry on until the person picks the narrator again.
      this.narratorUnavailable = true;
      logDiag("fallback-voice", "Narrator keeps stalling; switching to the device voice for now", { at: i });
      toast("Using your device's voice for now", {
        description: "The natural narrator kept stalling on this device. Choose it again in Settings to retry.",
      });
    }
    const token = ++this.gen;
    this.fallbackActive = true;
    this.lastProgressAt = now;
    logDiag("fallback-voice", "One sentence read with the device voice", { at: i });
    const s = useSettingsStore.getState();
    usePlayerStore.setState({ status: "playing", index: i, word: null });
    this.handle = ws.speak(seg.text, { voiceId: s.voices["web-speech"], rate: s.rate, volume: this.volume() }, {
      onStart: () => token === this.gen && this.markProgress(),
      onBoundary: (charIndex, charLength) => {
        if (token !== this.gen) return;
        this.markProgress();
        if (!useSettingsStore.getState().wordHighlight) return;
        const len = charLength ?? (seg.text.slice(charIndex).match(/^\S+/)?.[0].length ?? 1);
        usePlayerStore.setState({ word: [charIndex, charIndex + len] });
      },
      onEnd: () => {
        if (token !== this.gen) return;
        this.markProgress();
        this.advanceAfterFallback(i);
      },
      onError: () => {
        if (token !== this.gen) return;
        this.advanceAfterFallback(i);
      },
    });
  }

  private advanceAfterFallback(i: number) {
    this.handle = null;
    this.fallbackActive = false;
    if (!this.index) return;
    if (i + 1 >= this.index.segments.length) {
      usePlayerStore.setState({ status: "ended", word: null });
      this.updateMediaState();
      return;
    }
    usePlayerStore.setState({ index: i + 1, word: null });
    this.persist();
    this.speakCurrent();
  }

  private lifecycleInstalled = false;

  /** Save the place when the page is hidden or closed; resume if we come back to a stuck player. */
  private installLifecycleHandlers() {
    if (this.lifecycleInstalled || typeof window === "undefined") return;
    this.lifecycleInstalled = true;
    const save = () => {
      this.persist();
      flushDiagnostics();
    };
    window.addEventListener("pagehide", save);
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") save();
      else this.resumeIfStuck("visible");
    });
    window.addEventListener("pageshow", (e) => {
      if ((e as PageTransitionEvent).persisted) this.resumeIfStuck("pageshow");
    });
  }

  private resumeIfStuck(reason: string) {
    const { status, aside } = usePlayerStore.getState();
    if ((status !== "playing" && status !== "loading") || aside !== "idle" || !this.index || this.native()) return;
    const a = this.assess();
    if (!a) return;
    // Back in view and the playhead hasn't moved for a few seconds: start again from the saved sentence.
    const stuck = a.kind === "playing" ? a.idle > 3000 : a.idle > Math.min(a.limit, 10_000);
    if (!stuck) return;
    logDiag("resume-visible", `${reason}: ${a.kind} idle ${Math.round(a.idle / 1000)} s`, { at: usePlayerStore.getState().index });
    this.halt();
    this.speakCurrent();
  }

  // ── Aside channel (explanations read aloud) ──────────────────────────────

  speakAside(text: string) {
    this.provider().unlock?.();
    const { status } = usePlayerStore.getState();
    if (status === "playing" || status === "loading") this.pause();
    this.stopAside();
    const plain = text.replace(/[*_#>`]/g, "").replace(/^\s*[-•]\s+/gm, "");
    const provider = this.provider();
    // The narrator takes the whole text (it speaks several sentences in one go); other voices one sentence at a time.
    const sentences = provider.ownPhonemes ? [plain].filter((t) => t.trim()) : splitSentences(plain);
    if (!sentences.length) return;
    const token = ++this.asideGen;
    usePlayerStore.setState({ aside: "playing" });
    const speakAt = (k: number) => {
      if (token !== this.asideGen) return;
      if (k >= sentences.length) {
        usePlayerStore.setState({ aside: "idle" });
        return;
      }
      this.asideHandle = provider.speak(sentences[k], this.speakOptions(), {
        onEnd: () => speakAt(k + 1),
        onError: () => token === this.asideGen && usePlayerStore.setState({ aside: "idle" }),
      });
    };
    speakAt(0);
  }

  stopAside() {
    this.asideGen++;
    this.asideHandle?.stop();
    this.asideHandle = null;
    if (usePlayerStore.getState().aside !== "idle") usePlayerStore.setState({ aside: "idle" });
  }

  /**
   * Say a word or phrase exactly as the narrator would in a book (your
   * pronunciations applied), for the "Fix pronunciation" preview. `extra` is
   * tried as an unsaved pronunciation.
   */
  previewPronunciation(text: string, extra?: { word: string; say: string }) {
    const entries = usePronunciationStore.getState().entries.filter((e) => !extra || e.word !== extra.word);
    const s = useSettingsStore.getState();
    this.preview(s.voices[s.provider] ?? (s.provider === "kokoro" ? DEFAULT_KOKORO_VOICE : ""), text, extra ? [...entries, extra] : entries);
  }

  /** Short sample used by the voice picker. */
  preview(voiceId: string, text = "This is how your book will sound.", overrides = usePronunciationStore.getState().entries) {
    const provider = this.provider();
    provider.unlock?.();
    this.stopAside();
    const wasPlaying = usePlayerStore.getState().status === "playing";
    if (wasPlaying) this.pause();
    const s = useSettingsStore.getState();
    const token = ++this.asideGen;
    usePlayerStore.setState({ aside: "playing" });
    // Voices that take plain text get the words they misread respelled.
    const spoken = provider.ownPhonemes ? text : speakable(text, "web", overrides).spoken;
    this.asideHandle = provider.speak(spoken, { voiceId, rate: s.rate, volume: this.volume(), overrides }, {
      onEnd: () => token === this.asideGen && usePlayerStore.setState({ aside: "idle" }),
      onError: () => token === this.asideGen && usePlayerStore.setState({ aside: "idle" }),
    });
  }

  // ── Media Session (lock screen, hardware media keys) ─────────────────────

  private setupMediaSession() {
    // In the iPhone app the lock screen belongs to the native player.
    if (typeof navigator === "undefined" || !("mediaSession" in navigator) || isNativeApp()) return;
    const ms = navigator.mediaSession;
    const safe = (action: MediaSessionAction, fn: () => void) => {
      try {
        ms.setActionHandler(action, fn);
      } catch {
        /* unsupported action */
      }
    };
    safe("play", () => this.play());
    safe("pause", () => this.pause());
    safe("nexttrack", () => this.nextParagraph());
    safe("previoustrack", () => this.prevParagraph());
    safe("seekforward", () => this.next());
    safe("seekbackward", () => this.prev());
  }

  private updateMediaMetadata(chapterIndex: number) {
    if (chapterIndex === this.lastMediaChapter || !this.meta) return;
    this.lastMediaChapter = chapterIndex;
    if (typeof navigator === "undefined" || !("mediaSession" in navigator) || typeof MediaMetadata === "undefined" || isNativeApp()) return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: this.meta.chapterTitles[chapterIndex] ?? this.meta.title,
      artist: this.meta.author ?? "Narrate",
      album: this.meta.title,
    });
  }

  private updateMediaState() {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator) || isNativeApp()) return;
    const status = usePlayerStore.getState().status;
    navigator.mediaSession.playbackState = status === "playing" ? "playing" : status === "paused" ? "paused" : "none";
  }
}

function plainPause(index: NarrationIndex, i: number): number {
  const seg = index.segments[i];
  return !seg ? 0 : seg.isHeading ? PAUSE_AFTER_HEADING_MS : seg.endsBlock ? PAUSE_AFTER_PARAGRAPH_MS : 0;
}

function clamp(n: number, min: number, max: number) {
  return Math.min(max, Math.max(min, n));
}

export const narrator = new NarrationController();
