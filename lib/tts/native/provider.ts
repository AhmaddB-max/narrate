"use client";

import { DEFAULT_KOKORO_VOICE, KOKORO_VOICES } from "../kokoro/voices";
import type { SpeakCallbacks, SpeakOptions, SpeechHandle, TTSProvider, Voice } from "../types";
import { NarrateAudio } from "./bridge";
import { textSection } from "./speech";

/**
 * "Natural narrator" in the iPhone app: the same Kokoro voices, generated and
 * played natively. Books are narrated through the controller's native path
 * (./driver.ts); this provider covers one-off texts (voice samples,
 * explanations read aloud) and the voice list.
 */
export class NativeNarratorProvider implements TTSProvider {
  readonly id = "kokoro" as const;
  readonly label = "Natural narrator";
  readonly wordTiming = "estimated" as const;
  /** It takes text as written (with your pronunciations as `overrides`) and speaks it as it would in a book. */
  readonly ownPhonemes = true;

  isSupported(): boolean {
    return true;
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

  speak(text: string, options: SpeakOptions, cb: SpeakCallbacks): SpeechHandle {
    let stopped = false;
    const voice = options.voiceId || DEFAULT_KOKORO_VOICE;
    textSection(text, voice, options.overrides ?? [])
      .then((section) => {
        if (stopped || !section) return undefined;
        return NarrateAudio.speak({ section, voice, rate: options.rate, volume: options.volume });
      })
      .then(() => {
        if (!stopped) cb.onEnd?.();
      })
      .catch((err: unknown) => {
        if (!stopped) cb.onError?.(err instanceof Error ? err : new Error(String(err)));
      });
    return {
      stop: () => {
        if (stopped) return;
        stopped = true;
        void NarrateAudio.stopSpeaking().catch(() => {});
      },
    };
  }
}
