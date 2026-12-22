/**
 * Foreign names and phrases, said the way an English narrator would: French
 * "Villefort" without its t, German "Müller" with an ü-like vowel, Spanish
 * "Muñoz", and Russian names with the stress where translators mark it
 * ("Natásha", "Rostóv").
 *
 * Accents and a few unmistakable spellings decide the language; everything
 * else is left to the letter-to-sound model, which has seen thousands of
 * European surnames.
 */
import { PRIMARY } from "./phones";

type Language = "fr" | "de" | "es" | "it" | "ru" | "pt";

const RU_END = /(sk(?:i|y|aya|oy|oi)|ov|ev|ova|eva|ovna|evna|vich|vitch|itch|ushka|enka|inka|shka|chka|sha|nya|lya|tya|dya|rya|zhin|nin|kin|ich|yov|ikha|ika|ukha|usha|asha|asya|ka|ya|kh)$/;

export function languageOf(word: string): Language | null {
  const w = word.toLowerCase().normalize("NFC");
  if (/[äöüß]/.test(w)) return "de";
  if (/[ñ¿]/.test(w)) return "es";
  if (/[ãõ]/.test(w)) return "pt";
  if (/[çœèêëîïôûàâùÿ]/.test(w)) return "fr";
  if (/[áíóúý]/.test(w)) return RU_END.test(plainLetters(w)) || /zh|kh|ts|[^aeiouy]y[aeiou]|[iy]$|[kvtgpfdbm]$/.test(plainLetters(w)) || /ý/.test(w) ? "ru" : "es";
  if (/é/.test(w)) return !/(?:é|ées?)$/.test(w) && RU_END.test(plainLetters(w)) ? "ru" : "fr";
  if (/(?:eaux?|ault|aulx|ieux|eux|oux|oix|euil|ouille|gnac|gnan|quet|gnon|chet|chon|champs|fort|court|ouard|illard|euse|ière|vaux|leux|mont|teau|ouin|illon|oise|ienne|ienne|eux|trait|bois)$/.test(w) && w.length > 4 && !/(?:comfort|effort|court|mont)$/.test(w)) return "fr";
  return null;
}
const plainLetters = (w: string) => w.normalize("NFD").replace(/[\u0300-\u036f]/g, "");

/** One rule: letters at the current position → sound. */
type Rule = readonly [RegExp, string];
const R = (s: string, sound: string): Rule => [new RegExp(s, "uy"), sound];

const FR: readonly Rule[] = [
  R("eaux?|aux?$|aulx$|ault$|aud$|aut$|auts$", "O"), R("au|ô|ot$|ots$|os$|op$|ôt", "O"), R("œu|oeu|eu(?=[rvfl])|œ", "ʊ"), R("eux?$|eue|eu", "u"),
  R("ouille", "uj"), R("euille?|ueil|œil", "ʊj"), R("aill?e?s?$|aill(?=[aeiouéè])|ail$", "Ij"), R("eille?s?$|eil$|eill", "Aj"), R("(?<=v|m|qu)ille", "il"), R("ille?s?$|ill(?=[aeouéè])", "ij"),
  R("oy(?=[aeiou])", "wɑj"), R("oin(?![aeiouyhn])", "wæn"), R("oient$|oi[stx]?$|oî|oi|oy", "wɑ"), R("où|oû|ou[xst]?$|ou", "u"),
  R("tion", "sjˈɔn"), R("ien(?:s|ne)?$", "jɛn"), R("(?:ain|aim|ein|în|in|im|yn|ym)(?![aeiouyhmné])", "æn"), R("(?:an|am|en|em|ân)(?![aeiouyhmnéèêœ])", "ɑn"), R("(?:on|om)(?![aeiouyhmnéè])", "ɔn"), R("(?:un|um)(?![aeiouyhmnéè])", "ʌn"),
  R("ai[st]?$|et$|ets$|ay$|ey$|ez$|er$|ée?s?$|ei$", "A"), R("aî|ai|ei|è|ê|ë", "ɛ"), R("é", "A"),
  R("es?$", ""), R("or", "ɔɹ"), R("eur(?=s?$)", "ɜɹ"), R("e(?=[^aeiouyéèêh][aeiouyéè])", "ə"), R("e(?=ss|ll|tt|nn|rr|[^aeiouy]{2}|[crlfn]$|r[tsd]?$)", "ɛ"), R("e(?=[aeou])", ""), R("e", "ə"),
  R("à|â|a", "ɑ"), R("i(?=[aeouéè])|ï(?=[aeou])", "j"), R("î|ï|i|y", "i"), R("o", "O"), R("û|ü|ù|u", "u"),
  R("sch|ch", "ʃ"), R("gn", "nj"), R("gu(?=[eiéèy])", "ɡ"), R("g(?=[eiyéèê])", "ʒ"), R("gg?", "ɡ"), R("qu?", "k"), R("ç|sc(?=[eiy])", "s"), R("cc?(?=[eiyéèê])", "s"), R("ck|cc|c[ts]$|c", "k"), R("j", "ʒ"), R("ph|ff?", "f"), R("th", "t"), R("h", ""),
  R("(?<=r)[dpstxz]+$|[dpstxz]+$", ""), R("ss", "s"), R("x", "ks"), R("ll?", "l"), R("rr?", "ɹ"), R("tt?", "t"), R("nn?", "n"), R("mm?", "m"), R("pp?", "p"), R("bb?", "b"), R("dd?", "d"), R("k", "k"), R("s", "s"), R("v|w", "v"), R("z", "z"),
];
const DE: readonly Rule[] = [
  R("äu|eu", "Y"), R("ei|ai|ey|ay", "I"), R("ie(?!r?$)|ieh?|ih", "i"), R("au", "W"), R("üh", "u"), R("ü(?=[^aeiou]{2})", "ʊ"), R("ü", "u"), R("öh?(?=r)", "ɜ"), R("öh?", "ɜɹ"), R("äh?(?=[^aeiou]{2})", "ɛ"), R("äh?", "A"),
  R("aa|ah|a", "ɑ"), R("ee|eh", "A"), R("(?<=[aeiouäöü][^aeiouäöü]+)er(?![aeiouäöügn])", "əɹ"), R("(?<=[aeiouäöü][^aeiouäöü]+)e(?!r?g|ck|ld|st|tt|nn|ss|i|u)", "ə"), R("e(?=[^aeiouäöü][aeiouäöü])", "A"), R("e", "ɛ"), R("i(?=[^aeiou][aeiou])", "i"), R("i|y", "ɪ"), R("oo|oh|o(?=[^aeiou][aeiou]|$)", "O"), R("o", "ɔ"), R("uh|u(?=[^aeiou][aeiou]|$)", "u"), R("u", "ʊ"),
  R("sch", "ʃ"), R("chs", "ks"), R("ch|ck", "k"), R("tsch", "ʧ"), R("tz|zz|z", "ts"), R("ß|ss", "s"), R("th|tt|dt|t", "t"), R("ph", "f"), R("pf", "pf"), R("qu", "kv"), R("w", "v"), R("v|ff?", "f"), R("j", "j"), R("ng", "ŋ"), R("nk", "ŋk"), R("d$", "t"), R("b$", "p"), R("g$", "ɡ"),
  R("bb?", "b"), R("dd?", "d"), R("gg?", "ɡ"), R("h", "h"), R("kk?", "k"), R("ll?", "l"), R("mm?", "m"), R("nn?", "n"), R("pp?", "p"), R("rr?", "ɹ"), R("s", "s"), R("x", "ks"), R("c", "k"),
];
const ES: readonly Rule[] = [
  R("qu", "k"), R("gü", "ɡw"), R("gu(?=[eiéí])", "ɡ"), R("g(?=[eiéí])|j", "h"), R("ch", "ʧ"), R("ll(?=[aeiouáéíóú])", "j"), R("ñ", "nj"), R("c(?=[eiéí])|z", "s"), R("h", ""), R("hu(?=[aeo])", "w"), R("rr?", "ɹ"), R("c", "k"), R("x", "ks"), R("v", "v"), R("y$", "i"), R("y", "j"),
  R("ay|ai|ái", "I"), R("ey|ei|éi", "A"), R("oy|oi", "Y"), R("au|áu", "W"), R("i(?=[aeouáéóú])", "j"), R("u(?=[aeioáéíó])", "w"), R("a|á", "ɑ"), R("[eé]$|[eé](?=[^aeiouáéíóú][aeiouáéíóú])", "A"), R("e|é", "ɛ"), R("i|í", "i"), R("o|ó", "O"), R("u|ú|ü", "u"),
  R("b", "b"), R("d", "d"), R("f", "f"), R("g", "ɡ"), R("k", "k"), R("l", "l"), R("m", "m"), R("n", "n"), R("p", "p"), R("s", "s"), R("t", "t"), R("w", "w"),
];
const PT: readonly Rule[] = [R("ão", "Wn"), R("õe", "Yn"), R("ã", "ɑn"), R("nh", "nj"), R("lh", "lj"), R("ç", "s"), R("j|g(?=[ei])", "ʒ"), R("ch|x", "ʃ"), ...ES];
const RU: readonly Rule[] = [
  R("shch", "ʃʧ"), R("sch|sh", "ʃ"), R("tch|ch", "ʧ"), R("zh", "ʒ"), R("kh", "k"), R("ts|tz", "ts"), R("ck|c", "k"),
  R("[oó]v$", "ɔf"), R("[eé]v$", "ɛf"), R("ov(?=n|$)", "əv"), R("(?<=v)i(?=t?ch$)", "ɪ"), R("[ae][iy](?![aeiou])|áy|ái", "I"), R("éy|éi", "A"), R("[oó][iy](?![aeiou])", "Y"), R("iy$|ii$|yi$|y$|i$", "i"), R("y[eé]", "jɛ"), R("y[oó]", "jO"), R("yu", "ju"), R("y[aá]", "jɑ"), R("i(?=[aeou])", "j"),
  R("a|á", "ɑ"), R("e|é", "ɛ"), R("i|í|ý|y(?![aeiou])", "i"), R("o|ó", "O"), R("u|ú", "u"), R("y", "j"),
  R("v$", "f"), R("ff?|ph", "f"), R("th|tt?", "t"), R("bb?", "b"), R("dd?", "d"), R("gg?", "ɡ"), R("h", "h"), R("j", "ʒ"), R("kk?", "k"), R("ll?", "l"), R("mm?", "m"), R("nn?", "n"), R("pp?", "p"), R("rr?", "ɹ"), R("ss?", "s"), R("v|w", "v"), R("x", "ks"), R("zz?", "z"), R("q", "k"),
];
const TABLES: Record<Language, readonly Rule[]> = { fr: FR, de: DE, es: ES, it: ES, ru: RU, pt: PT };
const VOWEL = /[AIOQWYaiuæɑɒɔəɛɜɪʊʌ]/;

function convert(word: string, lang: Language): string | null {
  const w = word.toLowerCase().normalize("NFC").replace(/[^\p{L}]/gu, "");
  const parts: { ph: string; from: number; letters: string }[] = [];
  let i = 0;
  while (i < w.length) {
    const rest = w.slice(i, i + 4);
    const before = w[i - 1] ?? "";
    let sound: string | null = null;
    let len = 1;
    if (lang === "fr" && /^s[aeiouyéèê]/.test(rest) && /[aeiouyéèê]/.test(before)) sound = "z";
    else if (lang === "de" && i === 0 && /^s[tp]/.test(rest)) sound = "ʃ";
    else if (lang === "de" && /^s[aeiouäöü]/.test(rest) && !/[^aeiouäöülrnm]/.test(before)) sound = "z";
    else {
      for (const [re, ph] of TABLES[lang]) {
        re.lastIndex = i;
        const m = re.exec(w);
        if (!m) continue;
        sound = ph;
        len = m[0].length || 1;
        break;
      }
    }
    if (sound === null) return null; // a letter the language doesn't have
    parts.push({ ph: sound, from: i, letters: w.slice(i, i + len) });
    i += len;
  }
  const vowels = parts.map((p, k) => (VOWEL.test(p.ph) ? k : -1)).filter((k) => k >= 0);
  if (!vowels.length) return null;
  const marked = parts.findIndex((p) => /[áéíóúý]/.test(p.letters) && VOWEL.test(p.ph));
  let at: number;
  if ((lang === "es" || lang === "ru" || lang === "pt") && marked >= 0) at = marked;
  else if (lang === "fr") at = [...vowels].reverse().find((k) => parts[k].ph !== "ə") ?? vowels[vowels.length - 1];
  else if (lang === "de") at = vowels.length > 1 && /^(?:be|ge|ver|er|ent|zer)[^aeiouäöür]/.test(w) && w.length > 6 ? vowels[1] : vowels[0];
  else at = /[aeiouns]$/.test(w) && vowels.length > 1 ? vowels[vowels.length - 2] : vowels[vowels.length - 1];
  return parts
    .map((p, k) => {
      if (k === at) return p.ph.includes(PRIMARY) ? p.ph : p.ph.replace(VOWEL, (v) => PRIMARY + v);
      // Unstressed open a's weaken at the end of a word: "Natásha".
      if ((lang === "ru" || lang === "es") && k === parts.length - 1 && /ɑ$/.test(p.ph)) return p.ph.replace(/ɑ$/, "ə");
      if (lang === "ru" && k < at && p.ph === "O") return k === at - 2 ? "ə" : "O";
      return p.ph;
    })
    .join("")
    .replace(/(.)\1/g, (m, c: string) => (VOWEL.test(c) ? m : c));
}

/** American phonemes → the British vowels and dropped r's. */
export function toBritish(ph: string): string {
  const V = "AIOQWYiuæɑəɛɪʊʌɔᵊˈˌ";
  return ph
    .replace(/[ɾT]/g, "t").replace(/ʔ/g, "t").replace(/ᵻ/g, "ɪ")
    .replace(/ɜɹ/g, "ɜː").replace(new RegExp(`(ɑ|ɔ)ɹ(?![${V}])`, "g"), "$1ː")
    .replace(new RegExp(`əɹ(?![${V}])`, "g"), "ə").replace(new RegExp(`ɛɹ(?![${V}])`, "g"), "ɛː").replace(new RegExp(`(ɪ|ʊ)ɹ(?![${V}])`, "g"), "$1ə")
    .replace(/([ˈˌ])(i|u)/g, "$1$2ː").replace(/([ˈˌ])ɔ(?!ː)/g, "$1ɔː").replace(/ɑ(?!ː)/g, "ɑː").replace(/æ/g, "a").replace(/O/g, "Q");
}

/** Sounds of a word that is plainly foreign, or null. */
export function foreign(word: string, gb: boolean): string | null {
  const lang = languageOf(word);
  if (!lang) return null;
  const ph = convert(word, lang);
  return ph && (gb ? toBritish(ph) : ph);
}
