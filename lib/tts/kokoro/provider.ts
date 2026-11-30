"use client";

import { sharedAudio, unlockAudio } from "../audio-element";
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
import { clipKey } from "./clip-cache";
import { ContinuousSession } from "./continuous";
import { PRIORITY, synthesize } from "./engine";
import { DEFAULT_KOKORO_VOICE, KOKORO_VOICES } from "./voices";

/**
 * "Natural narrator": the Kokoro model running on this device.
 * Each sentence is generated once, stored, and replayed from storage forever
 * after, offline, at any speed (speed is applied at playback, pitch-preserved).
 *
 * Book narration uses continuous playback (./continuous.ts); `speak` is for
 * one-off texts such as explanations and voice previews.
 */
export class KokoroProvider implements TTSProvider {
  readonly id = "kokoro" as const;
  readonly label = "Natural narrator";
  readonly wordTiming = "estimated" as const;
  readonly prefetchDepth = 6;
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

  prefetch(texts: string[], options: SpeakOptions) {
    const voice = options.voiceId || DEFAULT_KOKORO_VOICE;
    texts.forEach((t, i) => {
      void synthesize(clipKey(this.bookId, voice, t), t, voice, i === 0 ? PRIORITY.now : PRIORITY.soon).catch(() => {});
    });
  }

  playContinuous(source: ContinuousSource, start: number, options: SpeakOptions, callbacks: ContinuousCallbacks): ContinuousHandle {
    return new ContinuousSession(this.bookId, options.voiceId || DEFAULT_KOKORO_VOICE, source, start, { ...options }, callbacks);
  }

  speak(text: string, options: SpeakOptions, cb: SpeakCallbacks): SpeechHandle {
    let stopped = false;
    let url: string | null = null;
    const audio = sharedAudio();
    const voice = options.voiceId || DEFAULT_KOKORO_VOICE;
    audio.pause();

    const wordStarts: number[] = [];
    text.replace(/\S+/g, (m, offset: number) => {
      wordStarts.push(offset);
      return m;
    });
    const onTime = () => {
      if (stopped || !audio.duration || !Number.isFinite(audio.duration)) return;
      const approx = (audio.currentTime / audio.duration) * text.length;
      let idx = 0;
      for (let i = 0; i < wordStarts.length; i++) if (wordStarts[i] <= approx) idx = i;
      const start = wordStarts[idx] ?? 0;
      const end = (wordStarts[idx + 1] ?? text.length) - 1;
      cb.onBoundary?.(start, Math.max(1, end - start));
    };
    const cleanup = () => {
      audio.removeEventListener("timeupdate", onTime);
      audio.removeEventListener("ended", onEnded);
      audio.removeEventListener("error", onError);
      if (url) URL.revokeObjectURL(url);
      url = null;
    };
    const onEnded = () => {
      cleanup();
      if (!stopped) cb.onEnd?.();
    };
    const onError = () => {
      cleanup();
      if (!stopped) cb.onError?.(new Error("This sentence's audio couldn't be played."));
    };

    synthesize(clipKey(this.bookId, voice, text), text, voice, PRIORITY.now)
      .then(async (blob) => {
        if (stopped) return;
        url = URL.createObjectURL(blob);
        audio.src = url;
        audio.preservesPitch = true;
        audio.playbackRate = options.rate;
        audio.volume = options.volume;
        audio.addEventListener("timeupdate", onTime);
        audio.addEventListener("ended", onEnded);
        audio.addEventListener("error", onError);
        await audio.play();
        if (!stopped) cb.onStart?.();
      })
      .catch((err: unknown) => {
        cleanup();
        if (stopped) return;
        const e = err instanceof Error ? err : new Error(String(err));
        cb.onError?.(e.name === "NotAllowedError" ? new Error("The browser blocked audio. Press play again.") : e);
      });

    return {
      stop: () => {
        stopped = true;
        audio.pause();
        cleanup();
      },
      setRate: (rate) => {
        audio.playbackRate = rate;
        return true;
      },
      setVolume: (v) => {
        audio.volume = v;
        return true;
      },
    };
  }

  dispose() {
    sharedAudio().pause();
  }
}
