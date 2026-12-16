/**
 * Heteronyms: words spelled the same but said differently by meaning
 * ("we live here" / "a live show", "he read it" / "please read it").
 *
 * Misaki (the dictionary behind the Kokoro voice) stores every reading with a
 * part-of-speech tag and picks one with spaCy. FluidAudio, which runs Kokoro in
 * the iPhone app, has no part-of-speech tagger, so it always says the DEFAULT
 * reading: "where they live" came out as "where they lyve". The browser voice
 * (espeak-ng) has its own rules and gets most of these right, but not all.
 *
 * This is a deliberately small tagger: it looks only at the neighbouring words
 * ("to", "will", "the", "he"…) and changes a reading only when the cue is
 * clear. The readings are Misaki's own (us_gold.json), so the iPhone voice gets
 * exactly the sounds Misaki would give it.
 */

export type Reading = "VERB" | "NOUN" | "VBD" | "ADJ" | "METAL";

/** Misaki us_gold readings (DEFAULT is what FluidAudio says without help). */
export const HETERONYMS: Record<string, Partial<Record<Reading | "DEFAULT", string>>> = {
  live: { DEFAULT: "lˈIv", VERB: "lˈɪv" },
  lives: { DEFAULT: "lˈIvz", VERB: "lˈɪvz" },
  read: { DEFAULT: "ɹˈid", VBD: "ɹˈɛd" },
  close: { DEFAULT: "klˈOs", NOUN: "klˈOz", VERB: "klˈOz" },
  use: { DEFAULT: "jˈuz", NOUN: "jˈus" },
  uses: { DEFAULT: "jˈuzᵻz", NOUN: "jˈusᵻz" },
  used: { DEFAULT: "jˈuzd", VBD: "jˈust" },
  lead: { DEFAULT: "lˈid", METAL: "lˈɛd" },
  wind: { DEFAULT: "wˈɪnd", VERB: "wˈInd" },
  winds: { DEFAULT: "wˈɪndz", VERB: "wˈIndz" },
  tear: { DEFAULT: "tˈɪɹ", VERB: "tˈɛɹ" },
  tears: { DEFAULT: "tˈɪɹz", VERB: "tˈɛɹz" },
  wound: { DEFAULT: "wˈund", VBD: "wˈWnd" },
  minute: { DEFAULT: "mˈɪnət", ADJ: "mInˈut" },
  bow: { DEFAULT: "bˈO", VERB: "bˈW" },
  bows: { DEFAULT: "bˈOz", VERB: "bˈWz" },
  content: { DEFAULT: "kəntˈɛnt", NOUN: "kˈɑntɛnt" },
  present: { DEFAULT: "pɹˈɛzᵊnt", VERB: "pɹizˈɛnt" },
  presents: { DEFAULT: "pɹˈɛzᵊnts", VERB: "pɹizˈɛnts" },
  record: { DEFAULT: "ɹˈɛkəɹd", VERB: "ɹəkˈɔɹd" },
  records: { DEFAULT: "ɹˈɛkəɹdz", VERB: "ɹəkˈɔɹdz" },
  object: { DEFAULT: "ˈɑbʤəkt", VERB: "əbʤˈɛkt" },
  objects: { DEFAULT: "ˈɑbʤəkts", VERB: "əbʤˈɛkts" },
  desert: { DEFAULT: "dˈɛzəɹt", VERB: "dəzˈɜɹt" },
  project: { DEFAULT: "pɹˈɑʤˌɛkt", VERB: "pɹəʤˈɛkt" },
  produce: { DEFAULT: "pɹədˈus", NOUN: "pɹˈOdˌus" },
  contract: { DEFAULT: "kˈɑntɹˌækt", VERB: "kəntɹˈækt" },
  conduct: { DEFAULT: "kˈɑndˌʌkt", VERB: "kəndˈʌkt" },
  increase: { DEFAULT: "ɪnkɹˈis", NOUN: "ˈɪnkɹˌis" },
  increases: { DEFAULT: "ɪnkɹˈisᵻz", NOUN: "ˈɪnkɹˌisᵻz" },
  decrease: { DEFAULT: "dˈikɹˌis", VERB: "dəkɹˈis" },
  refuse: { DEFAULT: "ɹəfjˈuz", NOUN: "ɹˈɛfjˌus" },
  permit: { DEFAULT: "pˈɜɹmɪt", VERB: "pəɹmˈɪt" },
  progress: { DEFAULT: "pɹˈɑɡɹəs", VERB: "pɹəɡɹˈɛs" },
  subject: { DEFAULT: "sˈʌbʤɛkt", VERB: "səbʤˈɛkt" },
  suspect: { DEFAULT: "sˈʌspˌɛkt", VERB: "səspˈɛkt" },
  conflict: { DEFAULT: "kˈɑnflˌɪkt", VERB: "kənflˈɪkt" },
  contest: { DEFAULT: "kˈɑntˌɛst", VERB: "kəntˈɛst" },
  import: { DEFAULT: "ɪmpˈɔɹt", NOUN: "ˈɪmpˌɔɹt" },
  insult: { DEFAULT: "ˈɪnsˌʌlt", VERB: "ɪnsˈʌlt" },
  rebel: { DEFAULT: "ɹˈɛbᵊl", VERB: "ɹəbˈɛl" },
  survey: { DEFAULT: "sˈɜɹvˌA", VERB: "səɹvˈA" },
  perfect: { DEFAULT: "pˈɜɹfəkt", VERB: "pəɹfˈɛkt" },
  contrast: { DEFAULT: "kˈɑntɹˌæst", VERB: "kəntɹˈæst" },
  convert: { DEFAULT: "kənvˈɜɹt", NOUN: "kˈɑnvˌɜɹt" },
  convict: { DEFAULT: "kənvˈɪkt", NOUN: "kˈɑnvˌɪkt" },
  extract: { DEFAULT: "ɪkstɹˈækt", NOUN: "ˈɛkstɹˌækt" },
  separate: { DEFAULT: "sˈɛpəɹət", VERB: "sˈɛpəɹˌAt" },
  moderate: { DEFAULT: "mˈɑdəɹət", VERB: "mˈɑdəɹˌAt" },
  appropriate: { DEFAULT: "əpɹˈOpɹiət", VERB: "əpɹˈOpɹiˌAt" },
  estimate: { DEFAULT: "ˈɛstəmˌAt", NOUN: "ˈɛstəmət" },
  graduate: { DEFAULT: "ɡɹˈæʤəwət", VERB: "ɡɹˈæʤʊˌAt" },
  associate: { DEFAULT: "əsˈOsiət", VERB: "əsˈOsiˌAt" },
  excuse: { DEFAULT: "ɪkskjˈuz", NOUN: "ɪkskjˈus" },
  house: { DEFAULT: "hˈWs", VERB: "hˈWz" },
  abuse: { DEFAULT: "əbjˈuz", NOUN: "əbjˈus" },
  advocate: { DEFAULT: "ˈædvəkət", VERB: "ˈædvəkˌAt" },
  deliberate: { DEFAULT: "dəlˈɪbəɹˌAt", ADJ: "dəlˈɪbəɹət" },
};

/**
 * Spellings that make the browser voice (espeak-ng) say a reading it gets
 * wrong on its own. Only the ones checked against espeak-ng are listed; for the
 * rest espeak's own rules already pick the right reading.
 */
export const WEB_RESPELLINGS: Record<string, string> = {
  "read/VBD": "red",
  "close/VERB": "cloze",
  "close/NOUN": "cloze",
  "used/VBD": "yoost",
  "lead/METAL": "led",
  "wound/VBD": "wownd",
  "minute/ADJ": "my-noot",
};

const MODALS = new Set(["to", "will", "would", "can", "could", "should", "must", "might", "may", "shall", "please", "let's", "lets", "cannot"]);
const SUBJECTS = new Set(["i", "we", "they", "you"]);
const THIRD = new Set(["he", "she", "it", "who", "which", "that", "one", "everyone", "everybody", "someone", "somebody", "anyone", "nobody"]);
const DETS = new Set(["a", "an", "the", "this", "that", "these", "those", "my", "your", "his", "her", "its", "our", "their", "no", "every", "each", "any", "some", "another", "whose"]);
const BE = new Set(["am", "is", "are", "was", "were", "be", "been", "being", "it's", "i'm", "you're", "we're", "they're", "he's", "she's"]);
const OBJECTS = new Set(["the", "a", "an", "your", "my", "his", "her", "their", "our", "its", "it", "them", "this", "that", "these", "those", "down", "up", "off", "out", "shop", "ranks"]);
const DEGREE = new Set(["so", "very", "too", "quite", "as", "how", "more", "most", "really", "pretty", "fairly", "extremely", "rather"]);
/** Base forms ending in -s that are not plurals (so "to progress" still counts). */
const S_BASE = new Set(["progress", "lives"]);
/** Transitive verbs: "from past to present." has no object, so it isn't the verb. */
const NEEDS_OBJECT = new Set(["present", "record", "project", "conduct", "contract", "produce", "permit", "subject", "suspect", "perfect", "contrast", "convert", "excuse", "house", "extract", "insult", "import", "survey"]);

const LIVE_ADJ_NEXT = new Set(["music", "show", "shows", "broadcast", "broadcasts", "audience", "audiences", "performance", "performances", "recording", "recordings", "concert", "concerts", "coverage", "event", "events", "feed", "stream", "streams", "wire", "wires", "ammunition", "animals", "bait", "tv", "television", "album", "version", "footage", "theater", "theatre", "action", "round", "rounds", "chat", "updates", "radio", "band", "oak", "coals", "cattle", "trap"]);
const LIVE_ADJ_PREV = new Set(["a", "go", "goes", "went", "going", "gone", "broadcast", "aired", "streamed", "being", "the"]);
const USE_NOUN_PREV = new Set(["of", "in", "for", "into", "no", "much", "little", "without", "make", "made", "makes", "making", "common", "wide", "widespread", "daily", "everyday", "frequent", "regular", "personal", "practical", "heavy", "careful", "proper", "full", "good", "better", "best", "limited", "continued", "extensive", "drug", "land", "water", "energy", "fair", "public", "private", "excessive", "safe"]);
const USES_NOUN_PREV = new Set(["many", "several", "other", "various", "different", "new", "possible", "practical", "its", "two", "three", "multiple", "common", "main"]);
const LEAD_METAL_NEXT = new Set(["poisoning", "pipe", "pipes", "paint", "pencil", "pencils", "weight", "weights", "shot", "crystal", "balloon", "levels", "exposure", "oxide", "acetate", "mine", "mines", "ore", "roof", "poison", "soldiers", "soldier", "sheet", "sheets", "bullet", "bullets", "foil", "glass"]);
const LEAD_METAL_PREV = new Set(["of", "with", "molten", "solid", "heavy", "red", "white", "tetraethyl", "and"]);
const MINUTE_ADJ_NEXT = new Set(["details", "detail", "amount", "amounts", "quantities", "quantity", "particles", "particle", "fraction", "traces", "trace", "changes", "change", "differences", "difference", "variations", "organisms", "creatures", "scale", "fragments", "pieces", "examination", "inspection", "attention"]);
const WOUND_PAST_NEXT = new Set(["up", "down", "around", "round", "through", "its", "his", "her", "their", "back", "along", "itself", "himself", "herself", "themselves", "tightly", "tight", "slowly"]);
const WOUND_NOUN_PREV = new Set(["a", "an", "the", "open", "fresh", "deep", "gaping", "bleeding", "his", "her", "my", "your", "their", "our", "its", "stab", "gunshot", "bullet", "head", "chest", "exit", "entry", "old", "this", "that"]);
const TEAR_VERB_NEXT = new Set(["up", "down", "apart", "off", "open", "into", "through", "out", "away", "at"]);
const BOW_VERB_NEXT = new Set(["down", "low", "deeply", "before", "out"]);
const WIND_PATH = new Set(["road", "path", "river", "trail", "stream", "track", "lane", "route", "staircase", "stairs", "creek", "it", "which", "that"]);
const CONTENT_NOUN_PREV = new Set(["of", "with", "high", "low", "rich", "digital", "online", "fat", "sugar", "water", "moisture", "alcohol", "protein", "fibre", "fiber", "salt", "carbon", "oxygen", "original", "new", "video", "web", "media", "educational", "harmful", "explicit", "sexual", "violent", "premium", "free", "user", "emotional", "musical", "factual", "nutritional", "mineral", "acid", "energy"]);
const CONTENT_NOUN_NEXT = new Set(["of", "is", "are", "was", "were", "creators", "creator", "creation", "marketing", "strategy", "management", "delivery", "warning", "warnings", "moderation", "filter", "filters", "type", "types"]);
const READ_PAST_PREV = new Set(["had", "has", "have", "having", "was", "were", "been", "being", "is", "are", "be", "well", "widely", "already", "he", "she", "it", "i've", "you've", "we've", "they've", "he'd", "she'd", "once", "everyone", "nobody", "who'd"]);

/** Context: the word itself and its neighbours, lower-cased, without punctuation ("" past a sentence edge or a clause break). */
export interface Context {
  word: string;
  prev: string;
  prev2: string;
  next: string;
  next2: string;
  /** The word as written (for capitalisation). */
  raw: string;
  prevRaw: string;
  /** Is the previous word the first word of the sentence? */
  prevIsFirst: boolean;
}

/** Which reading the context calls for, or null to keep the dictionary's default. */
export function chooseReading(c: Context): Reading | null {
  const w = c.word;
  const entry = HETERONYMS[w];
  if (!entry) return null;
  const p = c.prev;
  const n = c.next;
  const modal = MODALS.has(p) || p.endsWith("n't") || p.endsWith("'ll");
  const plural = w.endsWith("s") && !S_BASE.has(w);
  const named = c.prevRaw !== "" && /^\p{Lu}/u.test(c.prevRaw) && !c.prevIsFirst && !DETS.has(p);

  switch (w) {
    case "live":
      if (LIVE_ADJ_NEXT.has(n) || (LIVE_ADJ_PREV.has(p) && n !== "in" && n !== "on" && n !== "with")) return null;
      if (BE.has(p)) return null; // "we are live"
      return "VERB"; // "where they live", "to live", "long live": by far the commonest
    case "lives":
      return THIRD.has(p) || named || p === "family" || p === "man" || p === "woman" ? "VERB" : null;
    case "read":
      return READ_PAST_PREV.has(p) || p.endsWith("'ve") ? "VBD" : null;
    case "close":
      if (DETS.has(p) && (n === "of" || n === "")) return "NOUN"; // "the close of the day"
      if (modal || SUBJECTS.has(p) || p === "and") return n === "to" || n === "by" ? null : "VERB";
      if (OBJECTS.has(n) && !DEGREE.has(p) && !DETS.has(p) && !BE.has(p)) return "VERB"; // "close the door"
      return null;
    case "use":
      if (modal || SUBJECTS.has(p)) return null;
      if (DETS.has(p) || USE_NOUN_PREV.has(p) || n === "of") return "NOUN";
      return null;
    case "uses":
      if (THIRD.has(p) || named) return null;
      return DETS.has(p) || USES_NOUN_PREV.has(p) || n === "of" || n === "for" ? "NOUN" : null;
    case "used":
      if (n !== "to") return null;
      if (BE.has(p) || ["get", "gets", "got", "getting", "become", "became"].includes(p)) {
        // "I'm used to it" (accustomed) vs "it was used to make" (purpose).
        return c.next2.endsWith("ing") || ["it", "this", "that", "them", "him", "her", "me", "us", "you", "such", "the", "a", "an", "being"].includes(c.next2) ? "VBD" : null;
      }
      return "VBD"; // "I used to swim"
    case "lead":
      if (LEAD_METAL_NEXT.has(n)) return "METAL";
      if (LEAD_METAL_PREV.has(p) && (n === "" || n === "and" || n === "or")) return "METAL";
      return null;
    case "wind":
      if (modal || SUBJECTS.has(p)) return "VERB";
      if ((n === "up" || n === "down") && !DETS.has(p) && p !== "of") return "VERB";
      return null;
    case "winds":
      return WIND_PATH.has(p) || (p === "he" || p === "she") ? "VERB" : null;
    case "tear":
      if (modal || SUBJECTS.has(p)) return "VERB";
      if (TEAR_VERB_NEXT.has(n) && !DETS.has(p)) return "VERB";
      return null;
    case "tears":
      return (THIRD.has(p) || named) && (TEAR_VERB_NEXT.has(n) || OBJECTS.has(n)) ? "VERB" : null;
    case "wound":
      return WOUND_PAST_NEXT.has(n) && !WOUND_NOUN_PREV.has(p) ? "VBD" : null;
    case "minute":
      return MINUTE_ADJ_NEXT.has(n) || DEGREE.has(p) ? "ADJ" : null;
    case "bow":
      if (modal || SUBJECTS.has(p)) return "VERB";
      return BOW_VERB_NEXT.has(n) && !DETS.has(p) ? "VERB" : null;
    case "bows":
      return (THIRD.has(p) || named) && (BOW_VERB_NEXT.has(n) || n === "to" || n === "his" || n === "her") ? "VERB" : null;
    case "content":
      if (BE.has(p) || DEGREE.has(p) || n === "with" || (n === "to" && !DETS.has(p))) return null;
      return DETS.has(p) || CONTENT_NOUN_PREV.has(p) || CONTENT_NOUN_NEXT.has(n) ? "NOUN" : null;
    case "deliberate":
      return DETS.has(p) || BE.has(p) || DEGREE.has(p) || p === "and" ? "ADJ" : null;
  }

  // The general noun/verb pairs (record, present, object, increase…).
  if (plural) {
    if ((THIRD.has(p) || named) && entry.VERB) return "VERB";
    if (DETS.has(p) && entry.NOUN) return "NOUN";
    return null;
  }
  if (modal || SUBJECTS.has(p)) {
    if (p === "to" && NEEDS_OBJECT.has(w) && (n === "" || n === "and" || n === "or")) return null; // "from past to present."
    if (entry.VERB) return "VERB";
    return null;
  }
  if (DETS.has(p) && entry.NOUN) return "NOUN";
  return null;
}
