/**
 * Text for voices that take text: device and cloud voices, which misread some
 * words, get a copy with those words respelled. (The natural narrator no longer
 * uses this: it speaks phonemes made by lib/text/speech.) Also home of `wordKey`,
 * which your saved pronunciations are filed under.
 *
 * The page shows the book's text; the voice gets a "spoken" copy with fixes
 * applied word by word, so highlighting can still map every spoken word back
 * to the word on the page. In order:
 *   1. Your own pronunciations (Settings → Pronunciation, or select a word →
 *      Fix pronunciation): a word → how it should sound, for every book.
 *   2. Text the voices misread: Roman numerals after "Chapter", "Part"…, and
 *      regnal numbers ("Henry VIII"), common abbreviations ("e.g.", "i.e.",
 *      "etc.", "vs.", "Fig.", "No. 5", "pp."), stray PDF characters (soft
 *      hyphens, ligatures, small capitals).
 *   3. Heteronyms by context (./heteronyms.ts).
 *
 * The "native" engine, `nativeLexicon` and ./inflections.ts are how the iPhone
 * voice was corrected before lib/text/speech. The app no longer calls them (they
 * aren't in its bundle); scripts/voice-exam still scores that path for comparison.
 */
import { chooseReading, HETERONYMS, WEB_RESPELLINGS, type Context } from "./heteronyms";
import type { SpeechWord } from "@/lib/tts/timing";

export type SpeechEngine = "native" | "web";

/** One of your pronunciations: a word and how to say it (a respelling, e.g. "kun-tree"). */
export interface Pronunciation {
  word: string;
  say: string;
}

export interface SpokenSentence {
  display: string;
  /** Text sent to the voice. */
  spoken: string;
  words: SpeechWord[];
  /**
   * Extra key for the iPhone app's stored audio of this sentence: set when a
   * built-in dictionary entry changes how it sounds without changing its text,
   * so audio made before the fix is made again.
   */
  cacheKey: string;
}

/** Bump when the built-in fixes change, so stored iPhone audio that they affect is made again. */
export const PRONUNCIATION_VERSION = "p1";

// ── Text clean-up for speech ───────────────────────────────────────────────

const SMALL_CAPS: Record<string, string> = {
  ᴀ: "a", ʙ: "b", ᴄ: "c", ᴅ: "d", ᴇ: "e", ꜰ: "f", ɢ: "g", ʜ: "h", ɪ: "i", ᴊ: "j", ᴋ: "k", ʟ: "l", ᴍ: "m", ɴ: "n", ᴏ: "o",
  ᴘ: "p", ꞯ: "q", ʀ: "r", ꜱ: "s", ᴛ: "t", ᴜ: "u", ᴠ: "v", ᴡ: "w", ʏ: "y", ᴢ: "z",
};
const SMALL_CAPS_RE = new RegExp(`[${Object.keys(SMALL_CAPS).join("")}]`, "g");

/** Characters a PDF leaves in words that voices stumble on. */
export function cleanForSpeech(word: string): string {
  let w = word.normalize("NFKC");
  w = w.replace(/[­​-‍⁠﻿]/g, ""); // soft hyphen, zero-width characters
  w = w.replace(/[‐‑]/g, "-"); // Unicode hyphens → ASCII (FluidAudio splits words on anything else)
  if (/[ᴀ-ᴢꜰꜱꞯɢɪɴʀʏʟʙʜ]/.test(w) && /^[\p{L}'’-]+$/u.test(w)) w = w.replace(SMALL_CAPS_RE, (c) => SMALL_CAPS[c] ?? c);
  return w;
}

// ── Roman numerals and abbreviations ───────────────────────────────────────

const ROMAN = /^(?=[MDCLXVI])M{0,3}(CM|CD|D?C{0,3})(XC|XL|L?X{0,3})(IX|IV|V?I{0,3})$/;
function romanValue(s: string): number {
  const v: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };
  let total = 0;
  for (let i = 0; i < s.length; i++) {
    const a = v[s[i]];
    const b = v[s[i + 1]] ?? 0;
    total += a < b ? -a : a;
  }
  return total;
}
const ONES = ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
function cardinal(n: number): string {
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? "-" + ONES[n % 10] : "");
  if (n < 1000) return ONES[Math.floor(n / 100)] + " hundred" + (n % 100 ? " " + cardinal(n % 100) : "");
  return cardinal(Math.floor(n / 1000)) + " thousand" + (n % 1000 ? " " + cardinal(n % 1000) : "");
}
const ORDINAL_WORDS: Record<string, string> = { one: "first", two: "second", three: "third", five: "fifth", eight: "eighth", nine: "ninth", twelve: "twelfth" };
function ordinal(n: number): string {
  const c = cardinal(n);
  return c.replace(/(\w+)$/, (last) => ORDINAL_WORDS[last] ?? (last.endsWith("y") ? last.slice(0, -1) + "ieth" : last + "th"));
}

/** Words after which a Roman numeral is a number ("Chapter IV" → "Chapter four"). */
const NUMBERED = new Set(["chapter", "part", "book", "volume", "vol", "act", "scene", "section", "appendix", "phase", "article", "title", "lesson", "unit", "canto", "stage", "level", "round", "psalm", "page", "figure", "table", "plate", "class", "type", "world", "war", "series"]);
/** Names that take regnal numbers ("Henry VIII" → "Henry the Eighth"). */
const REGNAL = new Set(["henry", "edward", "george", "louis", "charles", "james", "william", "richard", "elizabeth", "mary", "john", "pius", "leo", "gregory", "benedict", "innocent", "clement", "alexander", "peter", "catherine", "frederick", "philip", "ferdinand", "napoleon", "constantine", "ptolemy", "ramesses", "rameses", "louis-philippe", "victor", "francis", "paul", "urban", "boniface", "nicholas", "ivan", "olaf", "harald", "haakon", "christian", "gustav", "gustavus", "charles-louis", "otto", "ludwig", "wilhelm", "friedrich", "rudolf", "albert", "leopold", "david", "robert", "malcolm", "alfonso", "juan", "felipe", "carlos", "pedro", "manuel", "sancho", "stephen", "anne", "victoria", "matilda", "isabella", "joseph", "rama", "darius", "cyrus", "xerxes", "antiochus", "seleucus", "amenhotep", "thutmose", "sesostris", "mehmed", "suleiman", "murad", "selim", "bayezid", "ahmed", "mahmud", "abdul", "hamid"]);

const ABBREVIATIONS: Record<string, string> = {
  "e.g.": "for example",
  "e.g.,": "for example,",
  "eg.": "for example",
  "i.e.": "that is",
  "i.e.,": "that is,",
  "ie.": "that is",
  "etc.": "et cetera.",
  "etc.,": "et cetera,",
  "etc": "et cetera",
  "vs.": "versus",
  "vs": "versus",
  "cf.": "compare",
  "approx.": "approximately",
  "viz.": "namely",
  "ca.": "circa",
};

// ── Your pronunciations ────────────────────────────────────────────────────

/** The letters of a word, lower-cased, without punctuation around it. */
export function wordKey(word: string): string {
  return cleanForSpeech(word)
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "")
    .replace(/[’‘]/g, "'")
    .toLowerCase();
}

function userTable(list: readonly Pronunciation[]): Map<string, string> {
  const m = new Map<string, string>();
  for (const p of list) {
    const k = wordKey(p.word);
    const say = p.say.trim();
    if (k && say) m.set(k, say);
  }
  return m;
}

// ── Building the spoken sentence ───────────────────────────────────────────

/** Heteronym tokens for the iPhone voice: a made-up word per reading, defined in its custom dictionary. */
function tokenFor(word: string, reading: string): string {
  // Lower-case letters only, never a real word, stable across versions: "zqx" + word + reading code.
  const code = { VERB: "v", NOUN: "n", VBD: "d", ADJ: "a", METAL: "m" }[reading] ?? "x";
  return `zqx${word.replace(/[^a-z]/g, "")}${code}`;
}

interface Piece {
  start: number;
  end: number;
  raw: string;
  /** Leading punctuation, the word, trailing punctuation. */
  lead: string;
  core: string;
  tail: string;
}

function splitPieces(display: string): Piece[] {
  const out: Piece[] = [];
  for (const m of display.matchAll(/\S+/g)) {
    const raw = m[0];
    const start = m.index ?? 0;
    const lm = raw.match(/^[^\p{L}\p{N}]*/u)?.[0] ?? "";
    const rest = raw.slice(lm.length);
    const tm = rest.match(/[^\p{L}\p{N}]*$/u)?.[0] ?? "";
    out.push({ start, end: start + raw.length, raw, lead: lm, core: rest.slice(0, rest.length - tm.length), tail: tm });
  }
  return out;
}

const clauseBreak = (tail: string) => /[.!?;:—–…]/.test(tail);

/** Fold "’" to "'" for comparisons. */
const lc = (s: string) => s.replace(/[’‘]/g, "'").toLowerCase();

/**
 * The sentence as the given voice should read it, with each displayed word's
 * spoken form. Cheap; results are cached per sentence by the callers.
 */
export function speakable(display: string, engine: SpeechEngine, user: readonly Pronunciation[] = []): SpokenSentence {
  const pieces = splitPieces(display);
  const table = userTable(user);
  const spokenWords: string[] = [];
  let lexiconHit = false;

  for (let k = 0; k < pieces.length; k++) {
    const p = pieces[k];
    const core = cleanForSpeech(p.core);
    const key = lc(core);
    const prev = k > 0 && !clauseBreak(pieces[k - 1].tail) && !/^[("“‘]/.test(p.lead) ? pieces[k - 1] : null;
    const next = k + 1 < pieces.length && !clauseBreak(p.tail) ? pieces[k + 1] : null;
    /** The next word even across a full stop ("Fig." → "3"). */
    const after = k + 1 < pieces.length ? pieces[k + 1] : null;
    let out: string | null = null;

    // 1. Your pronunciations (also covers "word's").
    if (table.size && key) {
      const hit = table.get(key);
      const possessive = !hit && /'s$/.test(key) ? table.get(key.slice(0, -2)) : undefined;
      if (hit) out = p.lead + hit + p.tail;
      else if (possessive) out = p.lead + possessive + "'s" + p.tail;
    }

    // 2. Abbreviations, Roman numerals.
    if (out === null) {
      let abbr = ABBREVIATIONS[lc(p.raw.slice(p.lead.length))];
      let rest = "";
      if (!abbr && p.tail.startsWith(".")) {
        abbr = ABBREVIATIONS[lc(p.core) + "."];
        rest = p.tail.slice(1);
      }
      if (abbr) {
        out = p.lead + abbr + rest;
      } else if (/^(no|nos)\.$/i.test(p.core + p.tail.slice(0, 1)) && after && !after.lead && /^\d/.test(after.core)) {
        out = p.lead + (/^N/.test(p.core) ? "Number" : "number") + p.tail.replace(/^\./, "");
      } else if (/^pp?$/.test(p.core) && p.tail.startsWith(".") && after && !after.lead && /^\d/.test(after.core)) {
        // Lower-case only: "P. (2004)" is an initial.
        out = p.lead + (p.core === "pp" ? "pages" : "page") + p.tail.replace(/^\./, "");
      } else if (/^fig$/i.test(p.core) && p.tail.startsWith(".") && after && !after.lead && /^\d/.test(after.core)) {
        out = p.lead + (p.core[0] === "F" ? "Figure" : "figure") + p.tail.replace(/^\./, "");
      } else if (/^(st|mt)$/i.test(p.core) && p.tail === "." && after && /^\p{Lu}/u.test(after.core)) {
        out = p.lead + (/^s/i.test(p.core) ? "Saint" : "Mount");
      } else if (ROMAN.test(p.core) && (p.core !== "I" || (prev && NUMBERED.has(lc(prev.core))))) {
        const before = prev ? lc(prev.core) : "";
        const n = romanValue(p.core);
        if (prev && NUMBERED.has(before) && n > 0 && n < 4000) out = p.lead + cardinal(n) + p.tail;
        else if (prev && REGNAL.has(before) && /^\p{Lu}/u.test(prev.core) && n > 0 && n < 40) out = p.lead + "the " + ordinal(n) + p.tail;
        else if (pieces.length === 1 && p.core.length > 1 && n > 0) out = p.lead + cardinal(n) + p.tail; // a heading that is just "IV"
      } else if (p.raw === "&") {
        out = "and";
      }
    }

    // 3. Heteronyms.
    if (out === null && HETERONYMS[key]) {
      const ctx: Context = {
        word: key,
        prev: prev ? lc(cleanForSpeech(prev.core)) : "",
        prev2: prev && k > 1 && !clauseBreak(pieces[k - 2].tail) ? lc(pieces[k - 2].core) : "",
        next: next ? lc(cleanForSpeech(next.core)) : "",
        next2: next && k + 2 < pieces.length && !clauseBreak(next.tail) ? lc(pieces[k + 2].core) : "",
        raw: p.core,
        prevRaw: prev ? prev.core : "",
        prevIsFirst: k - 1 === 0,
      };
      const reading = chooseReading(ctx);
      const ipa = reading ? HETERONYMS[key][reading] : undefined;
      if (reading && ipa && ipa !== HETERONYMS[key].DEFAULT) {
        if (engine === "native") out = p.lead + tokenFor(key, reading) + p.tail;
        else {
          const say = WEB_RESPELLINGS[`${key}/${reading}`];
          if (say) out = p.lead + (/^\p{Lu}/u.test(p.core) ? say[0].toUpperCase() + say.slice(1) : say) + p.tail;
        }
      }
    }

    if (out === null) {
      out = p.lead + core + p.tail;
      if (engine === "native" && !lexiconHit && inflectionKeys?.has(key)) lexiconHit = true;
    }
    spokenWords.push(out);
  }

  // Keep the page's spacing between words.
  let spoken = "";
  let last = 0;
  pieces.forEach((p, k) => {
    spoken += display.slice(last, p.start).replace(/\s+/g, " ") + spokenWords[k];
    last = p.end;
  });
  const words: SpeechWord[] = pieces.map((p, k) => ({
    start: p.start,
    // Highlight the word, not the punctuation around it.
    end: p.core ? p.start + p.lead.length + p.core.length : p.end,
    spoken: spokenWords[k].replace(/^[^\p{L}\p{N}&%$£€]+|[^\p{L}\p{N}%]+$/gu, ""),
  }));
  for (const w of words) if (w.end - w.start <= 0) w.end = w.start + 1;
  return { display, spoken: spoken.trim(), words, cacheKey: lexiconHit ? PRONUNCIATION_VERSION : "" };
}

// ── The iPhone voice's custom dictionary ───────────────────────────────────

let inflectionKeys: Set<string> | null = null;
let inflections: Record<string, string> | null = null;

/**
 * Load the table of common inflected words FluidAudio would otherwise guess
 * (iPhone app only; scripts/build-pronunciations.mjs makes it from Misaki's
 * own suffix rules). Until it's loaded, sentences simply don't get a cacheKey.
 */
export async function loadInflections(): Promise<Record<string, string>> {
  if (inflections) return inflections;
  const mod = await import("./inflections");
  inflections = mod.default;
  inflectionKeys = new Set(Object.keys(inflections));
  return inflections;
}

/** Word (or heteronym token) → phonemes, for FluidAudio's `setEnglishCustomLexicon`. */
export async function nativeLexicon(): Promise<Record<string, string>> {
  const out: Record<string, string> = { ...(await loadInflections()) };
  for (const [word, readings] of Object.entries(HETERONYMS)) {
    for (const [reading, ipa] of Object.entries(readings)) {
      if (reading === "DEFAULT" || !ipa || ipa === readings.DEFAULT) continue;
      // FluidAudio applies misaki's flap step (ɾ → T) itself; entries are given in that form.
      out[tokenFor(word, reading)] = ipa.replace(/ɾ/g, "T");
    }
  }
  return out;
}
