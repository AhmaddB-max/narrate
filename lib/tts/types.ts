/**
 * Text-to-speech provider contract.
 *
 * The narration controller only ever talks to this interface, so adding a new
 * engine (Azure, Google, a local model…) means implementing one class and
 * registering it in ./registry.ts. Providers speak ONE short text at a time;
 * sequencing, pauses and highlighting are the controller's job. (The on-device
 * narrator plays a whole book by itself instead, see ContinuousSource.)
 */

import type { Override } from "@/lib/text/speech";
import type { BookSpeech } from "./speech-plan";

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
  /** Your pronunciations, for providers that take plain text and make their own phonemes (`ownPhonemes`). */
  overrides?: readonly Override[];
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

/**
 * Continuous playback (optional, on-device narrator only): instead of one
 * sentence per call, the provider plays a whole run of sentences, with the
 * pauses between them baked into the audio, so playback carries on even when
 * the browser stops running the page's code (screen locked, app in the
 * background). The controller still owns position, highlighting and recovery.
 */
export interface ContinuousSource {
  readonly count: number;
  /** The sentences as phonemes, grouped into passages, with the pauses between them. */
  readonly book: BookSpeech;
  /** The sentence as shown. */
  text(index: number): string;
}

export interface ContinuousCallbacks {
  /** Real narration (not a placeholder) is audible. */
  onPlaying(): void;
  /** The next sentence isn't ready yet; playback waits for it. */
  onWaiting(): void;
  /** The listener has reached this sentence. */
  onSegment(index: number): void;
  onBoundary(index: number, charIndex: number, charLength: number): void;
  /** Between sentences: no word is being spoken. */
  onWordClear(): void;
  onEnd(): void;
  onError(error: Error): void;
  /** The system paused the audio (call, headphones unplugged, another app). */
  onExternalPause(): void;
}

export interface ContinuousHealth {
  mode: "starting" | "playing" | "waiting" | "stopped" | "ended";
  /** Sentence being heard (or waited for). */
  segment: number;
  /** performance.now() when the playhead last really moved (0 = not yet). */
  progressAt: number;
  /** performance.now() when the current mode began. */
  modeSince: number;
  /** While waiting: seconds of audio that have to be made before it can go on. */
  pendingSeconds?: number;
}

export interface ContinuousHandle extends SpeechHandle {
  health(): ContinuousHealth;
  /** Gentle nudge for a stalled player (re-issue play, ask for the sentence again). Returns what it did. */
  kick(): string;
  /** Report the sentence at the audio's current position now (before saving the place). */
  sync(): void;
}

export interface TTSProvider {
  readonly id: ProviderId;
  readonly label: string;
  /** "native" = real word timings, "estimated" = interpolated from audio time, "none". */
  readonly wordTiming: "native" | "estimated" | "none";
  /**
   * Turns plain text into sounds itself, as it does for a book (`speak` then takes the text as
   * written, of any length, and `SpeakOptions.overrides`). Others get text with the words they misread respelled.
   */
  readonly ownPhonemes?: boolean;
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
  /** Continuous playback from `start` (see ContinuousSource). Providers without it are driven sentence by sentence. */
  playContinuous?(source: ContinuousSource, start: number, options: SpeakOptions, callbacks: ContinuousCallbacks): ContinuousHandle;
  dispose?(): void;
}
