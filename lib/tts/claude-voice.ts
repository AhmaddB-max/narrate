"use client";

import { capability, type ClaudeTts } from "@/lib/platform/claude";
import type { SpeakCallbacks, SpeakOptions, SpeechHandle, TTSProvider, Voice } from "./types";

/**
 * Claude's own voices, available when Narrate runs as a Claude-hosted page
 * (desktop browsers; not Safari or the mobile apps). Speaks one sentence at a
 * time like every provider, so highlighting and skipping work the same way.
 */
const VOICES: Array<[string, string, string]> = [
  ["buttery", "Buttery", "Warm and smooth"],
  ["airy", "Airy", "Light and bright"],
  ["glassy", "Glassy", "Clear and crisp"],
  ["rounded", "Rounded", "Full and calm"],
];

const clampRate = (r: number) => Math.min(1.5, Math.max(0.7, r));

export class ClaudeVoiceProvider implements TTSProvider {
  readonly id = "claude" as const;
  readonly label = "Claude voices";
  readonly wordTiming = "none" as const;

  isSupported(): boolean {
    return typeof window !== "undefined";
  }

  async getVoices(): Promise<Voice[]> {
    const tts = await capability<ClaudeTts>("tts");
    if (!tts) throw new Error("Claude voices aren't available in this browser. Try Chrome or Edge on a computer.");
    return VOICES.map(([id, name, description], i) => ({
      id,
      name,
      lang: "multilingual",
      provider: this.id,
      quality: "premium",
      score: 100 - i,
      description,
    }));
  }

  speak(text: string, options: SpeakOptions, cb: SpeakCallbacks): SpeechHandle {
    let stopped = false;
    let tts: ClaudeTts | null = null;
    void capability<ClaudeTts>("tts").then((t) => {
      if (stopped) return;
      if (!t) {
        cb.onError?.(new Error("Claude voices aren't available here. Choose device voices in Settings."));
        return;
      }
      tts = t;
      cb.onStart?.();
      t.speak(text.slice(0, 2000), { voice: options.voiceId || "buttery", rate: clampRate(options.rate) })
        .then(() => !stopped && cb.onEnd?.())
        .catch((e: { code?: string }) => {
          if (stopped) return;
          if (e?.code === "viewer_stopped") return; // the person pressed stop in Claude's own controls
          cb.onError?.(
            new Error(
              e?.code === "rate_limited"
                ? "Claude voices are busy. Wait a moment, or switch to device voices."
                : e?.code === "not_granted"
                  ? "Claude voices are turned off for this page."
                  : "Claude couldn't speak this sentence.",
            ),
          );
        });
    });
    return {
      stop: () => {
        stopped = true;
        tts?.stop();
      },
      setRate: (rate) => {
        tts?.setRate(clampRate(rate));
        return true;
      },
      setVolume: () => false,
    };
  }

  dispose() {
    void capability<ClaudeTts>("tts").then((t) => t?.stop());
  }
}
