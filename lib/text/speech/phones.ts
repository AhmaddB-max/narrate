/** Kokoro/misaki phoneme symbols and stress handling (after hexgrad/misaki, Apache-2.0). */

export const VOWELS = "AIOQWYaiuæɑɒɔəɐɛɜɪʊʌᵻᵊ";
const FULL_VOWELS = "AIOQWYaiuæɑɒɔəɐɛɜɪʊʌᵻ";
export const CONSONANTS = "bdfhjklmnpstvwzðŋɡɹɾʃʒʤʧθʔT";
export const PRIMARY = "ˈ";
export const SECONDARY = "ˌ";

/**
 * One ASCII letter per phoneme for the data files: a string of plain ASCII
 * takes half the memory and compresses better.
 */
const PHONES = "AIOQWYabdfhijklmnpstuvwzæðŋɑɒɔəɛɜɡɪɹɾʃʊʌʒʤʧˈˌːθᵊᵻʔɐ";
const CODES = "AIOQWYabdfhijklmnpstuvwzcDNxqoeE3gHrTSUVZJC'\"~0@!?6";
const TO = new Map([...CODES].map((c, i) => [c, [...PHONES][i]]));
const FROM = new Map([...PHONES].map((c, i) => [c, CODES[i]]));
export const decodePhones = (s: string): string => {
  let r = "";
  for (let i = 0; i < s.length; i++) r += TO.get(s[i]) ?? s[i];
  return r;
};
export const encodePhones = (s: string): string => [...s].map((c) => FROM.get(c) ?? c).join("");

export const hasVowel = (ps: string): boolean => [...ps].some((c) => FULL_VOWELS.includes(c));
const hasStress = (ps: string) => ps.includes(PRIMARY) || ps.includes(SECONDARY);

/** Put a stress mark in front of the first vowel. */
function stressFirst(ps: string, mark: string): string {
  for (let i = 0; i < ps.length; i++) if (FULL_VOWELS.includes(ps[i])) return ps.slice(0, i) + mark + ps.slice(i);
  return ps;
}

/** Misaki's stress scale: −2 remove all, −1 weaken, 0/±0.5/1 gentle, 2 strongest. */
export function applyStress(ps: string, stress: number | undefined): string {
  if (stress === undefined) return ps;
  if (stress < -1) return ps.replace(/[ˈˌ]/g, "");
  if (stress === -1 || (stress <= 0 && ps.includes(PRIMARY))) return ps.replace(/ˌ/g, "").replace(/ˈ/g, SECONDARY);
  if (stress >= 0 && stress <= 1 && !hasStress(ps)) return stressFirst(ps, SECONDARY);
  if (stress >= 1 && !ps.includes(PRIMARY) && ps.includes(SECONDARY)) return ps.replace(/ˌ/g, PRIMARY);
  if (stress > 1 && !hasStress(ps)) return stressFirst(ps, PRIMARY);
  return ps;
}

export const stressWeight = (ps: string): number => [...ps].reduce((n, c) => n + ("AIOQWYʤʧ".includes(c) ? 2 : 1), 0);

// ── Endings ────────────────────────────────────────────────────────────────

const US_TAP = "AIOWYiuæɑəɛɪɹʊʌ";

export function addS(stem: string, gb: boolean): string {
  const z = stem[stem.length - 1];
  if ("ptkfθʔ".includes(z)) return stem + "s";
  if ("szʃʒʧʤ".includes(z)) return stem + (gb ? "ɪ" : "ᵻ") + "z";
  return stem + "z";
}

export function addEd(stem: string, gb: boolean): string {
  const z = stem[stem.length - 1];
  if ("pkfθʃsʧ".includes(z)) return stem + "t";
  if (z === "d") return stem + (gb ? "ɪ" : "ᵻ") + "d";
  if (z !== "t") return stem + "d";
  if (gb || stem.length < 2) return stem + "ɪd";
  return US_TAP.includes(stem[stem.length - 2]) ? stem.slice(0, -1) + "ɾᵻd" : stem + "ᵻd";
}

/** `spelling` is the stem's: British "storing" gets its r back, "drawing" doesn't. */
export function addIng(stem: string, gb: boolean, spelling: string): string {
  if (gb) return stem + (/[əː]$/.test(stem) && /re?$/.test(spelling) ? "ɹ" : "") + "ɪŋ";
  if (stem.length > 1 && stem.endsWith("t") && US_TAP.includes(stem[stem.length - 2])) return stem.slice(0, -1) + "ɾɪŋ";
  return stem + "ɪŋ";
}
