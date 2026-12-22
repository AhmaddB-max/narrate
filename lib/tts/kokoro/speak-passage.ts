/**
 * The heart of the voice worker, without anything browser-specific, so the
 * tests can run the very same code on real Kokoro output in Node:
 *
 *   passage (phonemes) → one pass of the model → one clip per sentence
 *   (→ MP3, in ./encode-clip.ts)
 *
 * If the pass can't be cut into its sentences (the model gave no durations, or
 * they don't belong to these phonemes), or the pass fails, its sentences are
 * spoken one by one instead. Nothing is ever skipped.
 */
import { splitPassage, styleRow, type Passage, type SentenceClip } from "../passages";
import { encodePhonemes } from "../timing";

/** What one run of the model gives. */
export interface ModelOutput {
  samples: Float32Array;
  sampleRate: number;
  /** Frames per token, start and end markers included; null when the model doesn't report them. */
  durations: ArrayLike<number> | null;
}

/** Run the model on token ids (start and end markers included) with a row of the voice's style table. */
export type RunModel = (ids: number[], row: number, speed: number) => Promise<ModelOutput>;

export interface SpokenPassage {
  clips: SentenceClip[];
  /** Why the sentences were spoken one by one, if they were. */
  apart?: string;
}

/** The n-th sentence of a passage as a passage of its own. */
export function alone(passage: Passage, n: number): Passage {
  const s = passage.sentences[n];
  // Characters and tokens go one to one, except characters Kokoro doesn't know, which have no token.
  let token = 0;
  let phonemes = "";
  for (const c of passage.phonemes) {
    if (!encodePhonemes(c).length) continue;
    if (token >= s.tokenStart && token < s.tokenEnd) phonemes += c;
    token++;
  }
  const tokens = s.tokenEnd - s.tokenStart;
  return { ...passage, phonemes, tokens, styleRow: styleRow(tokens), sentences: [{ ...s, tokenStart: 0, tokenEnd: tokens }] };
}

const withMarkers = (phonemes: string) => [0, ...encodePhonemes(phonemes), 0];

/** Audible, and made of real numbers (a graphics chip in trouble can return nonsense). */
function sane(x: Float32Array): boolean {
  let peak = 0;
  for (let i = 0; i < x.length; i++) {
    const v = Math.abs(x[i]);
    if (!(v < 100)) return false;
    if (v > peak) peak = v;
  }
  return peak > 1e-4;
}

async function inOneGo(passage: Passage, run: RunModel): Promise<SentenceClip[] | string> {
  const ids = withMarkers(passage.phonemes);
  const out = await run(ids, passage.styleRow, passage.speed);
  if (!sane(out.samples)) return "the model returned no usable sound";
  if (out.durations) {
    const clips = splitPassage(passage, { samples: out.samples, sampleRate: out.sampleRate, ids, durations: out.durations });
    if (clips) return clips;
  }
  if (passage.sentences.length > 1) return out.durations ? "the durations don't belong to this passage" : "the model gave no durations";
  // A single sentence needs no cutting, only its edges found; without durations its word times are estimated later.
  const [clip] = splitPassage(passage, { samples: out.samples, sampleRate: out.sampleRate, ids, durations: ids.map(() => 1) }) ?? [];
  return clip ? [{ ...clip, timing: { ...clip.timing, parts: [] } }] : "the sentence has no tokens";
}

/**
 * Speak a passage. `canSplit`: the model is known to report durations (when it doesn't,
 * a pass over several sentences would be wasted work). `onStep` is called before each
 * further pass when sentences are spoken one by one: a sign of life.
 */
export async function speakPassage(passage: Passage, run: RunModel, opts: { canSplit?: boolean; onStep?: () => void } = {}): Promise<SpokenPassage> {
  const single = passage.sentences.length === 1;
  let why = "the model gave no durations";
  if (single || opts.canSplit !== false) {
    try {
      const r = await inOneGo(passage, run);
      if (typeof r !== "string") return { clips: r };
      why = r;
    } catch (err) {
      if (single) throw err;
      why = err instanceof Error ? err.message : String(err);
    }
    if (single) throw new Error(why);
  }
  const clips: SentenceClip[] = [];
  for (let n = 0; n < passage.sentences.length; n++) {
    opts.onStep?.();
    const r = await inOneGo(alone(passage, n), run);
    if (typeof r === "string") throw new Error(r);
    clips.push(r[0]);
  }
  return { clips, apart: why };
}
