/**
 * Today's iPhone/Mac path, re-created off-device: Narrate's text preparation and
 * custom dictionary → FluidAudio 0.18.5's English front end.
 *
 * Followed line by line from FluidAudio at tag v0.18.5:
 *   KokoroAneManager.resolveFrontend / phonemize / misakiOutputForm
 *   Shared/EnglishTextNormalizer.normalizeForFrontend (Roman list markers, NeMo, number fallback)
 *   G2P/English/KokoroAneEnglishPhonemizer (word splitting and look-up order)
 *   Shared/EnglishInitialisms
 * The NeMo step is the real engine FluidAudio links (text-processing-rs v0.3.4,
 * `fst-engine`), built for this machine: NEMO_TN=<program: line in, line out>.
 *
 * Two things can't be had here and are handled openly:
 *   - `us_lexicon_cache.json` (Hugging Face) is rebuilt from the files it is made
 *     from, Misaki's us_gold + us_silver (MISAKI_DATA=<dir>), DEFAULT readings.
 *   - The BART guesser can't run: words that would reach it come out as ⟦word⟧
 *     and are scored "guessed", neither right nor wrong.
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { nativeLexicon, speakable } from "../../../lib/text/pronounce";

const DATA = process.env.MISAKI_DATA ?? "/tmp/research/misaki/misaki/data";
const NEMO = process.env.NEMO_TN ?? "/home/claude/lab/exam/tools/nemo-tn/target/release/nemo-tn";

// ── Dictionary ─────────────────────────────────────────────────────────────
type Entry = string | Record<string, string | null>;
const read = (f: string) => JSON.parse(readFileSync(path.join(DATA, f), "utf8")) as Record<string, Entry>;
const plain = (v: Entry) => (typeof v === "string" ? v : (v.DEFAULT ?? ""));
const cased = new Map<string, string>();
const lower = new Map<string, string>();
for (const file of ["us_gold.json", "us_silver.json"]) {
  const d = read(file);
  for (const [k, v] of Object.entries(d)) if (!cased.has(k) && plain(v)) cased.set(k, plain(v));
  // Exact lower-case spellings first, then capitalised ones ("Zurich" also answers "zurich").
  for (const pass of [true, false])
    for (const [k, v] of Object.entries(d)) if ((k === k.toLowerCase()) === pass && !lower.has(k.toLowerCase()) && plain(v)) lower.set(k.toLowerCase(), plain(v));
}

// ── NeMo text normalization (the real engine) ──────────────────────────────
let nemo: ((t: string) => Promise<string>) | null = null;
function startNemo() {
  const child = spawn(NEMO, { stdio: ["pipe", "pipe", "ignore"] });
  const waiting: ((s: string) => void)[] = [];
  readline.createInterface({ input: child.stdout }).on("line", (l) => waiting.shift()?.(l));
  child.on("error", (e) => { throw new Error(`NEMO_TN can't run (${e.message}); see scripts/voice-exam/README.md`); });
  child.unref();
  return (t: string) => new Promise<string>((res) => { waiting.push(res); child.stdin.write(t.replace(/\n/g, " ") + "\n"); });
}

// ── EnglishTextNormalizer ──────────────────────────────────────────────────
const ONES = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const TENS = ["", "", ..."twenty thirty forty fifty sixty seventy eighty ninety".split(" ")];
function cardinal(n: number): string {
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? " " + ONES[n % 10] : "");
  if (n < 1000) return ONES[Math.floor(n / 100)] + " hundred" + (n % 100 ? " " + cardinal(n % 100) : "");
  for (const [v, w] of [[1e12, "trillion"], [1e9, "billion"], [1e6, "million"], [1e3, "thousand"]] as const)
    if (n >= v) return cardinal(Math.floor(n / v)) + " " + w + (n % v ? " " + cardinal(n % v) : "");
  return String(n);
}
const ORD: Record<string, string> = { one: "first", two: "second", three: "third", five: "fifth", eight: "eighth", nine: "ninth", twelve: "twelfth" };
const ordinal = (n: number) => cardinal(n).replace(/\w+$/, (l) => ORD[l] ?? (l.endsWith("y") ? l.slice(0, -1) + "ieth" : l + "th"));
const digits = (s: string) => [...s].map((c) => ONES[Number(c)]).join(" ");
function year(y: number): string {
  if (y < 1000 || y > 9999) return cardinal(y);
  const c = Math.floor(y / 100), r = y % 100;
  if (y === 2000) return "two thousand";
  if (r === 0) return cardinal(c) + " hundred";
  if (y >= 2000 && y <= 2009) return "two thousand " + cardinal(r);
  return cardinal(c) + (r < 10 ? " oh " : " ") + cardinal(r);
}
const LEAD = "(?<![A-Za-z0-9.,:])";
const TRAIL = "(?![A-Za-z0-9])(?![.,:][0-9])";
const suffixFor = (n: number) => (n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th"));
function spellNumericForms(text: string): string {
  const big = (d: string) => (d.length > 15 ? null : cardinal(Number(d)));
  return text
    .replace(new RegExp(LEAD + "(1[0-2]|[1-9]):([0-5][0-9])\\s*([AaPp])(?:\\.[Mm]\\.?|[Mm])(?![A-Za-z])", "g"), (_m, h, m, ap) => {
      const mm = Number(m);
      const t = mm === 0 ? `${cardinal(Number(h))} o'clock` : `${cardinal(Number(h))}${mm < 10 ? " oh" : ""} ${cardinal(mm)}`;
      return `${t} ${ap.toLowerCase()} m`;
    })
    .replace(new RegExp(LEAD + "'?([0-9]{4}|[0-9]{2})s(?![A-Za-z0-9])", "g"), (m0, d) => {
      if (!d.endsWith("0") || Number(d) === 0) return m0;
      const b = d.length === 4 ? year(Number(d)) : cardinal(Number(d));
      return b.endsWith("y") ? b.slice(0, -1) + "ies" : b + "s";
    })
    .replace(new RegExp(LEAD + "([0-9]+)\\.([0-9]+)" + TRAIL, "g"), (m0, a, b) => (big(a) ? `${big(a)} point ${digits(b)}` : m0))
    .replace(new RegExp(LEAD + "([0-9]+)(st|nd|rd|th)(?![A-Za-z])", "g"), (m0, a, s) => (suffixFor(Number(a)) === s ? ordinal(Number(a)) : m0))
    .replace(new RegExp(LEAD + "(0[0-9]+)" + TRAIL, "g"), (_m, a) => digits(a))
    .replace(new RegExp(LEAD + "([0-9]{4})" + TRAIL, "g"), (m0, a) => (Number(a) >= 1000 && Number(a) <= 2099 ? year(Number(a)) : m0))
    .replace(new RegExp(LEAD + "([0-9]+)" + TRAIL, "g"), (m0, a) => big(a) ?? m0);
}
const ROMAN_FORM = /^(X{0,3})(IX|IV|V?I{0,3})$/;
const UNITS = ["", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX"];
function romanValue(s: string): number | null {
  const m = s.toUpperCase().match(ROMAN_FORM);
  const v = m ? 10 * m[1].length + UNITS.indexOf(m[2]) : 0;
  return v > 0 ? v : null;
}
const RN = "([ivx]{1,7}|[IVX]{1,7})";
const PAREN = new RegExp(`(?<!\\p{L})\\(${RN}\\)(?![\\p{L}0-9])`, "gu");
const BARE = new RegExp(`(^[ \\t]*|[;:,.]\\s)${RN}(\\)(?![\\p{L}0-9])|\\.(?=\\s))`, "gmu");
function spellRomanEnumerators(text: string): string {
  const found = [...[...text.matchAll(PAREN)].map((m) => m[1]), ...[...text.matchAll(BARE)].map((m) => m[2])].filter((r) => romanValue(r) !== null);
  if (!found.length) return text;
  const self = (n: string) => n === n.toLowerCase() && (n === "i" || (n.length >= 2 && /[^x]/.test(n)));
  const spell = (n: string) => {
    const v = found.length >= 2 || self(n) ? romanValue(n) : null;
    return v === null ? null : cardinal(v);
  };
  return text
    .replace(PAREN, (m0, n) => (spell(n) ? `(${spell(n)})` : m0))
    .replace(BARE, (m0, a, n, z) => (spell(n) ? a + spell(n) + z : m0));
}
export async function normalizeForFrontend(text: string): Promise<string> {
  nemo ??= startNemo();
  const prepared = spellRomanEnumerators(text);
  const fst = await nemo(prepared);
  return fst === prepared ? spellNumericForms(prepared) : fst;
}

// ── KokoroAneEnglishPhonemizer ─────────────────────────────────────────────
const LEADING = new Set(["'cause", "'em", "'til", "'tis", "'twas", "'twere"]);
const isL = (c: string | undefined) => !!c && /\p{L}/u.test(c);
const isN = (c: string | undefined) => !!c && /\p{N}/u.test(c);
export function splitWords(text: string): string[] {
  const out: string[] = [];
  let cur = "";
  const flush = () => { if (cur) out.push(cur); cur = ""; };
  // Swift iterates grapheme clusters.
  const ch = Array.from(new Intl.Segmenter("en", { granularity: "grapheme" }).segment(text), (s) => s.segment);
  ch.forEach((c, i) => {
    if (/^\s/.test(c)) flush();
    else if (c === "'") {
      let end = i + 1;
      while (isL(ch[end])) end++;
      if (cur && (isL(ch[i + 1]) || isN(ch[i + 1]))) cur += c;
      else if (!cur && isL(ch[i + 1]) && LEADING.has("'" + ch.slice(i + 1, end).join("").toLowerCase())) cur += c;
      else { flush(); out.push(c); }
    } else if (isL(c) || isN(c) || c === "-") cur += c;
    else { flush(); out.push(c); }
  });
  flush();
  return out;
}
const key = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{M}\p{Nd}']/gu, "");
/** Punctuation tokens of Kokoro's vocab.json (non-letters, non-digits). */
const PUNCT = new Set([...';:,.!?—…"()“”']);
const clitic = (ps: string) => ("ptkfθ".includes(ps.at(-1)!) ? "s" : "szʃʒʧʤ".includes(ps.at(-1)!) ? "ᵻz" : "z");

class Frontend {
  constructor(private custom: Record<string, string>) {}
  private entry(w: string): string | undefined {
    return Object.hasOwn(this.custom, w) ? this.custom[w] : undefined;
  }
  private misaki(w: string): string | null {
    return cased.get(w) ?? cased.get(key(w)) ?? lower.get(w.toLowerCase()) ?? lower.get(key(w)) ?? null;
  }
  private spell(w: string): string | null {
    const l = [...w].map((c) => cased.get(c));
    return l.every(Boolean) ? l.join(" ") : null;
  }
  resolve(word: string, allowFallback = true): string | null {
    const low = word.toLowerCase();
    const own = this.entry(word) ?? this.entry(key(word));
    if (own !== undefined) return own;
    if (word === "AI" || word === "US") return this.spell(word);
    const hit = this.misaki(word);
    if (hit) return hit;
    if (/^[A-Z]{2,5}$/.test(word)) { const s = this.spell(word); if (s) return s; }
    if (word.includes("-") && low.endsWith("'s")) {
      const stem = word.slice(0, -2);
      const ps = stem && !stem.endsWith("'") ? (this.entry(stem) ?? this.entry(key(stem)) ?? this.misaki(stem)) : null;
      if (ps) return ps + clitic(ps);
    }
    if (word.includes("-")) {
      const parts = word.split("-").filter(Boolean);
      if (parts.length >= 2) {
        const r = parts.map((p) => this.resolve(p, allowFallback));
        if (r.every(Boolean)) return r.join(" ");
      }
    }
    if (low.length >= 3 && low.endsWith("'s")) {
      const stem = word.slice(0, -2);
      const ps = stem && !stem.endsWith("'") ? this.resolve(stem, false) : null;
      if (ps) return ps + clitic(ps);
    }
    const k = key(word);
    return allowFallback && k ? `⟦${k}⟧` : null;
  }
  phonemize(text: string): string {
    const parts: string[] = [];
    for (const t of splitWords(text.trim().replace(/[\u2019\u2018\u02BC]/g, "'"))) {
      if (!isL(t[0]) && !isN(t[0]) && [...t].length === 1) {
        if (!PUNCT.has(t)) continue;
        if (parts.length) parts[parts.length - 1] += t;
        else parts.push(t);
        continue;
      }
      const ps = this.resolve(t);
      if (ps) parts.push(ps);
    }
    return parts.join(" ").replace(/ɾ/g, "T");
  }
}

/** TextTools.pieces: long sentences go to the voice in parts. */
function pieces(text: string, max = 220): string[] {
  const c = [...text];
  if (c.length <= max) return [text];
  const out: string[] = [];
  let start = 0, clause = -1, space = -1;
  for (let i = 0; i < c.length; i++) {
    if (",;:—–".includes(c[i]) && (c[i + 1] === undefined || c[i + 1] === " ")) clause = i + 1;
    if (c[i] === " ") space = i;
    if (i - start + 1 >= max) {
      const min = start + Math.floor(max / 3);
      let cut = clause > min ? clause : space > min ? space : i + 1;
      if (cut <= start) cut = i + 1;
      out.push(c.slice(start, cut).join("").trim());
      start = cut; clause = -1; space = -1;
    }
  }
  if (start < c.length) out.push(c.slice(start).join("").trim());
  return out.filter(Boolean);
}

let front: Promise<Frontend> | null = null;
export const name = "iPhone/Mac (Narrate + FluidAudio 0.18.5, re-created)";
export async function phonemize(text: string) {
  front ??= nativeLexicon().then((l) => new Frontend(l));
  const f = await front;
  const out: string[] = [];
  for (const p of pieces(speakable(text, "native").spoken)) out.push(f.phonemize(await normalizeForFrontend(p)));
  return { phonemes: out.join(" ") };
}
