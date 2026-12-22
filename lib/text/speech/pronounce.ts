/**
 * One word → phonemes: your own pronunciations, the dictionary, English
 * endings, letters and abbreviations, and as a last resort the letter-to-sound
 * model. The reductions of little words ("the", "to", "a") and the stress
 * scale follow misaki (hexgrad/misaki, Apache-2.0), because Kokoro learned to
 * speak from text transcribed that way.
 */
import { foreign, toBritish } from "./foreign";
import { addEnding, parentTag, pick, stems, type Lexicon } from "./lexicon";
import type { LetterToSound } from "./lts";
import { foreignWord, nameSound } from "./names";
import { addS, applyStress, CONSONANTS, hasVowel, PRIMARY, SECONDARY, VOWELS } from "./phones";
import type { PhonemeSource, Word } from "./types";

export interface Sound {
  ph: string;
  source: PhonemeSource;
}

/** What follows a word, seen from the right: does the next sound start with a vowel, a consonant, or is there a pause? */
export interface Following {
  vowel: boolean | null;
  to: boolean;
}

const sound = (ph: string, source: PhonemeSource = "lexicon"): Sound => ({ ph, source });

/** A table for looking up arbitrary words: without this, "constructor" finds JavaScript's own. */
const words = (o: Record<string, string>): Record<string, string> => Object.assign(Object.create(null) as Record<string, string>, o);

/** Capitals that spell a word too, but are read as letters when used as a name. */
const LETTER_NAMES = new Set("US UK EU UN IT PC PR HR ID TV AD BC BCE CE ER OR ICU IRA IRS MIT MA BA PA LA DC NY CD DVD AM PM OK VIP CEO CIA FBI BBC CNN DNA RNA HIV MP MPs PS PhD GDP GP HQ IQ EQ ATM GPS USA USSR UAE KGB SS SA IBM NYU UCLA NBC CBS ABC ITV NHS RAF SOS TNT RSVP DIY FAQ PDF CV POW MIA AWOL LSD PTSD ADHD OCD UFO URL HTML USB CPU GPU API AI ML VR AR HSG ETH EPFL SBB UBS LLC PLC HMS USS".split(" "));
/** Never anything but letters, whatever the dictionary says ("for your information"). */
const ALWAYS_LETTERS = new Set("FYI MBA RSVP HBO ESPN NBA NFL NPR HIV DNA JFK GMBH AG".split(" "));
/** Acronyms said as words. */
const WORD_ACRONYMS = words({ NATO: "nˈATO", UNESCO: "junˈɛskO", UNICEF: "jˈunəsˌɛf", OPEC: "ˈOpˌɛk", AIDS: "ˈAdz", NAFTA: "nˈæftə", ASEAN: "ˈɑziˌɑn", SCUBA: "skˈubə", FIFA: "fˈifə", UEFA: "juˈAfə", COVID: "kˈOvɪd", GULAG: "ɡˈulˌɑɡ", FEMA: "fˈimə", OSHA: "ˈOʃə", NASDAQ: "nˈæzdˌæk", DARPA: "dˈɑɹpə", NIMBY: "nˈɪmbi", YOLO: "jˈOlˌO", LASER: "lˈAzəɹ", RADAR: "ɹˈAdˌɑɹ", SWAT: "swˈɑt", PIN: "pˈɪn", RAM: "ɹˈæm", ROM: "ɹˈɑm", GIF: "ɡˈɪf", JPEG: "ʤˈApˌɛɡ" });

/** Interjections and dialect spellings dictionaries miss. */
const EXTRA = words({
  shh: "ʃ", sh: "ʃ", ssh: "ʃ", psst: "pst", pst: "pst", hm: "hm", hmm: "hm", hmmm: "hmm", mm: "m", mmm: "mm", brr: "bɹ", grr: "ɡɹ", zzz: "z", tsk: "tsk", tut: "tˈʌt", ugh: "ˈʌɡ", argh: "ˈɑɹɡ", aargh: "ˈɑɹɡ", ah: "ˈɑ", aah: "ˈɑ", ahh: "ˈɑ", ohh: "ˈO", ooh: "ˈu", oo: "ˈu", uh: "ˈʌ", um: "ˈʌm", umm: "ˈʌm", er: "ˈɜɹ", erm: "ˈɜɹm", eh: "ˈA", huh: "hˈʌ", ha: "hˈɑ", haha: "hˌɑhˈɑ", pah: "pˈɑ", bah: "bˈɑ", pooh: "pˈu", phew: "fjˈu", whew: "hwjˈu", yum: "jˈʌm", nah: "nˈæ", naw: "nˈɔ", yeah: "jˈæə", yep: "jˈɛp", nope: "nˈOp", yup: "jˈʌp",
  hisself: "hɪsˈɛlf", theirselves: "ðɛɹsˈɛlvz", wot: "wˈʌt", wuz: "wʌz", gonna: "ɡˈʌnə", gotta: "ɡˈɑɾə", wanna: "wˈɑnə", dunno: "dənˈO", lemme: "lˈɛmi", gimme: "ɡˈɪmi", kinda: "kˈIndə", sorta: "sˈɔɹɾə", outta: "ˈWɾə", oughta: "ˈɔɾə", gotcha: "ɡˈɑʧə", whatcha: "wˈʌʧə", betcha: "bˈɛʧə", cuz: "kəz", coz: "kəz", cos: "kəz", shouldst: "ʃʊdst", couldst: "kʊdst", twopence: "tˈʌpᵊns", twopenny: "tˈʌpᵊni", halfpenny: "hˈApᵊni", "ha'penny": "hˈApᵊni", messers: "mˈɛsəɹz", miz: "mˌɪz", missus: "mˈɪsɪz", ibid: "ˈɪbɪd",
  "o'er": "ˈɔɹ", "e'er": "ˈɛɹ", "ne'er": "nˈɛɹ", "e'en": "ˈin", "th'": "ð", "o'": "ə", "an'": "ən", "ol'": "ˈOl", "wi'": "wɪ", "t'": "t", "d'": "d", "yo'": "jˌɔɹ", "ha'": "hæ", "lil'": "lˈɪl", "li'l": "lˈɪl", "po'": "pˈɔ", "fo'": "fˈɔ", "mo'": "mˈɔ", "'n'": "ən", "'n": "ən", "'e": "i", "'im": "ɪm", "'er": "əɹ", "'is": "ɪz", "'ow": "ˈW", "'cos": "kəz", "'coz": "kəz", "'cause": "kəz", "'til": "tɪl", "'till": "tɪl", "'round": "ɹˈWnd", "'bout": "bˈWt", "'em": "əm", "'ud": "əd", "'un": "ən", "'uns": "ənz", "'ere": "ˈɪɹ", "ma'am": "mˈæm", "y'all": "jˈɔl", "d'you": "djə", "d'ye": "djə", "s'pose": "spˈOz", "g'night": "ɡənˈIt", "g'day": "ɡədˈA", "c'mon": "kəmˈɑn", "'phone": "fˈOn", "'flu": "flˈu", "'bus": "bˈʌs", "'plane": "plˈAn",
});
/** The same, British, where it differs. */
const EXTRA_GB = words({
  er: "ˈɜː", erm: "ˈɜːm", argh: "ˈɑː", aargh: "ˈɑː", ah: "ˈɑː", aah: "ˈɑː", ahh: "ˈɑː", ha: "hˈɑː", haha: "hˌɑːhˈɑː", pah: "pˈɑː", bah: "bˈɑː", ooh: "ˈuː", oo: "ˈuː", pooh: "pˈuː", phew: "fjˈuː", whew: "fjˈuː", nah: "nˈɑː", naw: "nˈɔː", nope: "nˈQp", ohh: "ˈQ", yeah: "jˈɛː", wot: "wˈɒt", wuz: "wɒz", theirselves: "ðɛːsˈɛlvz", gotta: "ɡˈɒtə", wanna: "wˈɒnə", dunno: "dənˈQ", sorta: "sˈɔːtə", outta: "ˈWtə", oughta: "ˈɔːtə", gotcha: "ɡˈɒʧə", whatcha: "wˈɒʧə", messers: "mˈɛsəz",
  "o'er": "ˈɔː", "e'er": "ˈɛː", "ne'er": "nˈɛː", "e'en": "ˈiːn", "ol'": "ˈQl", "yo'": "jˌɔː", "ha'": "ha", "po'": "pˈɔː", "fo'": "fˈɔː", "mo'": "mˈɔː", "'e": "iː", "'er": "ə", "'ere": "ˈɪə", "'cos": "kəz", "'cause": "kəz", "ma'am": "mˈam", "y'all": "jˈɔːl", "s'pose": "spˈQz", "c'mon": "kəmˈɒn", "'phone": "fˈQn", "'flu": "flˈuː", "'plane": "plˈAn",
});
/** Said with a full vowel when they carry the clause, weakened inside it. */
const WEAK_ENDINGS: Record<string, [us: string, gb: string]> = { "'ve": ["əv", "əv"], "'ll": ["əl", "əl"], "'re": ["əɹ", "ə"], "n't": ["ᵊnt", "ᵊnt"], "'d": ["əd", "əd"], "'m": ["əm", "əm"] };

/** Second halves of compounds that keep their own sound, with the stress on the first ("lamplight"): right 94% of the time on misaki's own compounds. */
const COMPOUND_ENDS = new Set(
  "ship fish like board head work back way house ball ware out stone wood side maker box hood berry bird woman women room hole book weed tail light master fold lock making wear boat load water skin top time fly boy yard point bag shot pot wise away craft cast bill bone piece band worker keeper flower mark bound fall cloth grass holder worthy seed horn plate cock suit stick hound space fire scape field front wing pan post neck saw storm eye coat pipe stand cake cap smith stock walk hold breaker guard cat case sheet brush stream root beat pack stroke mouth fight writing structure foil shell drop place bell maid brain day well car writer paper sick ground hook bank buster trap meat hopper break spring arm card wall share pad burst lift link slide stitch roll born sight building meal string casting shaft size worn spot course bread check bearer nail quake walker runner scale screen frost jeep people hall gate door bridge street song land folk child children girl clothes glass keeping dog horse".split(" "),
);
/** Regular endings: spelling, sound in American and British. */
const SUFFIXES: readonly (readonly [string, string, string])[] = [["ness", "nəs", "nəs"], ["nesses", "nəsᵻz", "nəsɪz"], ["less", "ləs", "ləs"], ["lessly", "ləsli", "ləsli"], ["ly", "li", "li"], ["ful", "fᵊl", "fᵊl"], ["dom", "dəm", "dəm"], ["ism", "ˌɪzəm", "ɪzəm"], ["ist", "ɪst", "ɪst"], ["ish", "ɪʃ", "ɪʃ"], ["wards", "wəɹdz", "wədz"], ["ward", "wəɹd", "wəd"], ["man", "mən", "mən"], ["men", "mən", "mən"], ["pence", "pᵊns", "pᵊns"]];

/** Little words inside foreign names: "de Villefort", "van Gogh", "la Mancha". */
const PARTICLES = words({ de: "də", du: "du", le: "lə", la: "lɑ", les: "lA", des: "dA", von: "vɑn", van: "væn", der: "dɛɹ", di: "di", da: "dɑ", del: "dɛl", della: "dˈɛlə", et: "ɛt" });

const GREEK = words({ α: "a", β: "b", γ: "g", δ: "d", ε: "e", ζ: "z", η: "e", θ: "th", ι: "i", κ: "k", λ: "l", μ: "m", ν: "n", ξ: "x", ο: "o", π: "p", ρ: "r", σ: "s", ς: "s", τ: "t", υ: "u", φ: "ph", χ: "ch", ψ: "ps", ω: "o" });
const CYRILLIC = words({ а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "yo", ж: "zh", з: "z", и: "i", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "kh", ц: "ts", ч: "ch", ш: "sh", щ: "shch", ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya" });
/** Greek and Russian words in Latin letters, so a quotation isn't a hole in the reading. */
const latin = (w: string): string =>
  [...w.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")].map((c) => GREEK[c] ?? CYRILLIC[c] ?? c).join("");

const DIACRITIC = /[^\u0000-\u007f]/;
export const plain = (w: string): string =>
  w.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ß/g, "ss").replace(/[æÆ]/g, "ae").replace(/[œŒ]/g, "oe").replace(/[øØ]/g, "o").replace(/[łŁ]/g, "l").replace(/[đð]/g, "d").replace(/þ/g, "th").replace(/ı/g, "i");

export class Pronouncer {
  private readonly guesses = new Map<string, string>();
  readonly gb: boolean;

  constructor(
    readonly lexicon: Lexicon,
    private readonly lts: LetterToSound,
  ) {
    this.gb = lexicon.gb;
  }

  /** Is the word covered without guessing? */
  known(word: string): boolean {
    const w = word.toLowerCase();
    return this.lexicon.has(w) || EXTRA[w] !== undefined || this.inflected(w, "NN", undefined) !== null;
  }

  /** Letter names: "FBI" → ˌɛfbˌiˈI. The last letter carries the stress. */
  spell(letters: string): string {
    const names = [...letters.toUpperCase()].map((c) => {
      const e = this.lexicon.get(c);
      return e === null ? "" : pick(e, "");
    });
    const all = applyStress(names.join(""), 0);
    const at = all.lastIndexOf(SECONDARY);
    return at < 0 ? all : all.slice(0, at) + PRIMARY + all.slice(at + 1);
  }

  /** Dictionary look-up with misaki's sentence-dependent readings. */
  private lookup(word: string, tag: string, stress: number | undefined, next: Following | null): string | null {
    const e = this.lexicon.get(word);
    if (e === null) return null;
    let ph: string;
    if (typeof e !== "string" && (!next || next.vowel === null) && e.None) ph = e.None;
    else ph = pick(e, tag);
    return ph === "" ? this.spell(word) : applyStress(ph, stress);
  }

  /** Little words whose sound depends on their neighbours. */
  private special(word: string, tag: string, stress: number | undefined, next: Following): string | null {
    switch (word) {
      case "a":
      case "A":
        return tag === "DT" ? "ɐ" : "ˈA";
      case "an":
      case "An":
        return "ɐn";
      case "am":
      case "Am":
        return next.vowel === null || word !== "am" ? this.lookup("am", tag, undefined, next) : "ɐm";
      case "I":
        return tag === "PRP" ? SECONDARY + "I" : "ˈI";
      case "to":
      case "To":
        return next.vowel === null ? this.lookup("to", tag, undefined, null) : next.vowel ? "tʊ" : "tə";
      case "in":
      case "In":
        return (next.vowel === null || tag !== "IN" ? PRIMARY : "") + "ɪn";
      case "the":
      case "The":
        return next.vowel === true ? "ði" : "ðə";
      case "saint":
        return this.gb && tag === "NNP" ? "sənt" : null; // "St. Paul's"
      case "by":
      case "By":
        return parentTag(tag) === "ADV" ? "bˈI" : null;
      case "used":
      case "Used": {
        const e = this.lexicon.get("used");
        if (e === null || typeof e === "string") return null;
        return next.to && /^(VBD|JJ|VB)$/.test(tag) ? e.VBD : e.DEFAULT;
      }
    }
    return null;
  }

  /** "walked", "churches", "making" from their base word. */
  private inflected(word: string, tag: string, stress: number | undefined): string | null {
    const s = stems(word);
    if (!s) return null;
    for (const stem of s.stems) {
      if (stem.length < 2 && !word.includes("'")) continue;
      const base = this.lookup(stem, tag, s.kind === "ing" ? (stress ?? 0.5) : stress, null) ?? (/'[sd]$|ings$/.test(word) ? this.inflected(stem, "NN", stress) : null);
      if (base) return addEnding(base, s.kind, this.gb, stem);
    }
    return null;
  }

  private extra(lw: string): string | null {
    const hit = (this.gb ? EXTRA_GB[lw] : undefined) ?? EXTRA[lw];
    if (hit !== undefined) return this.gb && EXTRA_GB[lw] === undefined ? hit.replace(/O/g, "Q").replace(/æ/g, "a") : hit;
    return null;
  }

  /** Everything except guessing. */
  private fromDictionary(word: string, tag: string, next: Following): string | null {
    const lw = word.toLowerCase();
    const caps = word.length > 1 && word === word.toUpperCase();
    const stress = word === lw ? undefined : caps ? 2 : 0.5;
    const sp = this.special(word, tag, stress, next);
    if (sp !== null) return sp;
    if (PARTICLES[lw] !== undefined && !caps) return this.gb ? toBritish(PARTICLES[lw]) : PARTICLES[lw];
    const borrowed = caps ? null : foreignWord(plain(lw), this.gb);
    if (borrowed) return borrowed;
    if (word !== lw) {
      const key = plain(lw);
      const name = nameSound(key, this.gb);
      if (name) return name;
      const owner = /^(.+?)(?:'s|s'?)$/.exec(key);
      const base = owner && nameSound(owner[1], this.gb);
      if (base && !(this.lexicon.has(lw) && !lw.includes("'"))) return addS(base, this.gb);
    }
    let hit = this.lookup(word, tag, stress, next);
    if (hit !== null) return hit;
    if (caps || (word !== lw && word.slice(1) !== word.slice(1).toLowerCase())) hit = this.lookup(lw, tag, stress, next);
    hit ??= this.extra(lw) ?? this.inflected(word, tag, stress) ?? (word === lw ? null : this.inflected(lw, tag, stress));
    if (hit !== null) return hit;

    // Possessive plurals ("the boys'"), dropped letters ("goin'", "jus'", "'ouse").
    if (lw.endsWith("'")) {
      const base = lw.slice(0, -1);
      if (/in$/.test(base)) {
        const g = this.fromDictionary(base + "g", "VBG", next);
        if (g) return g.replace(/ŋ$/, "n");
      }
      if (/s$/.test(base)) {
        const p = this.fromDictionary(word.slice(0, -1), tag, next);
        if (p) return p;
      }
      for (const end of ["t", "d"]) {
        const full = this.lookup(base + end, tag, undefined, null);
        if (full) return full.replace(/[tdɾ]$/, "");
      }
      return this.fromDictionary(word.slice(0, -1), tag, next);
    }
    if (lw.startsWith("'")) {
      const h = this.lookup("h" + lw.slice(1), tag, undefined, next);
      if (h) return h.replace(/^h/, "");
      return this.fromDictionary(word.slice(1), tag, next);
    }
    // "who'd've", "Mary'll"
    const c = /^(.+)(n't|'ve|'ll|'re|'d|'m)$/.exec(word);
    if (c) {
      const base = this.fromDictionary(c[1], tag, next);
      if (base) return base + WEAK_ENDINGS[c[2]][this.gb ? 1 : 0];
    }
    // King James English: "seeketh", "knowest".
    const old = /^(.{2,})(eth|est)$/.exec(lw);
    if (old) {
      for (const stem of [old[1], old[1] + "e", old[1].replace(/i$/, "y"), old[1].replace(/(.)\1$/, "$1")]) {
        const base = this.lookup(stem, "VB", undefined, null);
        if (base) return base + (old[2] === "eth" ? "əθ" : this.gb ? "ɪst" : "ᵻst");
      }
    }
    // "d'Avrigny", "l'Empereur"
    const elided = /^([dl])'(.{2,})$/i.exec(word);
    if (elided) return elided[1].toLowerCase() + (this.fromDictionary(elided[2], "NNP", next) ?? this.finish(this.guess(elided[2])));
    // "sooooo", "nooo", "aaaah"
    if (/(\p{L})\1\1/u.test(lw)) {
      for (const shorter of [lw.replace(/(\p{L})\1{2,}/gu, "$1$1"), lw.replace(/(\p{L})\1+/gu, "$1")]) {
        const s = this.lookup(shorter, tag, stress, next) ?? this.extra(shorter);
        if (s) return s;
      }
    }
    return null;
  }

  /** British -ise/-our spellings in an American dictionary, and the reverse. */
  private respelled(lw: string): string[] {
    const out: string[] = [];
    const swap = (a: RegExp, b: string) => {
      const s = lw.replace(a, b);
      if (s !== lw) out.push(s);
    };
    swap(/is(e|es|ed|ing|ation|ations|er|ers)$/, "iz$1");
    swap(/iz(e|es|ed|ing|ation|ations|er|ers)$/, "is$1");
    swap(/our(?=(s|ed|ing|ite|ites|able|er|ers|less|ful|fully|ly|'s)?$)/, "or");
    swap(/([^aeiou])or(?=(s|ed|ing|ite|able|less|ful)?$)/, "$1our");
    swap(/([^aeiou])re(s?)$/, "$1er$2");
    swap(/ll(ed|ing|er|ers)$/, "l$1");
    swap(/([^l])l(ed|ing|er|ers)$/, "$1ll$2");
    swap(/ae|oe/, "e");
    swap(/ogue(s?)$/, "og$1");
    swap(/^(any|some|every|no)(one|body|thing|where)$/, "$1$2");
    return out;
  }

  /** Unknown words made of known parts: "airjeep", "hoarfrost", "unjealousness". */
  private assembled(lw: string): string | null {
    const part = (w: string) => (w.length > 2 && this.lexicon.has(w) && !/^[A-Z]/.test(w) ? this.lookup(w, "NN", undefined, null) : null);
    for (let i = 3; i <= lw.length - 3; i++) {
      if (!COMPOUND_ENDS.has(lw.slice(i))) continue;
      const a = part(lw.slice(0, i));
      const b = part(lw.slice(i));
      if (a?.includes(PRIMARY) && b) return a + applyStress(b, -1);
    }
    for (const [end, us, gb] of SUFFIXES) {
      if (!lw.endsWith(end) || lw.length < end.length + 3) continue;
      const stem = lw.slice(0, -end.length);
      const a = part(stem) ?? (/[^aeiou]i$/.test(stem) ? part(stem.slice(0, -1) + "y") : null);
      if (a) return (end === "ly" ? a.replace(/l$/, "") : a) + (this.gb ? gb : us);
    }
    if (/^un[^aeiou]/.test(lw)) {
      const a = part(lw.slice(2)) ?? this.inflected(lw.slice(2), "JJ", undefined);
      if (a) return "ˌʌn" + a;
    }
    return null;
  }

  private guess(word: string): string {
    const key = word;
    let g = this.guesses.get(key);
    if (g === undefined) {
      g = foreign(word, this.gb) ?? this.lts.say(plain(word).toLowerCase().replace(/[^a-z']/g, ""), this.gb);
      this.guesses.set(key, g);
    }
    return g;
  }

  /** The word's phonemes. `tag` is its part of speech; `next` what follows. */
  say(w: Word, tag: string, next: Following): Sound {
    if (w.ph !== undefined) return sound(w.ph, "rule");
    let text = w.text.replace(/[’‘]/g, "'");
    if (w.stutterOf) return sound(this.stutter(w), "rule");
    if (w.letters) return sound(this.spell(text.replace(/[^\p{L}]/gu, "")), "rule");

    const caps = /^\p{Lu}[\p{Lu}'.&]+(?:'?s)?$/u.test(text);
    if (caps && w.styledCaps) {
      const bare = text.replace(/'S$|'s$/, "");
      const lower = text.toLowerCase();
      if (!(LETTER_NAMES.has(bare) && !this.lexicon.has(lower)) && !WORD_ACRONYMS[bare]) text = lower === "i" ? "I" : lower;
      if (text === lower && !this.known(lower) && /[aeiouy]/.test(lower)) text = lower[0].toUpperCase() + lower.slice(1);
    }
    if (caps && text !== text.toLowerCase() && text === w.text.replace(/[’‘]/g, "'")) {
      const acronym = this.acronym(text, tag);
      if (acronym) return acronym;
    }

    let ascii = text;
    if (DIACRITIC.test(text)) {
      const exact = this.fromDictionary(text, tag, next);
      if (exact) return sound(exact);
      ascii = plain(text);
      // "café" and "naïve" are in the dictionary without their accents, but "rosé" is not "rose".
      const d = this.fromDictionary(ascii, tag, next);
      const loud = /[éè]e?s?$/i.test(text) && !(d && /Az?$/.test(d));
      if (d && !loud) return sound(d);
      return sound(this.finish(this.guess(text)), "model");
    }
    const d = this.fromDictionary(ascii, tag, next);
    if (d !== null) return sound(d);
    if (!/^[A-Za-z']+$/.test(ascii)) {
      const roman = latin(ascii);
      return /^[a-z']+$/.test(roman) ? sound(this.finish(this.guess(roman)), "model") : sound("", "silent");
    }
    for (const alt of this.respelled(ascii.toLowerCase())) {
      const r = this.fromDictionary(alt, tag, next);
      if (r) return sound(r);
    }
    const made = this.assembled(ascii.toLowerCase());
    if (made) return sound(made);
    const base = stems(ascii.toLowerCase());
    for (const stem of base?.stems ?? []) {
      const b = this.assembled(stem);
      if (b) return sound(addEnding(b, base!.kind, this.gb, stem));
    }
    // Guess the base word and add the ending, so names keep one sound throughout ("Marner", "Marner's").
    const poss = /^(.{2,})'s?$/.exec(ascii);
    if (poss && /'s$/.test(ascii)) return sound(addS(this.finish(this.guess(poss[1])), this.gb), "model");
    if (!/[aeiouy]/i.test(ascii) && ascii.length < 6) return sound(this.spell(ascii.replace(/'/g, "")), "rule");
    return sound(this.finish(this.guess(ascii.replace(/^'|'$/g, ""))), "model");
  }

  private finish(ph: string): string {
    return ph.includes(PRIMARY) || !hasVowel(ph) ? ph : applyStress(ph, 2);
  }

  /** Capitals inside ordinary text: NASA, FBI, or just LOUD. */
  private acronym(text: string, tag: string): Sound | null {
    const plural = /^(\p{Lu}+)'?s$/u.exec(text);
    const bare = plural ? plural[1] : text.replace(/[.&']/g, "");
    const end = (ph: string) => (plural ? addS(ph, this.gb) : ph);
    if (WORD_ACRONYMS[bare]) return sound(end(this.gb ? WORD_ACRONYMS[bare].replace(/O/g, "Q").replace(/æ/g, "a") : WORD_ACRONYMS[bare]));
    const lower = bare.toLowerCase();
    const name = tag.startsWith("NN");
    if (ALWAYS_LETTERS.has(bare)) return sound(end(this.spell(bare)), "rule");
    if (LETTER_NAMES.has(bare) && (name || !this.lexicon.has(lower))) return sound(end(this.spell(bare)), "rule");
    const e = this.lexicon.get(bare);
    if (e !== null) {
      const ph = pick(e, tag);
      return ph === "" ? sound(end(this.spell(bare)), "rule") : sound(end(applyStress(ph, 2)));
    }
    if (this.known(lower)) return null; // emphasis: "I said STOP"
    const sayable = bare.length >= 5 && /[AEIOUY]/.test(bare) && !/[^AEIOUY]{4}/.test(bare);
    return sayable ? null : sound(end(this.spell(bare)), "rule");
  }

  private stutter(w: Word): string {
    const full = this.say({ text: w.stutterOf!, start: 0, end: 0, glued: false }, "NN", { vowel: false, to: false }).ph.replace(/[ˈˌ]/g, "");
    let onset = "";
    for (const c of full) {
      if (!CONSONANTS.includes(c) && c !== "j") {
        if (!onset) return c; // "I-I", "a-and"
        break;
      }
      onset += c;
    }
    return onset.slice(0, w.text.length === 1 ? 1 : 2) + "ə";
  }
}

/** Update what the word to the left will see. */
export function followedBy(ph: string, text: string, current: Following): Following {
  let vowel = current.vowel;
  for (const c of ph) {
    if (";:,.!?—…".includes(c)) vowel = null;
    else if (VOWELS.includes(c)) vowel = true;
    else if (CONSONANTS.includes(c)) vowel = false;
    else continue;
    break;
  }
  return { vowel, to: /^to$/i.test(text) };
}
