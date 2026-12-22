/**
 * Passages: how sentences are grouped, spaced and cut so the narrator reads
 * like a person telling a story instead of reading a list of sentences.
 *
 * Why: Kokoro plans melody only inside the text it is given in one go. Asked
 * for one sentence at a time it starts every sentence on the same note, at the
 * same loudness, and says short ones slowly. Given two to five sentences
 * together, the melody moves on from one to the next. So:
 *
 *   planPassages()  sentences (as phonemes) → passages, each spoken in one go
 *   planFrom()      the same, but starting at any sentence, with a short first
 *                   passage so sound starts quickly
 *   splitPassage()  a passage's audio + Kokoro's per-phoneme durations → one
 *                   clip per sentence (with word timings), cut in the silence
 *                   between them
 *   pauseAfterMs()  how long to be silent after each sentence
 *
 * Everything stays addressed per sentence, so seeking, highlighting and the
 * stored clips work as before; only the generating is done per passage.
 *
 * Pure logic, no platform code. The numbers were measured on the real voice
 * and on a human narrator; see the notes at each constant.
 */
import { encodePhonemes, type ClipTiming } from "./timing";

// ── What goes in ───────────────────────────────────────────────────────────

/** heading = title line; item = one entry of a list; text = anything else. */
export type UnitKind = "text" | "heading" | "item";

/** One sentence, as the narration index numbers them. */
export interface SpeechUnit {
  /** Misaki phonemes with punctuation, e.g. "ðə tɹˈAn wʌz lˈAt." ("" = nothing to say). */
  phonemes: string;
  /** Which paragraph it belongs to (`Segment.blockId`). */
  block: string | number;
  kind?: UnitKind;
}

export interface PassageOptions {
  /** Voice id; only used for how fast it speaks. */
  voice?: string;
  /** Kokoro's `speed`. Default `speedFor(voice)`. */
  speed?: number;
  /**
   * No pass may be longer than this many seconds of audio (a worst-case estimate is
   * compared with it, not the average). See MAX_PASSAGE_SECONDS.
   */
  maxSeconds?: number;
  /** Length to aim for, seconds. Default TARGET_PASSAGE_SECONDS (never above maxSeconds). */
  targetSeconds?: number;
  /** Aim for the first passage of `planFrom`, seconds. */
  firstSeconds?: number;
}

// ── How long will it be? ───────────────────────────────────────────────────

/** Kokoro's hard limit per pass, without its start and end markers. */
export const MAX_TOKENS = 510;

/**
 * Longest pass. FluidAudio 0.18.5 can produce up to a second of robotic sound at the
 * start of passes longer than about 16 s on recent iPhones unless its vocoder runs in
 * 32-bit precision, which doubles that stage's work (FluidAudio issue 1135).
 */
export const MAX_PASSAGE_SECONDS = 15;
export const TARGET_PASSAGE_SECONDS = 12;
export const FIRST_PASSAGE_SECONDS = 5;

/**
 * Pace of Narrate's voices at speed 1: seconds per token, fixed seconds (silence at both
 * ends), and the `speed` that brings them to about 195 words a minute of actual speech.
 * Left alone most say 210–235, and a human audiobook narrator 170; slowing them further
 * would match him, but Kokoro is at its best near 1, and the listener has a speed control.
 * Fitted on 212–429 passes per voice (8–500 tokens).
 */
const PACE: Record<string, readonly [perToken: number, fixed: number, speed: number]> = {
  af_heart: [0.0591, 0.54, 0.9],
  af_bella: [0.0605, 0.74, 0.93],
  af_nicole: [0.0935, 0.35, 1],
  bf_emma: [0.0544, 0.83, 0.88],
  am_michael: [0.0648, 0.7, 0.95],
  am_fenrir: [0.059, 0.47, 0.9],
  am_puck: [0.0573, 0.57, 0.88],
  bm_george: [0.0618, 0.93, 0.95],
  bm_fable: [0.0506, 1.1, 0.85],
};
const PACE_DEFAULT = [0.0648, 0.93, 0.9] as const;
/** No measured pass was longer than the fit by more than this (seconds at speed 1); af_nicole's by 1.94. */
const PACE_MARGIN = 1.25;
const NICOLE_MARGIN = 2;

/** Blends ("af_heart^af_jessica*0.35") go by their first voice. */
function pace(voice?: string) {
  return PACE[voice?.split(/[*+^]/)[0] ?? ""] ?? PACE_DEFAULT;
}

export function tokenCount(phonemes: string): number {
  return encodePhonemes(phonemes).length;
}

/** Expected length of a pass; `worst` adds the largest error seen. */
export function estimateSeconds(tokens: number, voice?: string, speed = speedFor(voice), worst = false): number {
  const [perToken, fixed] = pace(voice);
  const margin = voice?.startsWith("af_nicole") ? NICOLE_MARGIN : PACE_MARGIN;
  return (fixed + perToken * tokens + (worst ? margin : 0)) / speed;
}

/** Kokoro's `speed` that brings a voice to an audiobook pace. */
export function speedFor(voice?: string): number {
  return pace(voice)[2];
}

// ── Passages ───────────────────────────────────────────────────────────────

/** A sentence (or, for very long ones, part of one) inside a passage. */
export interface PassageSentence {
  /** Index in the `units` given to the planner. */
  index: number;
  /** 0 for a whole sentence; 0, 1, 2… for the parts of one that is too long for one pass. */
  part: number;
  parts: number;
  /** Its tokens in the passage (end exclusive), not counting Kokoro's start marker. */
  tokenStart: number;
  tokenEnd: number;
}

/** Text spoken in one go. */
export interface Passage {
  /** What goes to the model. */
  phonemes: string;
  sentences: PassageSentence[];
  tokens: number;
  /** Row of the voice's style table (0-based) to use, see `styleRow`. */
  styleRow: number;
  speed: number;
  /** Expected seconds of audio. */
  seconds: number;
  /**
   * Same key = same audio. It covers everything that decides how the passage sounds
   * except the voice; store clips under "<book>|<voice>|<clipKeyOf(passage, n)>".
   */
  key: string;
  /** Made only to start sooner after a jump; the regular passage replaces it later. */
  starter?: boolean;
}

/** Change when any rule here changes how passages sound, so stored audio is made again. */
export const PASSAGE_VERSION = 1;

/**
 * Which row (0-based) of the voice's style table to use for a pass of `tokens` tokens:
 * the one for its own length, which is what kokoro-js does by itself (FluidAudio and
 * hexgrad's pipeline use the row before; neighbouring rows are practically equal).
 *
 * From about 80 tokens up all rows are nearly the same voice; below that they drift away
 * (cosine similarity to row 120: 0.97 at 80 tokens, 0.84 at 40, 0.53 at 10), so a short
 * line on its own sounds like a slightly different speaker. Passages avoid that by being
 * long; fixed, floored and averaged rows were tried on top and changed nothing measurable.
 */
export function styleRow(tokens: number): number {
  return Math.min(MAX_TOKENS - 1, Math.max(0, tokens));
}

/** 53-bit hash (two FNV-1a passes), as in kokoro/clip-cache.ts. */
function hash(s: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193 ^ s.length;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619);
    h2 = Math.imul(h2 ^ c, 2246822519);
  }
  return (h1 >>> 0).toString(36) + (h2 >>> 0).toString(36) + s.length.toString(36);
}

/** Key of the clip for the n-th sentence of a passage. */
export function clipKeyOf(passage: Passage, n: number): string {
  return `${passage.key}.${n}`;
}

const hasSpeech = (phonemes: string) => /[^\s;:,.!?—…"()“”ˈˌː]/.test(phonemes);

/** Tidy one unit's phonemes; a title without an end mark gets one, so the voice closes it. */
function tidy(unit: SpeechUnit): string {
  const p = unit.phonemes.replace(/\s+/g, " ").trim();
  if (!hasSpeech(p)) return "";
  return /[.!?…:;,—][”")]*$/.test(p) ? p : `${p}.`;
}

interface Piece {
  index: number;
  part: number;
  parts: number;
  phonemes: string;
  tokens: number;
}

/** Cut a sentence that is too long for one pass, at the best clause marks near even sizes. */
function splitLong(phonemes: string, limit: number): string[] {
  const total = tokenCount(phonemes);
  if (total <= limit) return [phonemes];
  const words = phonemes.split(" ");
  const middle = total / 2;
  let best = -1;
  let bestCost = Infinity;
  let at = 0;
  for (let i = 0; i < words.length - 1; i++) {
    at += tokenCount(words[i]) + 1;
    const mark = /[;:.!?…—][”")]*$/.test(words[i]) ? 0 : /[,)”"]$/.test(words[i]) ? 0.15 : /^—/.test(words[i + 1]) ? 0.1 : 1;
    const cost = mark + (Math.abs(at - middle) / middle) * 0.8;
    if (cost < bestCost) {
      bestCost = cost;
      best = i;
    }
  }
  if (best < 0) return [phonemes]; // one endless "word": nothing sensible to do
  return [...splitLong(words.slice(0, best + 1).join(" "), limit), ...splitLong(words.slice(best + 1).join(" "), limit)];
}

interface Limits {
  voice?: string;
  speed: number;
  max: number;
  target: number;
  first: number;
  maxTokens: number;
}

function limits(o: PassageOptions): Limits {
  const speed = o.speed ?? speedFor(o.voice);
  const max = o.maxSeconds ?? MAX_PASSAGE_SECONDS;
  let maxTokens = MAX_TOKENS;
  while (maxTokens > 20 && estimateSeconds(maxTokens, o.voice, speed, true) > max) maxTokens--;
  return { voice: o.voice, speed, max, target: Math.min(o.targetSeconds ?? TARGET_PASSAGE_SECONDS, max), first: o.firstSeconds ?? FIRST_PASSAGE_SECONDS, maxTokens };
}

function build(pieces: Piece[], l: Limits, starter = false): Passage {
  let phonemes = "";
  let tokens = 0;
  const sentences: PassageSentence[] = [];
  for (const p of pieces) {
    if (phonemes) {
      phonemes += " ";
      tokens++;
    }
    sentences.push({ index: p.index, part: p.part, parts: p.parts, tokenStart: tokens, tokenEnd: tokens + p.tokens });
    phonemes += p.phonemes;
    tokens += p.tokens;
  }
  const row = styleRow(tokens);
  const out: Passage = {
    phonemes,
    sentences,
    tokens,
    styleRow: row,
    speed: l.speed,
    seconds: estimateSeconds(tokens, l.voice, l.speed),
    key: hash(`${PASSAGE_VERSION}|${l.speed}|${row}|${phonemes}`),
  };
  if (starter) out.starter = true;
  return out;
}

function piecesOf(units: readonly SpeechUnit[], from: number, to: number, l: Limits): Piece[] {
  const out: Piece[] = [];
  for (let i = from; i < to; i++) {
    const p = tidy(units[i]);
    if (!p) continue;
    const parts = splitLong(p, l.maxTokens);
    parts.forEach((phonemes, part) => out.push({ index: i, part, parts: parts.length, phonemes, tokens: tokenCount(phonemes) }));
  }
  return out;
}

/** Paragraphs shorter than this may share a pass with their neighbours (dialogue, lists). */
const SHORT_BLOCK_TOKENS = 90;
/** A stretch planned as a whole never spans more paragraphs than this, so an edit can't ripple far. */
const RUN_BLOCKS = 8;

/** Split the book into stretches that are planned independently of each other. */
function runs(units: readonly SpeechUnit[]): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let start = 0;
  let blocks = 0;
  for (let i = 1; i <= units.length; i++) {
    const end = i === units.length;
    if (!end) {
      const a = units[i - 1];
      const b = units[i];
      const newBlock = a.block !== b.block;
      if (newBlock) blocks++;
      // A title opens a new stretch, and belongs with the text after it (see planRun).
      const title = b.kind === "heading" && a.kind !== "heading";
      if (!title && !(newBlock && blocks >= RUN_BLOCKS)) continue;
    }
    if (i > start) out.push([start, i]);
    start = i;
    blocks = 0;
  }
  return out;
}

/** Best grouping of one stretch, by dynamic programming over where passages end. */
function planRun(units: readonly SpeechUnit[], from: number, to: number, l: Limits): Passage[] {
  const pieces = piecesOf(units, from, to, l);
  const n = pieces.length;
  if (!n) return [];
  const blockTokens = new Map<string | number, number>();
  for (const p of pieces) blockTokens.set(units[p.index].block, (blockTokens.get(units[p.index].block) ?? 0) + p.tokens);
  const short = (i: number) => (blockTokens.get(units[pieces[i].index].block) ?? 0) < SHORT_BLOCK_TOKENS;
  const heading = (i: number) => units[pieces[i].index].kind === "heading";
  const best = new Array<number>(n + 1).fill(Infinity);
  const back = new Array<number>(n + 1).fill(0);
  best[0] = 0;
  for (let i = 0; i < n; i++) {
    if (best[i] === Infinity) continue;
    let tokens = -1;
    let crossing = 0;
    for (let j = i; j < n; j++) {
      tokens += pieces[j].tokens + 1;
      if (j > i) {
        if (tokens > l.maxTokens) break;
        // Running on over a paragraph's end hides it, except between short ones.
        // A title spoken together with what follows gets a fuller melody and a clear close
        // (af_heart: 14–21 semitones and a 7–10 semitone fall, against 9–11 and 3 alone).
        if (units[pieces[j].index].block !== units[pieces[j - 1].index].block && !heading(j - 1)) crossing += short(j) || short(j - 1) ? 0.05 : 0.6;
      }
      const off = (estimateSeconds(tokens, l.voice, l.speed) - l.target) / l.target;
      let cost = off * off * (off > 0 ? 2 : 1) + crossing;
      // Ending inside a paragraph costs a little, inside a sentence a lot.
      if (j < n - 1) {
        if (heading(j)) cost += 1;
        else if (pieces[j].index === pieces[j + 1].index) cost += 0.5;
        else if (units[pieces[j].index].block === units[pieces[j + 1].index].block) cost += 0.1;
      }
      if (best[i] + cost < best[j + 1]) {
        best[j + 1] = best[i] + cost;
        back[j + 1] = i;
      }
    }
  }
  const out: Passage[] = [];
  for (let j = n; j > 0; j = back[j]) out.push(build(pieces.slice(back[j], j), l));
  return out.reverse();
}

/**
 * Group a book's (or chapter's) sentences into passages. The result depends only on the
 * text, never on where playback starts, so stored audio is found again from anywhere.
 * Units with nothing to say are in no passage.
 */
export function planPassages(units: readonly SpeechUnit[], options: PassageOptions = {}): Passage[] {
  const l = limits(options);
  return runs(units).flatMap(([a, b]) => planRun(units, a, b, l));
}

/** Sentence index → where to find it: [passage, position in it] for each of its parts. */
export function locate(plan: readonly Passage[]): Map<number, Array<[passage: number, position: number]>> {
  const out = new Map<number, Array<[number, number]>>();
  plan.forEach((p, k) =>
    p.sentences.forEach((s, n) => {
      const list = out.get(s.index);
      if (list) list.push([k, n]);
      else out.set(s.index, [[k, n]]);
    }),
  );
  return out;
}

/**
 * What to generate to start reading at `start` when its passage isn't stored yet.
 *
 * If the regular passage begins here and is short, that's it. Otherwise a short starter
 * (the first sentence or two), then the rest of that passage, both marked `starter`;
 * from `next` on, the regular plan applies.
 */
export function planFrom(
  units: readonly SpeechUnit[],
  plan: readonly Passage[],
  start: number,
  options: PassageOptions = {},
): { first: Passage[]; next: number } {
  const l = limits(options);
  const k = plan.findIndex((p) => p.sentences.some((s) => s.index >= start));
  if (k < 0) return { first: [], next: plan.length };
  const whole = plan[k];
  if (whole.sentences[0].index >= start && whole.sentences[0].part === 0 && whole.seconds <= l.first * 1.5) return { first: [whole], next: k + 1 };
  const last = whole.sentences[whole.sentences.length - 1];
  const lastIndex = last.index;
  // The passage may stop inside a long sentence; keep its cut so the next passage carries on from it.
  const pieces = piecesOf(units, start, lastIndex + 1, l).filter((p) => p.index < lastIndex || p.part <= last.part);
  if (pieces.length < 2) return { first: pieces.length ? [build(pieces, l, true)] : [], next: k + 1 };
  let n = 1;
  let tokens = pieces[0].tokens;
  // A title alone is flat; take the first sentence with it when that isn't long.
  const enough = () => (units[pieces[n - 1].index].kind === "heading" ? l.first * 1.6 : l.first);
  while (n < pieces.length && estimateSeconds(tokens + 1 + pieces[n].tokens, l.voice, l.speed) <= enough()) tokens += 1 + pieces[n++].tokens;
  // Don't leave a scrap behind (short passes are Kokoro's weak spot).
  const rest = pieces.slice(n);
  const restTokens = rest.reduce((t, p) => t + p.tokens + 1, 0);
  if (rest.length && estimateSeconds(restTokens, l.voice, l.speed) < 2 && tokens + restTokens <= l.maxTokens) return { first: [build(pieces, l, true)], next: k + 1 };
  const first = [build(pieces.slice(0, n), l, true)];
  for (let i = n; i < pieces.length; ) {
    let j = i + 1;
    let t = pieces[i].tokens;
    while (j < pieces.length && t + 1 + pieces[j].tokens <= l.maxTokens) t += 1 + pieces[j++].tokens;
    first.push(build(pieces.slice(i, j), l, true));
    i = j;
  }
  return { first, next: k + 1 };
}

// ── Silence between sentences ──────────────────────────────────────────────

/**
 * Shortest silence from the end of one sentence's sound to the start of the next, in ms
 * at 1×. Inside a passage Kokoro's own pause is kept when it is longer (up to KEEP_TAIL).
 *
 * Kokoro's own pauses between sentences are good: 0.50 s on the median, half of them
 * 0.35–0.57 s (61 measured, af_heart at speed 0.9). A human narrator (Moby-Dick, chapter
 * 1, 47 sentence ends) had 0.51 s, half of them 0.36–0.70 s. But one in twenty is under
 * 0.1 s and runs two sentences together, there is none where two passages meet, and a
 * paragraph's end sounds like any other. That is what these minimums are for. The
 * narrator's paragraphs: 0.9 s (0.6–1.5 s); after the chapter title: 2 s.
 */
export const PAUSE_MS = {
  /** Between two parts of one very long sentence (a breath at a comma or semicolon). */
  part: 260,
  sentence: 470,
  /** After "…" the thought hangs. */
  trailing: 650,
  /** Between two short paragraphs when speech is involved: a change of speaker. */
  turn: 600,
  item: 600,
  paragraph: 900,
  /** After a title, and before one. */
  afterHeading: 1300,
  beforeHeading: 1600,
  /** A line of stars or a rule between two scenes. */
  scene: 1600,
} as const;

/** Silence after sentence `i` (0 after the last). */
export function pauseAfterMs(units: readonly SpeechUnit[], i: number): number {
  const a = units[i];
  const b = units[i + 1];
  if (!a || !b) return 0;
  if (!hasSpeech(a.phonemes)) return 0;
  if (a.block !== b.block && b.kind !== "heading" && !hasSpeech(b.phonemes)) return PAUSE_MS.scene;
  if (a.kind === "heading") return b.kind === "heading" ? PAUSE_MS.paragraph : PAUSE_MS.afterHeading;
  if (b.kind === "heading") return PAUSE_MS.beforeHeading;
  if (a.block !== b.block) {
    if (a.kind === "item" && b.kind === "item") return PAUSE_MS.item;
    const speech = /[“”"]/;
    return speech.test(a.phonemes) && speech.test(b.phonemes) ? PAUSE_MS.turn : PAUSE_MS.paragraph;
  }
  if (/…[”")]*$/.test(a.phonemes.trim())) return PAUSE_MS.trailing;
  // People don't pause by metronome, so where Kokoro gives no pause of its own this one
  // varies a little, decided by the text so that a sentence always gets the same.
  return PAUSE_MS.sentence + (parseInt(hash(a.phonemes).slice(0, 6), 36) % (2 * SENTENCE_SPREAD_MS + 1)) - SENTENCE_SPREAD_MS;
}
const SENTENCE_SPREAD_MS = 70;

// ── Audio of a passage → clips of its sentences ────────────────────────────

/** What the model returns for a pass. */
export interface PassageAudio {
  samples: Float32Array;
  sampleRate: number;
  /** Token ids as sent, with the start and end markers. */
  ids: ArrayLike<number>;
  /** Frames per token, same length as `ids`. */
  durations: ArrayLike<number>;
}

export interface SentenceClip {
  index: number;
  part: number;
  parts: number;
  /** The sound, faded in and out over a few milliseconds of near-silence. */
  samples: Float32Array;
  /** Near-silent samples left at the start and end; `gapMs` takes them off the pause. */
  lead: number;
  tail: number;
  /** Word timings of this clip (add the MP3 delay to `parts[].at` if it is stored as MP3). */
  timing: ClipTiming;
}

const isSound = (id: number) => id > 16 && !(id >= 156 && id <= 158);
/** Near-silence kept around a sentence (seconds), so soft first and last sounds survive. */
const KEEP_LEAD = 0.04;
/** Kokoro's own pause after a sentence is kept up to this long. */
const KEEP_TAIL = 0.65;

/** Loudness (dB) of consecutive 5 ms steps. */
function envelope(x: Float32Array, step: number): Float32Array {
  const out = new Float32Array(Math.ceil(x.length / step));
  for (let i = 0; i < out.length; i++) {
    let e = 0;
    const to = Math.min(x.length, (i + 1) * step);
    for (let k = i * step; k < to; k++) e += x[k] * x[k];
    out[i] = 10 * Math.log10(e / Math.max(1, to - i * step) + 1e-10);
  }
  return out;
}

/**
 * Cut a passage's audio into its sentences. Kokoro's durations say where each phoneme
 * lies; the cut goes through the quietest moment of the pause between two sentences,
 * and each side is trimmed back to where its sound really ends or begins.
 *
 * Returns null if the durations don't belong to this passage (then the audio can't be
 * split: speak its sentences one by one instead).
 */
export function splitPassage(passage: Passage, audio: PassageAudio): SentenceClip[] | null {
  const { samples, sampleRate, ids, durations } = audio;
  const expected = encodePhonemes(passage.phonemes);
  if (ids.length !== expected.length + 2 || durations.length !== ids.length) return null;
  for (let i = 0; i < expected.length; i++) if (Number(ids[i + 1]) !== expected[i]) return null;
  const start = new Float64Array(ids.length + 1);
  for (let i = 0; i < ids.length; i++) start[i + 1] = start[i] + Math.max(0, Number(durations[i]));
  const frames = start[ids.length];
  if (!(frames > 0) || !samples.length) return null;
  const spf = samples.length / frames;
  /** First sample of token `t` of the passage. */
  const at = (t: number) => start[t + 1] * spf;

  const step = Math.max(1, Math.round(sampleRate * 0.005));
  const env = envelope(samples, step);
  const loud = Float32Array.from(env).sort()[Math.floor(env.length * 0.95)];
  const quiet = loud - 42;
  const bounds = passage.sentences.map((s) => {
    let a = s.tokenStart;
    let b = s.tokenEnd - 1;
    while (a < b && !isSound(expected[a])) a++;
    while (b > a && !isSound(expected[b])) b--;
    return { from: at(a), last: (at(b) + at(b + 1)) / 2 };
  });
  // Cuts between neighbours. The pause itself is mostly counted in the last phoneme's
  // duration (sound stops 0.3 s before that ends, on the median) and the next sound comes a
  // little early, so look from the middle of the last phoneme on, and take the longest quiet
  // stretch there (not the short closure of a final "t" or "k"). Cut near its end: the
  // pause belongs to the sentence before it.
  const cuts = [0];
  for (let n = 1; n < bounds.length; n++) {
    const lo = Math.max(1, Math.floor(bounds[n - 1].last / step));
    const hi = Math.min(env.length - 2, Math.max(lo + 1, Math.ceil(bounds[n].from / step) + 2));
    let best = lo;
    let bestE = Infinity;
    let longest = 0;
    let run = 0;
    let runEnd = -1;
    const lead = Math.ceil((KEEP_LEAD * sampleRate) / step);
    for (let i = lo; i <= hi; i++) {
      const e = env[i - 1] + env[i] + env[i + 1];
      if (e < bestE) {
        bestE = e;
        best = i;
      }
      run = env[i] < quiet ? run + 1 : 0;
      if (run > longest) {
        longest = run;
        runEnd = i;
      }
    }
    cuts.push(Math.min(samples.length, Math.round((longest >= 6 ? runEnd + 1 - Math.min(lead, longest >> 1) : best + 0.5) * step)));
  }
  cuts.push(samples.length);

  return passage.sentences.map((s, n) => {
    const lo = Math.ceil(cuts[n] / step);
    const hi = Math.max(lo + 1, Math.floor(cuts[n + 1] / step));
    let first = lo;
    while (first < hi - 1 && env[first] < quiet) first++;
    let last = hi - 1;
    while (last > first && env[last] < quiet) last--;
    const from = Math.max(cuts[n], first * step - Math.round(KEEP_LEAD * sampleRate));
    const to = Math.min(cuts[n + 1], (last + 1) * step + Math.round(KEEP_TAIL * sampleRate));
    const clip = samples.slice(from, to);
    // Now and then Kokoro runs two short sentences together: no silence to cut in. Let the sound die away instead of stopping short.
    const tight = to - (last + 1) * step < sampleRate * 0.015;
    fade(clip, Math.round(sampleRate * 0.004), Math.round(sampleRate * (tight ? 0.04 : 0.012)));
    return {
      index: s.index,
      part: s.part,
      parts: s.parts,
      samples: clip,
      lead: Math.max(0, first * step - from),
      tail: Math.max(0, to - (last + 1) * step),
      timing: {
        v: 1,
        sr: sampleRate,
        parts: [{ at: Math.round(at(s.tokenStart) - from), spf, ids: expected.slice(s.tokenStart, s.tokenEnd), dur: Array.from({ length: s.tokenEnd - s.tokenStart }, (_, k) => Number(durations[s.tokenStart + 1 + k])) }],
      },
    };
  });
}

function fade(x: Float32Array, inn: number, out: number) {
  const a = Math.min(inn, x.length >> 1);
  const b = Math.min(out, x.length >> 1);
  for (let i = 0; i < a; i++) x[i] *= i / a;
  for (let i = 0; i < b; i++) x[x.length - 1 - i] *= i / b;
}

/** Join the parts of one long sentence into a single clip, with a breath between them. */
export function joinParts(parted: readonly SentenceClip[]): SentenceClip {
  if (parted.length === 1) return parted[0];
  const sr = parted[0].timing.sr;
  const breath = Math.round((PAUSE_MS.part / 1000) * sr);
  // A pass ends with more silence than a breath; drop the excess.
  const clips = parted.map((c, i) => {
    const extra = i < parted.length - 1 ? Math.min(c.tail, Math.max(0, c.tail + parted[i + 1].lead - breath)) : 0;
    return extra ? { ...c, samples: c.samples.subarray(0, c.samples.length - extra), tail: c.tail - extra } : c;
  });
  const gaps = clips.map((c, i) => (i ? Math.max(0, breath - clips[i - 1].tail - c.lead) : 0));
  const samples = new Float32Array(clips.reduce((n, c, i) => n + gaps[i] + c.samples.length, 0));
  const parts: ClipTiming["parts"] = [];
  let at = 0;
  clips.forEach((c, i) => {
    at += gaps[i];
    samples.set(c.samples, at);
    for (const p of c.timing.parts) parts.push({ ...p, at: p.at + at });
    at += c.samples.length;
  });
  return { index: clips[0].index, part: 0, parts: 1, samples, lead: clips[0].lead, tail: clips[clips.length - 1].tail, timing: { v: 1, sr, parts } };
}

/**
 * Silence to insert after a clip so that the pause heard is at least `pauseMs`: what's
 * already quiet at the two clip edges is taken off. `overheadMs` is silence the storage
 * format adds between clips (MP3 encoder delay and padding; 0 for raw audio).
 */
export function gapMs(pauseMs: number, before: Pick<SentenceClip, "tail" | "timing">, after: Pick<SentenceClip, "lead" | "timing"> | null, overheadMs = 0): number {
  const lead = after ? after.lead / after.timing.sr : KEEP_LEAD;
  return Math.max(0, Math.round(pauseMs - (before.tail / before.timing.sr + lead) * 1000 - overheadMs));
}
