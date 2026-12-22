/**
 * A book as the narrator will speak it: the one place where text becomes
 * something a voice can say, the same for the website, the iPhone and the Mac.
 *
 *   sentences (narration index) → phonemes (lib/text/speech) → passages (./passages)
 *
 * Work is done section by section (a section ends before a title, or at the end
 * of a paragraph once it is long enough), in small slices so the page never
 * stutters, and only where it is needed: near the listener first. Where sections
 * end depends only on the book, so the same audio is found again from anywhere.
 *
 * Indexes everywhere are the narration index's segment numbers.
 */
import { accentOf, loadSpeech, phonemize, type Accent, type Override, type SpeechToken } from "../text/speech";
import type { Segment } from "../text/narration";
import { clipKeyOf, pauseAfterMs, planFrom, planPassages, type Passage, type PassageOptions, type SpeechUnit } from "./passages";
import { phonemeWords, type ClipTiming } from "./timing";

/** What this needs from a segment. */
export type PlanSegment = Pick<Segment, "text" | "blockId" | "isHeading" | "endsBlock">;

export interface SpokenUnit extends SpeechUnit {
  /** Every word of the displayed sentence with what is said for it. */
  tokens: SpeechToken[];
}

/** Where a sentence's audio lives: one entry per part (nearly always one). */
export interface ClipRef {
  passage: Passage;
  /** Position in `passage.sentences`. */
  n: number;
  /** Clip key without book and voice. */
  key: string;
}

interface Section {
  from: number;
  to: number;
  units: SpokenUnit[] | null;
  plan: Passage[];
  clips: Map<number, ClipRef[]>;
  loading: Promise<void> | null;
}

/** A section is closed at the first paragraph end after this many sentences. */
const SECTION_SENTENCES = 80;
/** Give the page a turn after this much work, ms. */
const SLICE_MS = 8;

const clock = () => (typeof performance === "undefined" ? Date.now() : performance.now());
const breathe = () => new Promise<void>((r) => setTimeout(r, 0));

export interface BookSpeechOptions extends PassageOptions {
  voice: string;
  overrides?: readonly Override[];
}

export class BookSpeech {
  readonly voice: string;
  readonly accent: Accent;
  readonly length: number;
  private readonly sections: Section[] = [];
  private readonly sectionOf: Int32Array;

  constructor(
    private readonly segments: readonly PlanSegment[],
    private readonly options: BookSpeechOptions,
  ) {
    this.voice = options.voice;
    this.accent = accentOf(options.voice);
    this.length = segments.length;
    this.sectionOf = new Int32Array(segments.length);
    let from = 0;
    const close = (to: number) => {
      if (to <= from) return;
      this.sectionOf.fill(this.sections.length, from, to);
      this.sections.push({ from, to, units: null, plan: [], clips: new Map(), loading: null });
      from = to;
    };
    segments.forEach((s, i) => {
      if (s.isHeading && !segments[i - 1]?.isHeading) close(i);
      else if (s.endsBlock && i + 1 - from >= SECTION_SENTENCES) close(i + 1);
    });
    close(segments.length);
  }

  /** True once sentence `i` can be looked up. */
  ready(i: number): boolean {
    return !!this.sections[this.sectionOf[i]]?.units;
  }

  /** The sentences prepared together with `i`: [from, to). */
  range(i: number): [from: number, to: number] {
    const s = this.sections[this.sectionOf[i]];
    return s ? [s.from, s.to] : [this.length, this.length];
  }

  /** Prepare the section sentence `i` is in. Cheap when it's already done. */
  ensure(i: number): Promise<void> {
    const s = this.sections[this.sectionOf[i]];
    if (!s || s.units) return Promise.resolve();
    s.loading ??= this.prepare(s).catch((e: unknown) => {
      s.loading = null;
      throw e;
    });
    return s.loading;
  }

  /** Prepare the whole book, starting at sentence `start` and wrapping round. Calls back after each section. */
  async ensureAll(start = 0, onSection?: (from: number, to: number) => void, signal?: AbortSignal): Promise<void> {
    const first = this.sectionOf[Math.min(Math.max(0, start), Math.max(0, this.length - 1))] ?? 0;
    for (let k = 0; k < this.sections.length; k++) {
      if (signal?.aborted) return;
      const s = this.sections[(first + k) % this.sections.length];
      await this.ensure(s.from);
      if (signal?.aborted) return;
      onSection?.(s.from, s.to);
    }
  }

  private async prepare(s: Section): Promise<void> {
    await loadSpeech(this.accent);
    const units: SpokenUnit[] = [];
    let started = clock();
    for (let i = s.from; i < s.to; i++) {
      const seg = this.segments[i];
      const r = phonemize(seg.text, { accent: this.accent, heading: seg.isHeading, overrides: this.options.overrides });
      units.push({ phonemes: r.phonemes, tokens: r.tokens, block: seg.blockId, kind: seg.isHeading ? "heading" : "text" });
      if (clock() - started > SLICE_MS) {
        await breathe();
        started = clock();
      }
    }
    const plan = planPassages(units, this.options).map((p) => ({ ...p, sentences: p.sentences.map((x) => ({ ...x, index: x.index + s.from })) }));
    for (const passage of plan)
      passage.sentences.forEach((x, n) => {
        const ref = { passage, n, key: clipKeyOf(passage, n) };
        const list = s.clips.get(x.index);
        if (list) list.push(ref);
        else s.clips.set(x.index, [ref]);
      });
    s.plan = plan;
    s.units = units;
  }

  /** The spoken form of sentence `i`, or null if its section isn't prepared. */
  unit(i: number): SpokenUnit | null {
    const s = this.sections[this.sectionOf[i]];
    return s?.units?.[i - s.from] ?? null;
  }

  /** Clips of sentence `i` in the regular plan; [] when there is nothing to say; null when not prepared. */
  clips(i: number): ClipRef[] | null {
    const s = this.sections[this.sectionOf[i]];
    return s?.units ? (s.clips.get(i) ?? []) : null;
  }

  /** The regular passages of the section sentence `i` is in, in order (null when not prepared). */
  passages(i: number): readonly Passage[] | null {
    const s = this.sections[this.sectionOf[i]];
    return s?.units ? s.plan : null;
  }

  /**
   * What to generate to start speaking at sentence `i` when its regular clip isn't stored:
   * a short starter passage, then the rest of that passage. Keep their audio in memory only.
   * After them the regular plan carries on (at the next passage).
   */
  starters(i: number): Passage[] | null {
    const s = this.sections[this.sectionOf[i]];
    if (!s?.units) return null;
    const local = s.plan.map((p) => ({ ...p, sentences: p.sentences.map((x) => ({ ...x, index: x.index - s.from })) }));
    return planFrom(s.units, local, i - s.from, this.options).first.map((p) => ({ ...p, sentences: p.sentences.map((x) => ({ ...x, index: x.index + s.from })) }));
  }

  /** Silence after sentence `i`, ms at 1× (see `gapMs` in ./passages). */
  pauseAfter(i: number): number {
    const a = this.unit(i);
    if (!a || i + 1 >= this.length) return 0;
    const next = this.segments[i + 1];
    // Across sections, judge the next sentence by its text alone (its place, quotation marks, and whether there is
    // anything to say), so the pause is the same whether or not that section happens to be prepared.
    const same = this.sectionOf[i + 1] === this.sectionOf[i] ? this.unit(i + 1) : null;
    const b: SpeechUnit = same ?? { phonemes: /[\p{L}\p{N}]/u.test(next.text) ? next.text : "", block: next.blockId, kind: next.isHeading ? "heading" : "text" };
    return pauseAfterMs([a, b], 0);
  }
}

/** When each displayed word is said, in seconds into the clip. */
export interface TokenTime {
  /** Character range in the displayed sentence. */
  start: number;
  end: number;
  from: number;
  to: number;
}

/**
 * Exact word times: the phonemes the voice spoke are the ones made from these words, so
 * they can be counted off one by one instead of being matched up by likeness. Null when
 * they don't add up (another version's audio): fall back to the alignment in ./timing.
 */
export function tokenTimes(tokens: readonly SpeechToken[], phonemes: string, timing: ClipTiming): TokenTime[] | null {
  const spoken = phonemeWords(timing);
  // Group number of every character: runs of sound between spaces and punctuation, as phonemeWords cuts them.
  const group = new Int32Array(phonemes.length).fill(-1);
  let count = 0;
  let open = false;
  for (let i = 0; i < phonemes.length; i++) {
    const c = phonemes[i];
    if (/[\s;:,.!?—…"()“”]/.test(c)) open = false;
    else {
      // Stress marks alone are not a sound.
      if (!open) count++;
      open = true;
      group[i] = count - 1;
    }
  }
  if (count !== spoken.length) return null;
  const out: TokenTime[] = [];
  const members = new Map<number, number[]>();
  for (const t of tokens) {
    if (!t.isWord || !t.phonemes) continue;
    let a = -1;
    let b = -1;
    for (let i = t.phonemeStart; i < t.phonemeEnd; i++)
      if (group[i] >= 0) {
        if (a < 0) a = group[i];
        b = group[i];
      }
    if (a < 0) continue;
    if (a === b) members.set(a, [...(members.get(a) ?? []), out.length]);
    out.push({ start: t.start, end: t.end, from: spoken[a].start, to: spoken[b].end });
  }
  // Words written together ("well-known") share one run of sound: divide it by length.
  for (const [g, list] of members) {
    if (list.length < 2) continue;
    const sizes = list.map((k) => Math.max(1, out[k].end - out[k].start));
    const total = sizes.reduce((x, y) => x + y, 0);
    let at = spoken[g].start;
    list.forEach((k, j) => {
      const next = at + ((spoken[g].end - spoken[g].start) * sizes[j]) / total;
      out[k].from = at;
      out[k].to = next;
      at = next;
    });
  }
  return out;
}
