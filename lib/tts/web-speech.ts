"use client";

import type { SpeakCallbacks, SpeakOptions, SpeechHandle, TTSProvider, Voice, VoiceQuality } from "./types";

/**
 * Browser speech synthesis (free, offline-capable, zero setup).
 *
 * Voice quality varies hugely across platforms, so we rank voices: neural /
 * "Natural" / premium voices first (Edge, Safari, Chrome's Google voices), then
 * enhanced local voices, and push robotic or novelty voices to the bottom.
 *
 * Reliability workarounds baked in:
 *  - utterances are referenced until they finish (Chrome garbage-collects them
 *    mid-speech otherwise and `onend` never fires),
 *  - a start watchdog retries once if the engine silently stalls,
 *  - pause = cancel + restart the sentence, because speechSynthesis.pause() is
 *    unreliable on Chrome/Android (the controller handles that).
 */

const NOVELTY = /\b(albert|bad news|bahh|bells|boing|bubbles|cellos|deranged|good news|hysterical|jester|organ|superstar|trinoids|whisper|wobble|zarvox|fred|junior|ralph|kathy|princess|eddy|flo|grandma|grandpa|reed|rocko|sandy|shelley)\b/i;
const live = new Set<SpeechSynthesisUtterance>();

function scoreVoice(v: SpeechSynthesisVoice, preferredLang: string): { score: number; quality: VoiceQuality } {
  let score = 0;
  const name = v.name;
  const lang = v.lang.toLowerCase();
  const pref = preferredLang.toLowerCase();
  if (lang === pref) score += 60;
  else if (lang.split("-")[0] === pref.split("-")[0]) score += 40;
  else if (lang.startsWith("en")) score += 10;

  let quality: VoiceQuality = "standard";
  if (/natural|neural|premium|wavenet|studio/i.test(name)) {
    score += 50;
    quality = "premium";
  } else if (/enhanced|siri|online/i.test(name)) {
    score += 35;
    quality = "enhanced";
  } else if (/^google\b/i.test(name)) {
    score += 30;
    quality = "enhanced";
  }
  if (NOVELTY.test(name) || /espeak|compact|eloquence/i.test(name)) score -= 80;
  if (v.default) score += 3;
  return { score, quality };
}

export class WebSpeechProvider implements TTSProvider {
  readonly id = "web-speech" as const;
  readonly label = "Device voices";
  readonly wordTiming = "native" as const;

  isSupported(): boolean {
    return typeof window !== "undefined" && "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;
  }

  private async rawVoices(): Promise<SpeechSynthesisVoice[]> {
    if (!this.isSupported()) return [];
    const synth = window.speechSynthesis;
    const now = synth.getVoices();
    if (now.length) return now;
    // Chrome populates voices asynchronously.
    return new Promise((resolve) => {
      const done = () => resolve(synth.getVoices());
      synth.addEventListener("voiceschanged", done, { once: true });
      setTimeout(done, 1500);
    });
  }

  async getVoices(): Promise<Voice[]> {
    const lang = typeof navigator !== "undefined" ? navigator.language || "en-US" : "en-US";
    const voices = await this.rawVoices();
    return voices
      .map((v) => {
        const { score, quality } = scoreVoice(v, lang);
        return {
          id: v.voiceURI,
          name: v.name.replace(/\s*\(.*?\)\s*$/, (m) => (/natural/i.test(m) ? "" : m)).trim(),
          lang: v.lang,
          provider: this.id,
          quality,
          score,
          description: v.localService ? "On this device" : "Streamed by your browser",
        } satisfies Voice;
      })
      .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  }

  speak(text: string, options: SpeakOptions, cb: SpeakCallbacks): SpeechHandle {
    const synth = window.speechSynthesis;
    const utterance = new SpeechSynthesisUtterance(text);
    let stopped = false;
    let started = false;

    const voice = options.voiceId ? synth.getVoices().find((v) => v.voiceURI === options.voiceId) : undefined;
    if (voice) {
      utterance.voice = voice;
      utterance.lang = voice.lang;
    }
    utterance.rate = options.rate;
    utterance.volume = options.volume;

    const cleanup = () => {
      live.delete(utterance);
      clearTimeout(watchdog);
    };
    utterance.onstart = () => {
      started = true;
      if (!stopped) cb.onStart?.();
    };
    utterance.onboundary = (e) => {
      if (!stopped && e.name !== "sentence") cb.onBoundary?.(e.charIndex, e.charLength);
    };
    utterance.onend = () => {
      cleanup();
      if (!stopped) cb.onEnd?.();
    };
    utterance.onerror = (e) => {
      cleanup();
      if (stopped || e.error === "interrupted" || e.error === "canceled") return;
      cb.onError?.(new Error(e.error === "not-allowed" ? "The browser blocked speech. Press play again to allow it." : `Speech failed (${e.error}).`));
    };

    live.add(utterance);
    if (synth.speaking || synth.pending) synth.cancel();
    synth.resume(); // clears a stuck paused state on some Chrome builds
    synth.speak(utterance);

    // If nothing has started after a few seconds the engine is wedged; kick it once.
    const watchdog = setTimeout(() => {
      if (!started && !stopped) {
        synth.cancel();
        synth.speak(utterance);
      }
    }, 3500);

    return {
      stop: () => {
        stopped = true;
        cleanup();
        synth.cancel();
      },
      setRate: () => false,
      setVolume: () => false,
    };
  }

  dispose() {
    if (this.isSupported()) window.speechSynthesis.cancel();
  }
}
