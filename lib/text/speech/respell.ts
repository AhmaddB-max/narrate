/**
 * Your own pronunciations. Three ways to write one:
 *   "kun-tree", "zoo-RIK"   a respelling, syllable by syllable; capitals mark the stressed one
 *   "red"                   another word that sounds right
 *   "/kˈʌntɹi/"             exact phonemes, for experts
 */
import type { Pronouncer } from "./pronounce";
import { applyStress, hasVowel, PRIMARY, SECONDARY } from "./phones";

const VALID = /^[AIOQWYTSabdfhijklmnpstuvwzæðŋɐɑɒɔəɛɜɡɪɹɾʃʊʌʒʤʧˈˌːθᵊᵻʔ .,\-—]+$/;

/** Vowel spellings in respellings, longest first: [letters, American, British]. */
const V: readonly (readonly [string, string, string])[] = [
  ["eigh", "A", "A"], ["ough", "O", "Q"], ["augh", "ɔ", "ɔː"], ["eye", "I", "I"], ["igh", "I", "I"], ["air", "ɛɹ", "ɛː"], ["are", "ɛɹ", "ɛː"], ["ear", "ɪɹ", "ɪə"], ["eer", "ɪɹ", "ɪə"], ["ire", "Iəɹ", "Iə"], ["ure", "ʊɹ", "ʊə"], ["oor", "ɔɹ", "ɔː"], ["ore", "ɔɹ", "ɔː"], ["our", "Wəɹ", "Wə"], ["owr", "Wəɹ", "Wə"], ["ehr", "ɛɹ", "ɛː"], ["ahr", "ɑɹ", "ɑː"],
  ["ar", "ɑɹ", "ɑː"], ["er", "ɜɹ", "ɜː"], ["ir", "ɜɹ", "ɜː"], ["ur", "ɜɹ", "ɜː"], ["or", "ɔɹ", "ɔː"],
  ["ee", "i", "iː"], ["ea", "i", "iː"], ["ie", "I", "I"], ["ay", "A", "A"], ["ai", "A", "A"], ["ey", "A", "A"], ["ei", "I", "I"], ["oo", "u", "uː"], ["ue", "u", "uː"], ["ew", "u", "uː"], ["ou", "W", "W"], ["ow", "W", "W"], ["oh", "O", "Q"], ["oa", "O", "Q"], ["oe", "O", "Q"], ["oy", "Y", "Y"], ["oi", "Y", "Y"], ["aw", "ɔ", "ɔː"], ["au", "ɔ", "ɔː"], ["ah", "ɑ", "ɑː"], ["aa", "ɑ", "ɑː"], ["uh", "ʌ", "ʌ"], ["eh", "ɛ", "ɛ"], ["ih", "ɪ", "ɪ"],
  ["a", "æ", "a"], ["e", "ɛ", "ɛ"], ["i", "ɪ", "ɪ"], ["o", "ɑ", "ɒ"], ["u", "ʌ", "ʌ"], ["y", "I", "I"],
];
const OPEN: Record<string, readonly [string, string]> = { a: ["ɑ", "ɑː"], e: ["i", "iː"], i: ["i", "iː"], o: ["O", "Q"], u: ["u", "uː"] };
const C: readonly (readonly [string, string])[] = [["tch", "ʧ"], ["dge", "ʤ"], ["ch", "ʧ"], ["sh", "ʃ"], ["zh", "ʒ"], ["th", "θ"], ["dh", "ð"], ["ph", "f"], ["ng", "ŋ"], ["nk", "ŋk"], ["ck", "k"], ["kh", "k"], ["gh", "ɡ"], ["wh", "w"], ["qu", "kw"], ["ss", "s"], ["ll", "l"], ["tt", "t"], ["ff", "f"], ["zz", "z"], ["b", "b"], ["c", "k"], ["d", "d"], ["f", "f"], ["g", "ɡ"], ["h", "h"], ["j", "ʤ"], ["k", "k"], ["l", "l"], ["m", "m"], ["n", "n"], ["p", "p"], ["q", "k"], ["r", "ɹ"], ["s", "s"], ["t", "t"], ["v", "v"], ["w", "w"], ["x", "ks"], ["y", "j"], ["z", "z"]];

/** One respelled syllable → phonemes without stress. */
function syllable(s: string, gb: boolean): string {
  let r = "";
  let i = 0;
  let vowel = false;
  // Silent final e: "kate", "tyme".
  const magic = /^([^aeiouy]*)([aeiouy])([^aeiouywhr]|th|sh|ch)e$/.exec(s);
  if (magic) {
    const long: Record<string, [string, string]> = { a: ["A", "A"], e: ["i", "iː"], i: ["I", "I"], o: ["O", "Q"], u: ["u", "uː"], y: ["I", "I"] };
    return syllable(magic[1], gb) + long[magic[2]][gb ? 1 : 0] + syllable(magic[3], gb);
  }
  while (i < s.length) {
    const rest = s.slice(i);
    if (!(rest[0] === "y" && !vowel && /^y[aeiou]/.test(rest))) {
      const v = V.find(([l]) => rest.startsWith(l));
      if (v && !(rest[0] === "y" && vowel)) {
        const open = rest.length === 1 && OPEN[rest];
        r += open ? open[gb ? 1 : 0] : v[gb ? 2 : 1];
        vowel = true;
        i += v[0].length;
        continue;
      }
    }
    const c = C.find(([l]) => rest.startsWith(l));
    if (c) {
      r += c[1];
      i += c[0].length;
    } else i++;
  }
  return r;
}

/** Position of the stressed syllable in known phonemes, for respellings without capitals. */
function stressedSyllable(ph: string | null): { index: number; count: number } | null {
  if (!ph) return null;
  let count = 0;
  let index = 0;
  for (let i = 0; i < ph.length; i++) {
    if (ph[i] === PRIMARY) index = count;
    if ("AIOQWYaiuæɑɒɔəɐɛɜɪʊʌᵻᵊ".includes(ph[i])) count++;
  }
  return { index, count };
}

/** A pronunciation override → phonemes, or null when it can't be understood. */
export function respell(say: string, word: string, p: Pronouncer): string | null {
  const gb = p.gb;
  const s = say.trim();
  const exact = /^\/(.+)\/$|^\[(.+)\]$/.exec(s);
  if (exact) {
    const ph = (exact[1] ?? exact[2]).replace(/g/g, "ɡ").replace(/ɾ/g, "T").replace(/ʔ/g, "t").trim();
    return VALID.test(ph) ? ph : null;
  }
  if (/[ˈˌəɪʊɛɔæʃʒθðŋɹ]/.test(s)) return VALID.test(s.replace(/g/g, "ɡ")) ? s.replace(/g/g, "ɡ") : null;
  const out: string[] = [];
  for (const part of s.split(/\s+/)) {
    const syl = part.split(/[-·•‐]/).map((x) => x.replace(/[^\p{L}']/gu, "")).filter(Boolean);
    if (!syl.length) continue;
    if (syl.length === 1) {
      const plainWord = { text: syl[0].toLowerCase(), start: 0, end: 0, glued: false };
      if (p.known(syl[0]) || !/^(?:[^aeiouy]*[aeiouy]+[^aeiouy]*)$/i.test(syl[0])) out.push(applyStress(p.say(plainWord, "NN", { vowel: false, to: false }).ph, 2));
      else out.push(applyStress(syllable(syl[0].toLowerCase(), gb), 2));
      continue;
    }
    const caps = syl.findIndex((x) => x.length > 0 && x === x.toUpperCase() && x !== x.toLowerCase());
    const allCaps = syl.every((x) => x === x.toUpperCase());
    const known = stressedSyllable(p.known(word) ? p.say({ text: word, start: 0, end: 0, glued: false }, "NN", { vowel: false, to: false }).ph : null);
    const main = caps >= 0 && !allCaps ? caps : known && known.count === syl.length ? known.index : syl.length > 2 && !/^(uh|a|e|i)$/i.test(syl[syl.length - 2]) ? syl.length - 2 : 0;
    out.push(
      syl
        .map((x, k) => {
          const lw = x.toLowerCase();
          let ph = syllable(lw, gb);
          // British voices drop an r at the end of a syllable, but not before a vowel ("vick-er-idge").
          if (gb && /re?$/.test(lw) && /^[aeiou]/i.test(syl[k + 1] ?? "") && !ph.endsWith("ɹ")) ph += "ɹ";
          if (k !== main) {
            // Unstressed "uh"/"er" are weak vowels.
            ph = ph.replace(/ʌ$/, "ə").replace(/ɜɹ$/, "əɹ").replace(/ɜː(ɹ?)$/, "ə$1");
            return ph;
          }
          return hasVowel(ph) ? applyStress(ph, 2) : ph;
        })
        .join(""),
    );
  }
  const r = out.join(" ");
  return r && (r.includes(PRIMARY) || r.includes(SECONDARY) || hasVowel(r)) ? r : null;
}
