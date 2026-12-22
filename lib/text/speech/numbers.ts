/** Numbers in words, the way a narrator reads them. American style has no "and" ("two hundred five"); British has. */
import type { Accent } from "./types";

const ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const SCALES = ["", "thousand", "million", "billion", "trillion", "quadrillion", "quintillion", "sextillion"];

function below1000(n: number, and: boolean): string[] {
  const out: string[] = [];
  if (n >= 100) {
    out.push(ONES[Math.floor(n / 100)], "hundred");
    n %= 100;
    if (n && and) out.push("and");
    if (!n) return out;
  }
  if (n < 20) out.push(ONES[n]);
  else {
    out.push(TENS[Math.floor(n / 10)]);
    if (n % 10) out.push(ONES[n % 10]);
  }
  return out;
}

/** Digits one at a time: "007" → oh oh seven. */
export const digits = (s: string, zero = "zero"): string[] => [...s].filter((c) => c >= "0" && c <= "9").map((c) => (c === "0" ? zero : ONES[+c]));

/** "1,234" or "1234" → one thousand two hundred thirty-four. Very long runs are read digit by digit. */
export function cardinal(s: string, accent: Accent = "us"): string[] {
  const d = s.replace(/\D/g, "").replace(/^0+(?=\d)/, "");
  if (!d) return [];
  if (d.length > 24) return digits(d);
  if (d === "0") return ["zero"];
  const and = accent === "gb";
  const groups: number[] = [];
  for (let i = d.length; i > 0; i -= 3) groups.unshift(+d.slice(Math.max(0, i - 3), i));
  const out: string[] = [];
  groups.forEach((g, i) => {
    const scale = SCALES[groups.length - 1 - i];
    if (!g) return;
    if (and && out.length && !scale && g < 100) out.push("and");
    out.push(...below1000(g, and));
    if (scale) out.push(scale);
  });
  return out;
}

const ORD: Record<string, string> = { one: "first", two: "second", three: "third", five: "fifth", eight: "eighth", nine: "ninth", twelve: "twelfth" };
export function toOrdinal(words: string[]): string[] {
  const last = words[words.length - 1];
  if (!last) return words;
  return [...words.slice(0, -1), ORD[last] ?? (last.endsWith("y") ? last.slice(0, -1) + "ieth" : last + "th")];
}
export const ordinal = (s: string, accent: Accent = "us") => toOrdinal(cardinal(s, accent));

/** 1984 → nineteen eighty-four, 1905 → nineteen oh five, 1900 → nineteen hundred, 2005 → two thousand five. */
export function year(s: string, accent: Accent = "us"): string[] {
  const n = +s;
  if (s.length !== 4 || n < 1000) return cardinal(s, accent);
  const hi = Math.floor(n / 100);
  const lo = n % 100;
  if (n % 1000 < 10) return cardinal(s, accent === "gb" ? "gb" : "us"); // 1000–1009, 2000–2009
  if (!lo) return [...cardinal(String(hi)), "hundred"];
  return [...cardinal(String(hi)), ...(lo < 10 ? ["oh"] : []), ...cardinal(String(lo))];
}

const PLURAL: Record<string, string> = { six: "sixes" };
export function pluralWord(w: string): string {
  if (PLURAL[w]) return PLURAL[w];
  if (/[^aeiou]y$/.test(w)) return w.slice(0, -1) + "ies";
  if (/(s|x|z|ch|sh)$/.test(w)) return w + "es";
  return w + "s";
}
export const pluralLast = (words: string[]): string[] => (words.length ? [...words.slice(0, -1), pluralWord(words[words.length - 1])] : words);

/** 3.14 → three point one four; .45 → point four five; 1,234.5. */
export function decimal(s: string, accent: Accent = "us"): string[] {
  const [a, b = ""] = s.replace(/,/g, "").split(".");
  return [...(a ? cardinal(a, accent) : []), ...(b ? ["point", ...digits(b)] : [])];
}

export function number(s: string, accent: Accent = "us"): string[] {
  return s.includes(".") ? decimal(s, accent) : cardinal(s, accent);
}

/** "3/4" → three quarters. Null when it doesn't look like a spoken fraction. */
export function fraction(a: string, b: string, accent: Accent = "us"): string[] | null {
  const n = +a;
  const d = +b;
  if (!d || !n) return null;
  if (!((d <= 20 || d % 10 === 0) && d <= 100 && n < 100) && !(d === 32 || d === 64 || d === 1000)) return null;
  if (d === 1) return null;
  const name = d === 2 ? ["half"] : d === 4 ? ["quarter"] : ordinal(b, accent);
  const plural = d === 2 ? ["halves"] : pluralLast(name);
  return [...cardinal(a, accent), ...(n === 1 ? name : plural)];
}

// ── Roman numerals ─────────────────────────────────────────────────────────
const ROMAN = /^(?=[MDCLXVI])M{0,3}(CM|CD|D?C{0,3})(XC|XL|L?X{0,3})(IX|IV|V?I{0,3})$/;
/** Value of a well-formed Roman numeral, else 0. */
export function romanValue(s: string): number {
  if (!ROMAN.test(s)) return 0;
  const v: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };
  let total = 0;
  for (let i = 0; i < s.length; i++) total += v[s[i]] < (v[s[i + 1]] ?? 0) ? -v[s[i]] : v[s[i]];
  return total;
}
