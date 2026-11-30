"use client";

import { usePlayerStore } from "@/lib/store/player-store";
import { useSettingsStore } from "@/lib/store/settings-store";
import { splitSentences } from "@/lib/text/sentences";
import { nextBlockStart, prevBlockStart, type NarrationIndex } from "@/lib/text/narration";
import { toast } from "sonner";
import { useKokoroStore } from "./kokoro/engine";
import { getProvider } from "./registry";
import type { SpeechHandle, TTSProvider } from "./types";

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
 */

interface BookMetaForMedia {
  title: string;
  author?: string;
  chapterTitles: string[];
}

const PAUSE_AFTER_HEADING_MS = 750;
const PAUSE_AFTER_PARAGRAPH_MS = 320;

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

  // ── Setup ────────────────────────────────────────────────────────────────

  private ensureSettingsSubscription() {
    if (this.unsubscribeSettings) return;
    this.unsubscribeSettings = useSettingsStore.subscribe((s, prev) => {
      const playing = usePlayerStore.getState().status === "playing" || usePlayerStore.getState().status === "loading";
      if (s.provider !== prev.provider || s.voices[s.provider] !== prev.voices[prev.provider]) {
        if (s.provider === "kokoro") this.narratorUnavailable = false;
        if (s.provider !== prev.provider) getProvider(prev.provider).dispose?.();
        if (playing) this.restartSoon(0);
        return;
      }
      if (s.rate !== prev.rate) {
        const applied = this.handle?.setRate?.(s.rate) ?? false;
        if (!applied && playing) this.restartSoon(350);
      }
      if (s.volume !== prev.volume || s.muted !== prev.muted) {
        // Device voices can't change volume mid-sentence; the next sentence picks it up.
        this.handle?.setVolume?.(this.volume());
      }
    });
  }

  /** Set when the on-device narrator can't load (e.g. its one-time download failed). */
  private narratorUnavailable = false;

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
    return { voiceId: s.voices[s.provider], rate: s.rate, volume: this.volume() };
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
  }

  /** Swap in a rebuilt index (after edits) without losing the place. */
  reindex(index: NarrationIndex, at: number) {
    const wasPlaying = usePlayerStore.getState().status === "playing";
    this.halt();
    this.index = index;
    usePlayerStore.setState({ index: clamp(at, 0, Math.max(0, index.segments.length - 1)), total: index.segments.length });
    if (wasPlaying) this.play();
    else usePlayerStore.setState({ status: "paused" });
  }

  unload() {
    this.halt();
    this.stopAside();
    this.index = null;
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
    this.speakCurrent();
  }

  pause() {
    this.halt();
    usePlayerStore.setState({ status: "paused", word: null });
    this.updateMediaState();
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
    usePlayerStore.setState({ index: clamp(target, 0, this.index.segments.length - 1), word: null });
    if (keepPlaying) this.speakCurrent();
    else usePlayerStore.setState({ status: status === "idle" ? "idle" : "paused" });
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
  }

  private restartSoon(delay: number) {
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = setTimeout(() => {
      this.halt();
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
    const options = this.speakOptions();

    this.handle = provider.speak(seg.text, options, {
      onStart: () => {
        if (token !== this.gen) return;
        usePlayerStore.setState({ status: "playing" });
        this.updateMediaState();
      },
      onBoundary: (charIndex, charLength) => {
        if (token !== this.gen || !useSettingsStore.getState().wordHighlight) return;
        const len = charLength ?? (seg.text.slice(charIndex).match(/^\S+/)?.[0].length ?? 1);
        usePlayerStore.setState({ word: [charIndex, charIndex + len] });
      },
      onEnd: () => {
        if (token !== this.gen) return;
        this.handle = null;
        const nextIndex = i + 1;
        if (nextIndex >= index.segments.length) {
          usePlayerStore.setState({ status: "ended", word: null });
          this.updateMediaState();
          return;
        }
        const rate = useSettingsStore.getState().rate;
        const pause = seg.isHeading ? PAUSE_AFTER_HEADING_MS : seg.endsBlock ? PAUSE_AFTER_PARAGRAPH_MS : 0;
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
        if (provider.id === "kokoro" && useKokoroStore.getState().status === "error" && !this.narratorUnavailable) {
          // Keep reading with the device's own voice instead of stopping.
          this.narratorUnavailable = true;
          toast("Using your device's voice for now", {
            description: "The natural narrator couldn't be downloaded. Check your connection, then choose it again in Settings.",
          });
          this.speakCurrent();
          return;
        }
        usePlayerStore.setState({ status: "error", error: err.message, word: null });
      },
    });

    // Let network providers fetch the next sentences while this one plays.
    provider.prefetch?.(
      index.segments.slice(i + 1, i + 1 + (provider.prefetchDepth ?? 2)).map((s) => s.text),
      options,
    );
  }

  // ── Aside channel (explanations read aloud) ──────────────────────────────

  speakAside(text: string) {
    this.provider().unlock?.();
    const { status } = usePlayerStore.getState();
    if (status === "playing" || status === "loading") this.pause();
    this.stopAside();
    const sentences = splitSentences(text.replace(/[*_#>`]/g, "").replace(/^\s*[-•]\s+/gm, ""));
    if (!sentences.length) return;
    const token = ++this.asideGen;
    const provider = this.provider();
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

  /** Short sample used by the voice picker. */
  preview(voiceId: string, text = "This is how your book will sound.") {
    this.provider().unlock?.();
    this.stopAside();
    const wasPlaying = usePlayerStore.getState().status === "playing";
    if (wasPlaying) this.pause();
    const s = useSettingsStore.getState();
    const token = ++this.asideGen;
    usePlayerStore.setState({ aside: "playing" });
    this.asideHandle = this.provider().speak(text, { voiceId, rate: s.rate, volume: this.volume() }, {
      onEnd: () => token === this.asideGen && usePlayerStore.setState({ aside: "idle" }),
      onError: () => token === this.asideGen && usePlayerStore.setState({ aside: "idle" }),
    });
  }

  // ── Media Session (lock screen, hardware media keys) ─────────────────────

  private setupMediaSession() {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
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
    if (typeof navigator === "undefined" || !("mediaSession" in navigator) || typeof MediaMetadata === "undefined") return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: this.meta.chapterTitles[chapterIndex] ?? this.meta.title,
      artist: this.meta.author ?? "Narrate",
      album: this.meta.title,
    });
  }

  private updateMediaState() {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) return;
    const status = usePlayerStore.getState().status;
    navigator.mediaSession.playbackState = status === "playing" ? "playing" : status === "paused" ? "paused" : "none";
  }
}

function clamp(n: number, min: number, max: number) {
  return Math.min(max, Math.max(min, n));
}

export const narrator = new NarrationController();
