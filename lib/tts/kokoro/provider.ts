"use client";

import { sharedAudio, unlockAudio } from "../audio-element";
import { splitSentences } from "@/lib/text/sentences";
import { BookSpeech, type PlanSegment } from "../speech-plan";
import type {
  ContinuousCallbacks,
  ContinuousHandle,
  ContinuousSource,
  SpeakCallbacks,
  SpeakOptions,
  SpeechHandle,
  TTSProvider,
  Voice,
} from "../types";
import { ContinuousSession } from "./continuous";
import { DEFAULT_KOKORO_VOICE, KOKORO_VOICES } from "./voices";

/** Any text (a word, an explanation) as sentences and paragraphs, the way a book is read. */
function segmentsOf(text: string): PlanSegment[] {
  return text
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean)
    .flatMap((p, b) => {
      const sentences = splitSentences(p);
      return (sentences.length ? sentences : [p]).map((s, k, all) => ({ text: s, blockId: `p${b}`, isHeading: false, endsBlock: k === all.length - 1 }));
    });
}

/**
 * "Natural narrator": the Kokoro model running on this device.
 * A book is generated once, passage by passage, stored, and replayed from storage
 * forever after, offline, at any speed (applied at playback, pitch-preserved).
 *
 * Everything goes through continuous playback (./continuous.ts), one-off texts
 * such as explanations and voice samples too; those aren't stored.
 */
export class KokoroProvider implements TTSProvider {
  readonly id = "kokoro" as const;
  readonly label = "Natural narrator";
  readonly wordTiming = "native" as const;
  readonly ownPhonemes = true;
  private bookId = "misc";

  setBook(bookId: string) {
    this.bookId = bookId;
  }

  isSupported(): boolean {
    return typeof window !== "undefined" && typeof Worker !== "undefined" && typeof WebAssembly !== "undefined";
  }

  unlock() {
    unlockAudio();
  }

  async getVoices(): Promise<Voice[]> {
    return KOKORO_VOICES.map((v, i) => ({
      id: v.id,
      name: v.name,
      lang: v.accent === "British" ? "en-GB" : "en-US",
      provider: this.id,
      quality: v.grade.startsWith("A") ? "premium" : v.grade.startsWith("B") ? "enhanced" : "standard",
      score: 100 - i,
      description: `${v.note}, ${v.accent.toLowerCase()} ${v.gender.toLowerCase()}`,
    }));
  }

  /** `source.book` knows its voice; `options.voiceId` isn't used here. */
  playContinuous(source: ContinuousSource, start: number, options: SpeakOptions, callbacks: ContinuousCallbacks): ContinuousHandle {
    return new ContinuousSession({ bookId: this.bookId, voice: source.book.voice, store: true }, source, start, { ...options }, callbacks);
  }

  speak(text: string, options: SpeakOptions, cb: SpeakCallbacks): SpeechHandle {
    const voice = options.voiceId || DEFAULT_KOKORO_VOICE;
    const segments = segmentsOf(text);
    const source: ContinuousSource = { count: segments.length, book: new BookSpeech(segments, { voice, overrides: options.overrides }), text: (i) => segments[i]?.text ?? "" };
    let done = false;
    let started = false;
    const finish = (then?: () => void) => {
      if (done) return;
      done = true;
      then?.();
    };
    const session: ContinuousHandle = new ContinuousSession({ bookId: "aside", voice, store: false }, source, 0, { ...options }, {
      onPlaying: () => {
        if (!started && !done) cb.onStart?.();
        started = true;
      },
      onWaiting: () => {},
      onSegment: () => {},
      onBoundary: () => {},
      onWordClear: () => {},
      // Not from inside the constructor (a text with nothing to say ends at once).
      onEnd: () => queueMicrotask(() => finish(cb.onEnd)),
      onError: (err) => queueMicrotask(() => finish(() => {
        session.stop();
        cb.onError?.(err);
      })),
      // Another app took the sound: a sample or explanation simply ends there.
      onExternalPause: () => queueMicrotask(() => finish(() => {
        session.stop();
        cb.onEnd?.();
      })),
    });
    return {
      stop: () => {
        done = true;
        session.stop();
      },
      setRate: (rate) => session.setRate?.(rate) ?? false,
      setVolume: (v) => session.setVolume?.(v) ?? false,
    };
  }

  dispose() {
    sharedAudio().pause();
  }
}
