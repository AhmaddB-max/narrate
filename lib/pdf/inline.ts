/**
 * Inline text cleanup applied to every reconstructed paragraph.
 *
 * Goal: text that sounds right when spoken. We remove citation scaffolding that
 * a human narrator would silently skip, while being conservative enough not to
 * eat real content. Each rule counts what it removed for the cleaning report.
 */

export interface InlineCounts {
  citations: number;
  superscripts: number;
  links: number;
}

const NAME = String.raw`[A-Z\p{Lu}][\p{L}'’\-]+`;
const YEAR = String.raw`(?:1[5-9]\d\d|20\d\d)[a-z]?|n\.d\.|in press|forthcoming`;
const PAGES = String.raw`(?:,?\s*(?:pp?|ch|chap|sec)\.?\s*[\divxlc]+(?:\s*[-–]\s*\d+)?)`;

/**
 * One author-year reference, e.g. "Smith 2019", "Smith & Jones, 2019a, p. 4",
 * "Smith et al. 2019", "see Smith, 2019".
 */
const AUTHOR_YEAR = new RegExp(
  String.raw`^(?:(?:see|cf\.?|e\.g\.,?|i\.e\.,?|also|see also)\s+)?${NAME}(?:\s+(?:et\s+al\.?|and|&)(?:\s+${NAME})?)?(?:,\s*${NAME})*,?\s+(?:${YEAR})(?:\s*,\s*(?:${YEAR}))*${PAGES}?$`,
  "u",
);

const PARENTHETICAL = /\s?\(([^()]{3,240})\)/g;
const BRACKET_NUMERIC = /\s?\[(?:\d{1,4}(?:\s*[-–,]\s*\d{1,4})*)\]/g;
const NARRATIVE_YEAR = new RegExp(String.raw`(${NAME}(?:\s+et\s+al\.)?)\s\((?:${YEAR})${PAGES}?\)`, "gu");
// "end of sentence.12 Next" or "word,3 next" — footnote numbers glued to words.
const GLUED_NOTE = /(\p{Ll}{2,}[.,;:!?”"’)]?)(\d{1,3})(?=\s|$)/gu;
// "word (12)." numeric citation right before punctuation.
const PAREN_NUMERIC = /\s\((?:\d{1,3}(?:\s*[-–,]\s*\d{1,3})*)\)(?=[.,;:])/g;
const URL = /\b(?:https?:\/\/|www\.)[^\s)>\]]+|\bdoi:\s?\S+/gi;

export function normalizeUnicode(text: string): string {
  return (
    text
      // NFKC expands ligatures (ﬁ → fi), full-width forms, etc.
      .normalize("NFKC")
      // soft hyphens, zero-width characters, BOM
      .replace(/[­​-‍⁠﻿]/g, "")
      .replace(/ /g, " ")
      .replace(/[ \t]+/g, " ")
  );
}

export function cleanInline(input: string, counts: InlineCounts): string {
  let text = input;

  text = text.replace(URL, () => {
    counts.links++;
    return "";
  });

  text = text.replace(BRACKET_NUMERIC, () => {
    counts.citations++;
    return "";
  });

  text = text.replace(PARENTHETICAL, (match, inner: string) => {
    const parts = inner.split(/\s*;\s*/).filter(Boolean);
    if (parts.length && parts.every((p) => AUTHOR_YEAR.test(p.trim()))) {
      counts.citations += parts.length;
      return "";
    }
    return match;
  });

  // "Smith (2019) argues" → "Smith argues"
  text = text.replace(NARRATIVE_YEAR, (_m, name: string) => {
    counts.citations++;
    return name;
  });

  text = text.replace(PAREN_NUMERIC, () => {
    counts.citations++;
    return "";
  });

  text = text.replace(GLUED_NOTE, (_m, word: string) => {
    counts.superscripts++;
    return word;
  });

  return tidy(text);
}

/** Fix spacing artefacts left by removals and line joins. */
export function tidy(text: string): string {
  return text
    .replace(/\s+([.,;:!?)\]”’])/g, "$1")
    .replace(/([(\[“‘])\s+/g, "$1")
    .replace(/\(\s*\)/g, "")
    .replace(/\s{2,}/g, " ")
    .replace(/^[\s,;:]+/, "")
    .trim();
}
