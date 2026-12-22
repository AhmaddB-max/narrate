/**
 * A small part-of-speech tagger (averaged perceptron, after Honnibal's
 * "A good part-of-speech tagger in about 200 lines of Python").
 *
 * It tells "to record" from "a record" and "the" before a noun from "the"
 * before a pause. Trained by tools outside the app on public-domain novels
 * labelled by spaCy's transformer model; the weights are rounded to whole
 * numbers and small ones dropped.
 */

export interface TagToken {
  /** As written, with straight apostrophes. */
  text: string;
  /** Tag known beforehand (punctuation, numbers). */
  fixed?: string;
}

/** Features of position i. `t` holds lower-cased, normalised words; `raw` the originals. Must match the trainer. */
export function features(t: readonly string[], raw: readonly string[], i: number, p1: string, p2: string): string[] {
  const w = t[i];
  const n = t.length;
  const prev = i > 0 ? t[i - 1] : "<s>";
  const prev2 = i > 1 ? t[i - 2] : "<s>";
  const next = i + 1 < n ? t[i + 1] : "</s>";
  const next2 = i + 2 < n ? t[i + 2] : "</s>";
  const s3 = w.slice(-3);
  const r = raw[i];
  const first = i === 0 || /^[“”.!?…:"(—]$/.test(prev);
  const cap = /^\p{Lu}/u.test(r) ? (r.length > 1 && r === r.toUpperCase() ? "A" : "C") : "l";
  const shape = (first ? "1" : "0") + cap + (w.includes("-") ? "h" : "");
  return [
    "b",
    "w" + w,
    "s" + s3,
    "S" + w.slice(-2),
    "4" + w.slice(-4),
    "P" + w.slice(0, 3),
    "c" + shape,
    "C" + shape + p1,
    "1" + p1,
    "2" + p1 + " " + p2,
    "x" + p1 + " " + w,
    "p" + prev,
    "q" + prev2,
    "n" + next,
    "m" + next2,
    "N" + next.slice(-3),
    "O" + prev.slice(-3),
    "y" + p1 + " " + next,
    "z" + s3 + " " + p1,
    "u" + w + " " + next,
    "v" + prev + " " + w,
  ];
}

export const normWord = (w: string): string => (/^[\d.,:-]*\d[\d.,:-]*$/.test(w) ? "0" : w.toLowerCase());

/** After these, "that" introduces a clause ("I knew that the…", "so that he…"), so it is weak. */
const CLAUSE_START = /^(i|he|she|they|we|you|it|there|the|a|an|this|these|those|my|his|her|its|our|their|such|every|if|when)$/;
const BE = /^(is|was|'s|are|were|be|isn't|wasn't|and|than|of|to|for|with|by)$/;

export class Tagger {
  private readonly tags: string[];
  private readonly weights = new Map<string, string>();
  private readonly sure = new Map<string, string>();

  /** Data: tags \n words with one certain tag \n feature<TAB>weights… (see scripts/build-lexicon.mjs). */
  constructor(data: string) {
    const [tags, sure, ...rest] = data.split("\n");
    this.tags = tags.split(" ");
    for (const group of sure.split("\t")) {
      const [tag, ...words] = group.split(" ");
      for (const w of words) this.sure.set(w, tag);
    }
    let prev = "";
    for (const line of rest) {
      const cut = line.indexOf("\t");
      const f = prev.slice(0, line.charCodeAt(0) - 48) + line.slice(1, cut);
      this.weights.set(f, line.slice(cut + 1));
      prev = f;
    }
  }

  tag(tokens: readonly TagToken[]): string[] {
    const t = tokens.map((x) => normWord(x.text));
    const raw = tokens.map((x) => x.text);
    const out: string[] = [];
    const scores = new Float64Array(this.tags.length);
    let p1 = "<s>";
    let p2 = "<s>";
    for (let i = 0; i < tokens.length; i++) {
      let tag = tokens[i].fixed ?? this.sure.get(t[i]);
      if (t[i] === "that" && CLAUSE_START.test(t[i + 1] ?? "") && !BE.test(t[i - 1] ?? "")) tag = "IN";
      if (!tag) {
        scores.fill(0);
        for (const f of features(t, raw, i, p1, p2)) {
          const w = this.weights.get(f);
          if (!w) continue;
          // Pairs of characters: tag, weight + 80.
          for (let k = 0; k < w.length; k += 2) scores[w.charCodeAt(k) - 48] += w.charCodeAt(k + 1) - 80;
        }
        let best = 0;
        for (let k = 1; k < scores.length; k++) if (scores[k] > scores[best]) best = k;
        tag = this.tags[best];
      }
      out.push(tag);
      p2 = p1;
      p1 = tag;
    }
    return out;
  }
}
