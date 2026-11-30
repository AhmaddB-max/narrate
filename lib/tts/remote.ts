"use client";

import { sharedAudio, unlockAudio } from "./audio-element";
import type { ProviderId, SpeakCallbacks, SpeakOptions, SpeechHandle, TTSProvider, Voice } from "./types";

/**
 * Cloud TTS (OpenAI, ElevenLabs) via this app's own /api/tts route, which
 * holds the API keys server-side. Audio is fetched per sentence and the next
 * few sentences are prefetched, so playback is close to gapless.
 *
 * Word highlighting is *estimated*: we interpolate the spoken character from
 * the audio's currentTime, snapped to word starts. It's approximate but tracks
 * well for natural narration.
 */

const OPENAI_VOICES: Array<[string, string]> = [
  ["alloy", "Neutral and balanced"],
  ["ash", "Warm, clear male"],
  ["ballad", "Gentle and expressive"],
  ["coral", "Bright, friendly female"],
  ["echo", "Calm male"],
  ["fable", "Storyteller, British"],
  ["nova", "Energetic female"],
  ["onyx", "Deep, resonant male"],
  ["sage", "Soft and measured"],
  ["shimmer", "Light female"],
  ["verse", "Versatile and expressive"],
];

const MAX_CACHE = 24;

export class RemoteProvider implements TTSProvider {
  readonly wordTiming = "estimated" as const;
  private cache = new Map<string, Promise<string>>();
  private voicesCache: Voice[] | null = null;

  constructor(
    readonly id: Extract<ProviderId, "openai" | "elevenlabs">,
    readonly label: string,
  ) {}

  isSupported(): boolean {
    return typeof window !== "undefined" && typeof Audio !== "undefined";
  }

  async getVoices(): Promise<Voice[]> {
    if (this.voicesCache) return this.voicesCache;
    if (this.id === "openai") {
      this.voicesCache = OPENAI_VOICES.map(([id, description], i) => ({
        id,
        name: id.charAt(0).toUpperCase() + id.slice(1),
        lang: "multilingual",
        provider: this.id,
        quality: "premium",
        score: 100 - i,
        description,
      }));
      return this.voicesCache;
    }
    const res = await fetch(`/api/tts/voices?provider=${this.id}`);
    if (!res.ok) throw new Error("Couldn't load ElevenLabs voices. Check ELEVENLABS_API_KEY.");
    const data = (await res.json()) as { voices: Array<{ id: string; name: string; description?: string }> };
    this.voicesCache = data.voices.map((v, i) => ({
      id: v.id,
      name: v.name,
      lang: "multilingual",
      provider: this.id,
      quality: "premium",
      score: 100 - i,
      description: v.description,
    }));
    return this.voicesCache;
  }

  private key(text: string, voice?: string) {
    return `${voice ?? "default"}::${text}`;
  }

  private fetchAudio(text: string, voice?: string): Promise<string> {
    const k = this.key(text, voice);
    const hit = this.cache.get(k);
    if (hit) {
      // refresh LRU order
      this.cache.delete(k);
      this.cache.set(k, hit);
      return hit;
    }
    const p = (async () => {
      const res = await fetch("/api/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider: this.id, text, voice }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { message?: string } | null;
        throw new Error(body?.message ?? `Voice service returned ${res.status}.`);
      }
      return URL.createObjectURL(await res.blob());
    })();
    p.catch(() => this.cache.delete(k));
    this.cache.set(k, p);
    while (this.cache.size > MAX_CACHE) {
      const [oldKey, oldUrl] = this.cache.entries().next().value as [string, Promise<string>];
      this.cache.delete(oldKey);
      oldUrl.then((u) => URL.revokeObjectURL(u)).catch(() => {});
    }
    return p;
  }

  prefetch(texts: string[], options: SpeakOptions) {
    for (const t of texts) void this.fetchAudio(t, options.voiceId).catch(() => {});
  }

  speak(text: string, options: SpeakOptions, cb: SpeakCallbacks): SpeechHandle {
    let stopped = false;
    const audio = sharedAudio();
    audio.pause();
    const wordStarts: number[] = [];
    text.replace(/\S+/g, (m, offset: number) => {
      wordStarts.push(offset);
      return m;
    });

    const onTime = () => {
      if (stopped || !audio.duration || !Number.isFinite(audio.duration)) return;
      const ratio = audio.currentTime / audio.duration;
      const approx = ratio * text.length;
      let idx = 0;
      for (let i = 0; i < wordStarts.length; i++) if (wordStarts[i] <= approx) idx = i;
      const start = wordStarts[idx] ?? 0;
      const end = (wordStarts[idx + 1] ?? text.length) - 1;
      cb.onBoundary?.(start, Math.max(1, end - start));
    };
    const onEnded = () => {
      detach();
      if (!stopped) cb.onEnd?.();
    };
    const onError = () => {
      detach();
      if (!stopped) cb.onError?.(new Error("Audio playback failed."));
    };
    const detach = () => {
      audio.removeEventListener("timeupdate", onTime);
      audio.removeEventListener("ended", onEnded);
      audio.removeEventListener("error", onError);
    };

    this.fetchAudio(text, options.voiceId)
      .then(async (url) => {
        if (stopped) return;
        audio.src = url;
        audio.playbackRate = options.rate;
        audio.preservesPitch = true;
        audio.volume = options.volume;
        audio.addEventListener("timeupdate", onTime);
        audio.addEventListener("ended", onEnded);
        audio.addEventListener("error", onError);
        await audio.play();
        if (!stopped) cb.onStart?.();
      })
      .catch((err: unknown) => {
        detach();
        if (stopped) return;
        const e = err instanceof Error ? err : new Error(String(err));
        if (e.name === "NotAllowedError") cb.onError?.(new Error("The browser blocked audio. Press play again to allow it."));
        else cb.onError?.(e);
      });

    return {
      stop: () => {
        stopped = true;
        detach();
        audio.pause();
      },
      setRate: (rate) => {
        audio.playbackRate = rate;
        return true;
      },
      setVolume: (volume) => {
        audio.volume = volume;
        return true;
      },
    };
  }

  unlock() {
    unlockAudio();
  }

  dispose() {
    sharedAudio().pause();
    for (const p of this.cache.values()) p.then((u) => URL.revokeObjectURL(u)).catch(() => {});
    this.cache.clear();
  }
}
