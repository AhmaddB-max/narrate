/**
 * Text → phonemes for the Kokoro voice, the same on every platform.
 *
 *   await loadSpeech("us");                       // once per accent; a few milliseconds
 *   const r = phonemize("He read 3 books.", { accent: "us" });
 *   r.phonemes  "hˌi ɹˈɛd θɹˈi bˈʊks."            // for the voice model
 *   r.tokens    each word with its place in the text and in the phonemes
 *
 * Steps: clean and normalise (./normalize) → parts of speech (./tagger) →
 * heteronyms by context (./homographs) → dictionary, endings, letters, or the
 * letter-to-sound model (./pronounce). Works offline; no dependencies.
 */
import { Homographs, READINGS } from "./homographs";
import { Lexicon, pick, stems } from "./lexicon";
import { LetterToSound } from "./lts";
import { foreignWord, nameSound, phraseSounds } from "./names";
import { clean, normalize } from "./normalize";
import { applyStress, PRIMARY, stressWeight } from "./phones";
import { followedBy, plain, Pronouncer, type Following, type Sound } from "./pronounce";
import { respell } from "./respell";
import { normWord, Tagger, type TagToken } from "./tagger";
import { isMark, type Accent, type Item, type Mark, type Override, type PhonemizeOptions, type PhonemizeResult, type SpeechToken, type Word } from "./types";

export type { Accent, Override, PhonemeSource, PhonemizeOptions, PhonemizeResult, SpeechToken } from "./types";

/** Bump whenever the sounds can change, so stored audio is made again. */
export const SPEECH_VERSION = "s1";

interface Core {
  tagger: Tagger;
  homographs: Homographs;
  lts: LetterToSound;
}
let core: Promise<Core> | null = null;
let ready: Core | null = null;
const loading = new Map<Accent, Promise<void>>();
const engines = new Map<Accent, Pronouncer>();

function loadCore(): Promise<Core> {
  core ??= Promise.all([import("./data/tagger"), import("./data/homographs"), import("./data/letters")]).then(([t, h, l]) => {
    ready = { tagger: new Tagger(t.default), homographs: new Homographs(h.default), lts: new LetterToSound(l.default) };
    return ready;
  });
  return core;
}

/** Load the data for an accent ("us" for American voices, "gb" for British). Safe to call again; retries after a failure. */
export function loadSpeech(accent: Accent = "us"): Promise<void> {
  let p = loading.get(accent);
  if (!p) {
    p = Promise.all([loadCore(), accent === "gb" ? import("./data/lexicon-gb") : import("./data/lexicon-us")]).then(
      ([c, lex]) => {
        engines.set(accent, new Pronouncer(new Lexicon(accent, lex.default), c.lts));
      },
      (e: unknown) => {
        loading.delete(accent);
        core = ready ? core : null;
        throw e;
      },
    );
    loading.set(accent, p);
  }
  return p;
}

export const speechReady = (accent: Accent = "us"): boolean => engines.has(accent);

/** The accent of a Kokoro voice id: "bf_emma" and "bm_george" are British. */
export const accentOf = (voice: string): Accent => (voice.startsWith("b") ? "gb" : "us");

/** Loads what's needed, then phonemizes. */
export async function phonemizeAsync(text: string, options: PhonemizeOptions = {}): Promise<PhonemizeResult> {
  await loadSpeech(options.accent);
  return phonemize(text, options);
}

// ── Overrides ──────────────────────────────────────────────────────────────

const keyOf = (w: string): string =>
  w.normalize("NFKC").replace(/[’‘]/g, "'").replace(/^[^\p{L}\p{N}']+|[^\p{L}\p{N}']+$/gu, "").toLowerCase();

const tables = new WeakMap<readonly Override[], Map<Accent, Map<string, string>>>();
function overrideTable(list: readonly Override[], p: Pronouncer): Map<string, string> {
  let byAccent = tables.get(list);
  if (!byAccent) tables.set(list, (byAccent = new Map()));
  let table = byAccent.get(p.lexicon.accent);
  if (!table) {
    table = new Map();
    for (const o of list) {
      const key = keyOf(o.word);
      const ph = key && o.say.trim() ? respell(o.say, key, p) : null;
      if (ph) table.set(key, ph);
    }
    byAccent.set(p.lexicon.accent, table);
  }
  return table;
}

// ── Parts of speech ────────────────────────────────────────────────────────

const MARK_TAG: Record<string, string> = { ".": ".", "?": ".", "!": ".", "…": ":", ",": ",", ";": ":", ":": ":", "—": ":", "“": "``", "”": "''", "(": "-LRB-", ")": "-RRB-" };

/** The sentence as the tagger saw it in training: contractions split off, hyphens as tokens. `at` maps each item to its token. */
export function taggerTokens(items: readonly Item[], text: string): { tokens: TagToken[]; at: number[] } {
  const tokens: TagToken[] = [];
  const at: number[] = [];
  items.forEach((it, k) => {
    if (isMark(it)) {
      at.push(tokens.length);
      if (it.punct) tokens.push({ text: it.punct, fixed: MARK_TAG[it.punct] });
      return;
    }
    if (it.glued && k > 0 && text[it.start - 1] === "-") tokens.push({ text: "-", fixed: "HYPH" });
    at.push(tokens.length);
    const w = it.text.replace(/[’‘]/g, "'");
    if (it.letters) {
      tokens.push({ text: w, fixed: "NNP" });
      return;
    }
    const m = /^(.+?)(n't|'(?:s|re|ve|ll|d|m)|')$/i.exec(w) ?? /^(can)(not)$/i.exec(w);
    if (m && !/^(o'|ol')$/i.test(w)) {
      tokens.push({ text: m[1], fixed: it.tag });
      tokens.push({ text: m[2] });
    } else tokens.push({ text: w, fixed: it.tag });
  });
  return { tokens, at };
}

// ── Putting a sentence together ────────────────────────────────────────────

/** Weaken all but the strongest parts of a compound, as misaki does ("well-known" → one main stress). */
function balance(parts: Sound[]): void {
  const n = parts.length;
  const spoken = parts.map((p, i) => ({ i, primary: p.ph.includes(PRIMARY), weight: stressWeight(p.ph) })).filter((p) => parts[p.i].ph);
  if (spoken.length < 2 || spoken.filter((p) => p.primary).length <= (n + 1) >> 1) return;
  spoken.sort((a, b) => Number(a.primary) - Number(b.primary) || a.weight - b.weight || a.i - b.i);
  for (const p of spoken.slice(0, spoken.length >> 1)) parts[p.i] = { ...parts[p.i], ph: applyStress(parts[p.i].ph, -0.5) };
}

const kokoro = (ph: string): string => ph.replace(/ɾ/g, "T").replace(/ʔ/g, "t");

/**
 * Text (a sentence or a whole passage) → phonemes. Synchronous; call
 * loadSpeech(accent) first. Every word of the text gets a token, including
 * silent ones, in reading order.
 */
export function phonemize(original: string, options: PhonemizeOptions = {}): PhonemizeResult {
  const accent = options.accent ?? "us";
  const p = engines.get(accent);
  if (!p || !ready) throw new Error(`Call loadSpeech("${accent}") before phonemize()`);
  const { text, map } = clean(original);
  const items = normalize(text, { accent, heading: options.heading, known: (w) => p.known(w) });
  const user = options.overrides?.length ? overrideTable(options.overrides, p) : null;

  // Foreign phrases: "c'est la vie", "carpe diem".
  const bare = items.map((x) => (isMark(x) || x.expanded ? "" : plain(x.text.replace(/[’‘]/g, "'")).toLowerCase()));
  for (let k = 0; k < items.length; k++) {
    phraseSounds(bare, k, p.gb)?.forEach((ph, j) => {
      (items[k + j] as Word).ph = ph;
    });
  }

  const { tokens: tt, at } = taggerTokens(items, text);
  const tags = ready.tagger.tag(tt);
  const lower = tt.map((x) => normWord(x.text));
  const raw = tt.map((x) => x.text);

  // Right to left, because "the" and "to" depend on the sound that follows.
  const sounds: Sound[] = new Array(items.length);
  let next: Following = { vowel: null, to: false };
  for (let k = items.length - 1; k >= 0; k--) {
    const it = items[k];
    if (isMark(it)) {
      sounds[k] = { ph: it.punct, source: it.punct ? "punct" : "silent" };
      if (it.punct && !"“”()".includes(it.punct)) next = { vowel: null, to: false };
      continue;
    }
    // A hyphenated compound: known as a whole, or part by part.
    let from = k;
    while (from > 0 && !isMark(items[from]) && (items[from] as Word).glued && !isMark(items[from - 1]) && !(items[from] as Word).expanded) from--;
    if (from < k) {
      const group = items.slice(from, k + 1) as Word[];
      const whole = whole_(group, text, p, tags[at[k]], next, user);
      if (whole) {
        items.splice(from, k + 1 - from, { ...group[0], text: text.slice(group[0].start, group[group.length - 1].end), end: group[group.length - 1].end });
        sounds.splice(from, k + 1 - from, whole);
        next = followedBy(whole.ph, "", next);
        k = from;
        continue;
      }
      const parts: Sound[] = [];
      for (let j = group.length - 1; j >= 0; j--) {
        parts[j] = one(group[j], at[from + j], next);
        next = followedBy(parts[j].ph, group[j].text, next);
      }
      balance(parts);
      parts.forEach((s, j) => (sounds[from + j] = s));
      k = from;
      continue;
    }
    sounds[k] = one(it, at[k], next);
    next = followedBy(sounds[k].ph, it.text, next);
  }

  function one(w: Word, i: number, after: Following): Sound {
    const key = w.text.replace(/[’‘]/g, "'").toLowerCase();
    if (user && !w.expanded) {
      const hit = user.get(key) ?? user.get(keyOf(key));
      if (hit) return { ph: hit, source: "user" };
      const poss = /^(.+)'s$/.exec(key);
      const base = poss && user.get(poss[1]);
      if (base) return { ph: possessive(base), source: "user" };
    }
    if (!w.letters && !w.stutterOf && w.ph === undefined && ready!.homographs.has(key)) {
      const label = ready!.homographs.choose(key, lower, raw, tags, i);
      if (label) {
        const own = READINGS[key]?.[label];
        if (own) return { ph: own[p!.gb ? 1 : 0], source: "lexicon" };
        const e = p!.lexicon.get(key);
        if (e !== null && typeof e !== "string") return { ph: pick(e, label), source: "lexicon" };
      }
    }
    // "The does and their fawns."
    if (key === "does" && /^(the|two|three|four|five|several|these|those|young|many)$/.test(lower[i - 1] ?? "") && raw[i] === "does") return { ph: p!.gb ? "dˈQz" : "dˈOz", source: "rule" };
    if (/^(WHO|ER|OR|US|IT)$/.test(w.text) && !w.styledCaps && lower[i - 1] === "the") return { ph: p!.spell(w.text), source: "rule" };
    // "IT staff" is the department; "IT was cold" is only loud.
    if (w.text === "IT" && !w.styledCaps && (/^NN/.test(tags[i + 1] ?? "") || /^(the|in|an|of)$/.test(lower[i - 1] ?? ""))) return { ph: p!.spell("IT"), source: "rule" };
    return p!.say(w, tags[i] ?? "NN", after);
  }
  function possessive(base: string): string {
    const z = base[base.length - 1];
    return base + ("ptkfθ".includes(z) ? "s" : "szʃʒʧʤ".includes(z) ? (p!.gb ? "ɪz" : "ᵻz") : "z");
  }

  return assemble(original, text, map, items, sounds);
}

/** A compound the dictionary (or you) know as one word: "mother-in-law", "x-ray". */
function whole_(group: Word[], text: string, p: Pronouncer, tag: string, next: Following, user: Map<string, string> | null): Sound | null {
  if (group.some((w) => w.letters || w.expanded || w.stutterOf)) return null;
  const s = text.slice(group[0].start, group[group.length - 1].end).replace(/[’‘]/g, "'");
  if (!s.includes("-")) return null;
  const hit = user?.get(s.toLowerCase());
  if (hit) return { ph: hit, source: "user" };
  if (user && group.some((w) => user.has(w.text.toLowerCase()))) return null;
  const key = plain(s).toLowerCase();
  const name = foreignWord(key, p.gb) ?? (/^\p{Lu}/u.test(s) ? nameSound(key, p.gb) : null);
  if (name) return { ph: name, source: "lexicon" };
  const candidates = [s, s.toLowerCase()];
  for (const c of candidates) if (p.lexicon.has(c) || stems(c)?.stems.some((x) => p.lexicon.has(x))) return p.say({ ...group[0], text: c }, tag, next);
  return null;
}

/** Join the sounds with the page's punctuation and spacing, and map everything back to the original text. */
function assemble(original: string, text: string, map: number[], items: readonly Item[], sounds: readonly Sound[]): PhonemizeResult {
  let out = "";
  const tokens: SpeechToken[] = [];
  let end = 0;
  let previous: Item | null = null;
  items.forEach((it, k) => {
    const s = sounds[k];
    const ph = kokoro(s.ph);
    const isWord = !isMark(it);
    // A space where the page has one, and between the words of a number.
    const gap = previous !== null && (it.start > end ? /\s/.test(text.slice(end, it.start)) || (isWord && !(it as Word).glued) : isWord && !isMark(previous) && !(it as Word).glued);
    if (ph && gap && out && !out.endsWith(" ")) out += " ";
    const last = tokens[tokens.length - 1];
    const start = map[it.start];
    const stop = it.end > it.start ? map[it.end - 1] + 1 : start;
    // Several spoken words for one written one ("$3.50") make one token.
    if (isWord && last?.isWord && last.start === start && last.end >= stop) {
      const gained = out.length > last.phonemeEnd ? out.slice(last.phonemeEnd) : "";
      last.phonemes += gained + ph;
      last.spoken += ((it as Word).glued ? "" : " ") + it.text;
      out += ph;
      last.phonemeEnd = out.length;
    } else {
      tokens.push({ start, end: stop, text: original.slice(start, stop), spoken: isWord ? it.text : "", phonemes: ph, phonemeStart: out.length, phonemeEnd: out.length + ph.length, isWord, source: s.source });
      out += ph;
    }
    if (ph || isWord) previous = it;
    end = Math.max(end, it.end);
  });
  return { phonemes: out.trim(), tokens };
}

export type { Mark, Word };
