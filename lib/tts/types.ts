/**
 * Text-to-speech provider contract.
 *
 * The narration controller only ever talks to this interface, so adding a new
 * engine (Azure, Google, a local model…) means implementing one class and
 * registering it in ./registry.ts. Providers speak ONE short text at a time;
 * sequencing, pauses and highlighting are the controller's job.
 */

export type ProviderId = "web-speech" | "kokoro" | "claude" | "openai" | "elevenlabs";

export type VoiceQuality = "premium" | "enhanced" | "standard";

export interface Voice {
  id: string;
  name: string;
  lang: string;
  provider: ProviderId;
  quality: VoiceQuality;
  /** Higher is better; used to pick a sensible default. */
  score: number;
  description?: string;
}

export interface SpeakOptions {
  voiceId?: string;
  rate: number;
  volume: number;
}

export interface SpeakCallbacks {
  onStart?: () => void;
  /** Character offset (and length, when known) of the word being spoken. */
  onBoundary?: (charIndex: number, charLength?: number) => void;
  onEnd?: () => void;
  onError?: (error: Error) => void;
}

export interface SpeechHandle {
  stop(): void;
  /** Apply rate to the utterance in flight. Returns false if the provider can't. */
  setRate?(rate: number): boolean;
  setVolume?(volume: number): boolean;
}

export interface TTSProvider {
  readonly id: ProviderId;
  readonly label: string;
  /** "native" = real word timings, "estimated" = interpolated from audio time, "none". */
  readonly wordTiming: "native" | "estimated" | "none";
  isSupported(): boolean;
  getVoices(): Promise<Voice[]>;
  speak(text: string, options: SpeakOptions, callbacks: SpeakCallbacks): SpeechHandle;
  /** Warm up upcoming texts (network providers fetch audio ahead of time). */
  prefetch?(texts: string[], options: SpeakOptions): void;
  /** How many upcoming sentences to prefetch (default 2). */
  readonly prefetchDepth?: number;
  /** Called synchronously inside the play tap, so later async playback is allowed (iOS). */
  unlock?(): void;
  /** Which book is being narrated (providers that store audio per book). */
  setBook?(bookId: string): void;
  dispose?(): void;
}
