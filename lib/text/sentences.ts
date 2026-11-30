/**
 * Sentence segmentation tuned for narration.
 *
 * Uses Intl.Segmenter when available (handles quotes, ellipses and most
 * languages), then repairs its classic failure — splitting after abbreviations
 * like "Dr." or initials like "J. R." — and breaks very long sentences at
 * clause boundaries so speech engines (Chrome especially) stay reliable and
 * highlighting stays meaningful.
 */

const ABBREVIATIONS = new Set(
  [
    "mr", "mrs", "ms", "dr", "prof", "sr", "jr", "st", "vs", "etc", "e.g", "i.e", "cf", "al", "fig",
    "no", "vol", "vols", "pp", "p", "ch", "chap", "ed", "eds", "inc", "ltd", "co", "corp", "jan",
    "feb", "mar", "apr", "jun", "jul", "aug", "sep", "sept", "oct", "nov", "dec", "u.s", "u.k",
    "a.m", "p.m", "approx", "dept", "est", "gen", "gov", "lt", "col", "sgt", "capt", "mt", "rev",
    "hon", "op", "cit", "ibid", "viz", "ca", "c", "b", "d", "fl", "trans", "repr",
  ].map((a) => a.toLowerCase()),
);

const MAX_SENTENCE_CHARS = 320;

type SegmenterCtor = new (
  locale?: string,
  options?: { granularity: "sentence" },
) => { segment(input: string): Iterable<{ segment: string }> };

function rawSegments(text: string, locale = "en"): string[] {
  const Seg = (Intl as unknown as { Segmenter?: SegmenterCtor }).Segmenter;
  if (Seg) {
    const segmenter = new Seg(locale, { granularity: "sentence" });
    return Array.from(segmenter.segment(text), (s) => s.segment);
  }
  return text.match(/[^.!?…]+(?:[.!?…]+["'”’)\]]*|$)\s*/g) ?? [text];
}

function endsWithAbbreviation(segment: string): boolean {
  const trimmed = segment.trimEnd();
  if (!trimmed.endsWith(".")) return false;
  const lastWord = trimmed.slice(0, -1).split(/\s+/).pop() ?? "";
  const word = lastWord.replace(/^[("“‘']+/, "").toLowerCase();
  if (!word) return false;
  // Single capital initial: "J." in "J. R. R. Tolkien"
  if (/^\p{Lu}$/u.test(lastWord.replace(/^[("“‘']+/, ""))) return true;
  return ABBREVIATIONS.has(word);
}

function splitLong(sentence: string): string[] {
  if (sentence.length <= MAX_SENTENCE_CHARS) return [sentence];
  const out: string[] = [];
  let rest = sentence;
  while (rest.length > MAX_SENTENCE_CHARS) {
    const window = rest.slice(0, MAX_SENTENCE_CHARS);
    // Prefer the last strong clause break, then a comma, then a space.
    let cut = Math.max(window.lastIndexOf("; "), window.lastIndexOf(": "), window.lastIndexOf(" — "));
    if (cut < MAX_SENTENCE_CHARS * 0.4) cut = window.lastIndexOf(", ");
    if (cut < MAX_SENTENCE_CHARS * 0.4) cut = window.lastIndexOf(" ");
    if (cut <= 0) cut = MAX_SENTENCE_CHARS;
    out.push(rest.slice(0, cut + 1).trim());
    rest = rest.slice(cut + 1).trimStart();
  }
  if (rest.trim()) out.push(rest.trim());
  return out;
}

export function splitSentences(text: string, locale?: string): string[] {
  const segments = rawSegments(text, locale);
  const merged: string[] = [];
  for (const seg of segments) {
    const last = merged[merged.length - 1];
    // Merge when the split came after an abbreviation, left a tiny fragment, or the
    // "next sentence" starts in lowercase (e.g. after “Stop!” she said).
    if (last !== undefined && (endsWithAbbreviation(last) || last.trim().length < 3 || /^\s*\p{Ll}/u.test(seg))) {
      merged[merged.length - 1] = last + seg;
    } else {
      merged.push(seg);
    }
  }
  return merged
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .flatMap(splitLong);
}

export function countWords(text: string): number {
  const m = text.match(/\S+/g);
  return m ? m.length : 0;
}
