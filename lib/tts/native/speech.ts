import { SPEECH_VERSION, type Override } from "@/lib/text/speech";
import { splitSentences } from "@/lib/text/sentences";
import { estimateSeconds, FIRST_PASSAGE_SECONDS, PASSAGE_VERSION, speedFor } from "../passages";
import { BookSpeech, type PlanSegment } from "../speech-plan";

/**
 * What the iPhone app's native side needs to speak a book by itself: how it
 * will be spoken (passages of phonemes, made by `BookSpeech`), in sections of
 * about 80 sentences. The Swift side is BookPlan.swift (`SpeechSection`).
 *
 * iOS puts the page to sleep when the screen is locked, so everything is sent
 * as soon as it's ready, the part the listener is in first. The native side
 * keeps it on disk, so it's only made once per voice.
 */

export interface NativePlan {
  /** Names everything that decides how the book sounds. The native side keeps what it has while this stays the same. */
  key: string;
  voice: string;
  /** First sentence of each section. */
  sectionStarts: number[];
  /** Seconds a pass of n tokens takes (`fixed + perToken * n`), and how long the first one should be. */
  pace: { fixed: number; perToken: number; first: number };
}

function hash(parts: readonly string[]): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (const s of parts) {
    for (let i = 0; i <= s.length; i++) {
      const c = i < s.length ? s.charCodeAt(i) : 1; // the end counts too
      h1 = Math.imul(h1 ^ c, 16777619);
      h2 = Math.imul(h2 ^ c, 2246822519);
    }
  }
  return (h1 >>> 0).toString(36) + (h2 >>> 0).toString(36);
}

/** Versions of the rules that turn text into sound; part of every plan's key. */
export const NARRATION_VERSION = `${SPEECH_VERSION}.${PASSAGE_VERSION}`;

export function nativePlan(speech: BookSpeech, segments: readonly PlanSegment[], overrides: readonly Override[]): NativePlan {
  const { voice } = speech;
  const speed = speedFor(voice);
  const fixed = estimateSeconds(0, voice, speed);
  const sectionStarts: number[] = [];
  for (let i = 0; i < speech.length; i = speech.range(i)[1]) sectionStarts.push(i);
  const text = hash(segments.map((s) => `${s.isHeading ? "#" : ""}${s.text}${s.endsBlock ? "\n" : ""}`));
  const own = hash(overrides.map((o) => `${o.word}=${o.say}`).sort());
  return {
    key: [NARRATION_VERSION, voice, speed, text, own].join("|"),
    voice,
    sectionStarts,
    pace: { fixed, perToken: estimateSeconds(1, voice, speed) - fixed, first: FIRST_PASSAGE_SECONDS },
  };
}

/** The section sentence `from` is in, as JSON for the native side. It must be prepared (`speech.ensure`). */
export function sectionJson(speech: BookSpeech, i: number): string {
  const [from, to] = speech.range(i);
  return JSON.stringify({
    from,
    to,
    pauses: Array.from({ length: to - from }, (_, k) => speech.pauseAfter(from + k)),
    passages: (speech.passages(from) ?? []).map((p) => ({
      key: p.key,
      phonemes: p.phonemes,
      speed: p.speed,
      seconds: +p.seconds.toFixed(3),
      sentences: p.sentences.map((s) => [s.index, s.part, s.parts, s.tokenStart, s.tokenEnd]),
    })),
  });
}

/** A short text that isn't part of a book (voice sample, explanation, pronunciation preview), as one section. */
export async function textSection(text: string, voice: string, overrides: readonly Override[]): Promise<string | null> {
  const segments: PlanSegment[] = splitSentences(text).map((t) => ({ text: t, blockId: "a", isHeading: false, endsBlock: false }));
  if (!segments.length) return null;
  const speech = new BookSpeech(segments, { voice, overrides });
  await speech.ensure(0);
  return speech.passages(0)?.length ? sectionJson(speech, 0) : null;
}
