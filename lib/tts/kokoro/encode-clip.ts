/** The voice worker's last step: a sentence's sound → MP3, with its timings moved to match. */
import { Mp3Encoder } from "@breezystack/lamejs";
import type { SentenceClip } from "../passages";
import type { ClipTiming } from "../timing";
import { MP3_DELAY_SAMPLES } from "./mp3";

/** One sentence's sound, ready to be stored. `n` is its place in `passage.sentences`. */
export interface EncodedClip {
  n: number;
  mp3: Uint8Array;
  seconds: number;
  timing: ClipTiming;
}

/** Compress a clip, and note where its sound and its words are inside the MP3. */
export function encodeClip(clip: SentenceClip, n: number): EncodedClip {
  const { sr, parts } = clip.timing;
  return {
    n,
    mp3: encodeMp3(clip.samples, sr),
    seconds: clip.samples.length / sr,
    timing: { v: 1, sr, parts: parts.map((p) => ({ ...p, at: p.at + MP3_DELAY_SAMPLES })), length: clip.samples.length, lead: clip.lead, tail: clip.tail },
  };
}

/** Mono MP3, 64 kbps. */
export function encodeMp3(samples: Float32Array, sampleRate: number): Uint8Array {
  const enc = new Mp3Encoder(1, sampleRate, 64);
  const pcm = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  const chunks: Uint8Array[] = [];
  const block = 1152 * 8;
  for (let i = 0; i < pcm.length; i += block) {
    const out = enc.encodeBuffer(pcm.subarray(i, i + block));
    if (out.length) chunks.push(new Uint8Array(out));
  }
  const end = enc.flush();
  if (end.length) chunks.push(new Uint8Array(end));
  const merged = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let off = 0;
  for (const c of chunks) {
    merged.set(c, off);
    off += c.length;
  }
  return merged;
}
