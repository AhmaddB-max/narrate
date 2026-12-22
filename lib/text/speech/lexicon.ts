/**
 * The pronouncing dictionary: words → phonemes, some with several readings.
 *
 * Built by scripts/build-lexicon.mjs from misaki's dictionaries (Apache-2.0)
 * and names from CMUdict (BSD). It ships as one string: alphabetical blocks of
 * words, each word written as "how many letters it shares with the previous
 * one" + the rest. A block is unpacked the first time one of its words is
 * needed, so loading takes milliseconds.
 */
import { addEd, addIng, addS, decodePhones } from "./phones";
import type { Accent } from "./types";

/** Readings by part of speech; DEFAULT always exists. "" means "spell it out". */
export type Entry = string | Record<string, string>;

export class Lexicon {
  readonly gb: boolean;
  private readonly blocks: string[];
  private readonly heads: string[];
  private readonly open = new Map<number, Map<string, string>>();
  private readonly parsed = new Map<string, Entry | null>();

  constructor(
    readonly accent: Accent,
    data: string,
  ) {
    this.gb = accent === "gb";
    this.blocks = data.split("\n");
    this.heads = this.blocks.map((b) => b.slice(1, b.indexOf(" ")));
  }

  private raw(word: string): string | undefined {
    let lo = 0;
    let hi = this.heads.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.heads[mid] <= word) lo = mid;
      else hi = mid - 1;
    }
    let block = this.open.get(lo);
    if (!block) {
      block = new Map();
      let prev = "";
      for (const e of this.blocks[lo].split("\t")) {
        const sp = e.indexOf(" ");
        const w = prev.slice(0, e.charCodeAt(0) - 48) + e.slice(1, sp);
        block.set(w, e.slice(sp + 1));
        prev = w;
      }
      this.open.set(lo, block);
    }
    return block.get(word);
  }

  /** The entry spelled exactly like this. */
  private exact(word: string): Entry | null {
    const hit = this.parsed.get(word);
    if (hit !== undefined) return hit;
    const raw = this.raw(word);
    let entry: Entry | null = null;
    if (raw !== undefined) {
      if (raw.includes("|")) {
        entry = {};
        for (const part of raw.split("|")) {
          const eq = part.indexOf("=");
          entry[eq < 0 ? "DEFAULT" : part.slice(0, eq)] = decodePhones(part.slice(eq + 1));
        }
      } else entry = decodePhones(raw);
    }
    this.parsed.set(word, entry);
    return entry;
  }

  /** The entry for a word as written, allowing for a capital first letter ("House" → house, "paris" → Paris). */
  get(word: string): Entry | null {
    const e = this.exact(word);
    if (e !== null || word.length < 2) return e;
    const lower = word.toLowerCase();
    const cap = lower[0].toUpperCase() + lower.slice(1);
    if (word === cap) return this.exact(lower);
    if (word === lower) return this.exact(cap);
    return null;
  }

  has(word: string): boolean {
    return this.get(word) !== null;
  }
}

/** Misaki's part-of-speech fallback: VBD → VERB, NNS → NOUN… */
export function parentTag(tag: string): string {
  if (tag.startsWith("VB")) return "VERB";
  if (tag.startsWith("NN")) return "NOUN";
  if (tag.startsWith("RB") || tag.startsWith("ADV")) return "ADV";
  if (tag.startsWith("JJ") || tag.startsWith("ADJ")) return "ADJ";
  return tag;
}

export function pick(entry: Entry, tag: string): string {
  if (typeof entry === "string") return entry;
  return entry[tag] ?? entry[parentTag(tag)] ?? entry.DEFAULT;
}

/** Spellings a base word may have had before its ending was added. */
export function stems(word: string): { kind: "s" | "ed" | "ing" | "in"; stems: string[] } | null {
  const w = word;
  if (w.length > 2 && w.endsWith("s")) {
    const c: string[] = [];
    if (w.endsWith("'s")) return { kind: "s", stems: [w.slice(0, -2)] };
    if (w.length > 4 && w.endsWith("ies")) c.push(w.slice(0, -3) + "y");
    if (!w.endsWith("ss")) c.push(w.slice(0, -1));
    if (w.length > 4 && w.endsWith("es") && !w.endsWith("ies")) c.push(w.slice(0, -2));
    return c.length ? { kind: "s", stems: c } : null;
  }
  if (w.length > 3 && w.endsWith("d")) {
    const c: string[] = [];
    if (w.endsWith("'d")) return { kind: "ed", stems: [w.slice(0, -2)] };
    if (w.endsWith("ed")) c.push(w.slice(0, -1));
    if (w.length > 4 && w.endsWith("ed") && !w.endsWith("eed")) {
      c.push(w.slice(0, -2));
      if (w.endsWith("ied")) c.unshift(w.slice(0, -3) + "y");
      if (/([bdfgklmnprtvz])\1ed$|cked$/.test(w)) c.push(w.slice(0, -3));
    }
    return c.length ? { kind: "ed", stems: c } : null;
  }
  if (w.length > 4 && w.endsWith("ing")) {
    const c = [...(w.length > 5 ? [w.slice(0, -3)] : []), w.slice(0, -3) + "e"];
    if (w.length > 5 && /([bcdgklmnprstvxz])\1ing$|cking$/.test(w)) c.push(w.slice(0, -4));
    return { kind: "ing", stems: c };
  }
  return null;
}

export function addEnding(stem: string, kind: "s" | "ed" | "ing" | "in", gb: boolean, spelling: string): string {
  if (kind === "s") return addS(stem, gb);
  if (kind === "ed") return addEd(stem, gb);
  return addIng(stem, gb, spelling);
}
