/**
 * Word timings: which word the narrator is saying at each moment.
 *
 * Kokoro decides how long every phoneme lasts before it makes any sound (its
 * "duration predictor"; one frame = 600 samples = 25 ms at 24 kHz). Both
 * runtimes hand those frame counts over with each sentence's audio:
 *   - iPhone app: FluidAudio's `KokoroAneSynthesisResult.predictedDurations`
 *     (+ `inputIds`), saved next to each stored clip.
 *   - Browser: the timestamped Kokoro export returns `durations` next to the
 *     waveform; the voice worker passes them on (./kokoro/speak-passage.ts).
 * Kokoro-FastAPI and hexgrad's own pipeline (`KPipeline.join_timestamps`) turn
 * the same numbers into word timestamps; this does the same, then lines the
 * phoneme words up with the words on the page. Audio made from Narrate's own
 * phonemes needs no guessing for that: `tokenTimes` in ./speech-plan.ts counts
 * them off. The alignment here (small dynamic programming, for words that were
 * merged or split, "1990" → "nineteen ninety") is the fallback when they don't
 * add up.
 *
 * When a clip has no durations (made before this existed, or a voice that
 * doesn't report them), timings are estimated from how long each word should
 * take to say (its likely phoneme count) plus pauses at punctuation, which is
 * much closer than spreading the sentence evenly by characters.
 */

/** Token ids, as in Kokoro v1.0's config.json `vocab` (the same for kokoro-js and FluidAudio's English chain). */
const VOCAB_CHARS = ";:,.!?—…\"()“” \u0303ʣʥʦʨᵝꭧAIOQSTWYᵊabcdefhijklmnopqrstuvwxyzɑɐɒæβɔɕçɖðʤəɚɛɜɟɡɥɨɪʝɯɰŋɳɲɴøɸθœɹɾɻʁɽʂʃʈʧʊʋʌɣɤχʎʒʔˈˌːʰʲ↓→↗↘ᵻ";
const VOCAB_IDS = [
  1, 2, 3, 4, 5, 6, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 31, 33, 35, 36, 39, 41, 42, 43, 44, 45, 46, 47, 48,
  50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71, 72, 75, 76, 77, 78, 80, 81, 82, 83, 85, 86,
  87, 90, 92, 99, 101, 102, 103, 110, 111, 112, 113, 114, 115, 116, 118, 119, 120, 123, 125, 126, 128, 129, 130, 131, 132, 133, 135,
  136, 138, 139, 140, 142, 143, 147, 148, 156, 157, 158, 162, 164, 169, 171, 172, 173, 177,
];
const VOCAB: Record<number, string> = {};
const TOKEN_OF = new Map<string, number>();
[...VOCAB_CHARS].forEach((c, i) => {
  VOCAB[VOCAB_IDS[i]] = c;
  TOKEN_OF.set(c, VOCAB_IDS[i]);
});
/** Phoneme string → token ids (unknown characters are dropped, as Kokoro does). */
export function encodePhonemes(phonemes: string): number[] {
  const out: number[] = [];
  for (const c of phonemes) {
    const id = TOKEN_OF.get(c);
    if (id !== undefined) out.push(id);
  }
  return out;
}

const BOUNDARY = 0; // BOS / EOS ("$")
const SPACE = 16;
const isPunct = (id: number) => id >= 1 && id <= 15;
const isStress = (c: string | undefined) => c === "ˈ" || c === "ˌ" || c === "ː";

/** One synthesized pass: its token ids and frame durations, placed in the stored clip. */
export interface TimingPart {
  /** Sample (in the stored clip) where this pass's first frame lands; negative when the start was trimmed. */
  at: number;
  /** Samples per duration frame (600 for Kokoro; measured from the audio when possible). */
  spf: number;
  ids: number[];
  dur: number[];
}

/** What a runtime stores with each sentence's audio. */
export interface ClipTiming {
  v: 1;
  /** Sample rate of the stored clip. */
  sr: number;
  /** Empty when the voice gave no durations (word times are then estimated). */
  parts: TimingPart[];
  /** Samples of sound before it was compressed; the stored clip is a little longer. */
  length?: number;
  /** Near-silent samples at the start and end of that sound (taken off the pause around the clip). */
  lead?: number;
  tail?: number;
}

/** A word as the narrator said it: its phonemes and when (seconds into the clip). */
export interface PhonemeWord {
  phonemes: string;
  /** Phoneme count (stress marks and punctuation not counted). */
  size: number;
  start: number;
  end: number;
}

export function isClipTiming(x: unknown): x is ClipTiming {
  const t = x as ClipTiming | null;
  return (
    !!t &&
    t.v === 1 &&
    typeof t.sr === "number" &&
    Array.isArray(t.parts) &&
    t.parts.every((p) => Array.isArray(p.ids) && Array.isArray(p.dur) && p.ids.length === p.dur.length && p.ids.length > 0)
  );
}

/** Kokoro's frames → the words it spoke, with start/end times in seconds. */
export function phonemeWords(timing: ClipTiming): PhonemeWord[] {
  const out: PhonemeWord[] = [];
  for (const part of timing.parts) {
    let frame = 0;
    let cur: { phonemes: string; size: number; start: number; end: number } | null = null;
    const time = (f: number) => (part.at + f * part.spf) / timing.sr;
    const flush = () => {
      if (cur && cur.size > 0) out.push(cur);
      cur = null;
    };
    for (let i = 0; i < part.ids.length; i++) {
      const id = part.ids[i];
      const d = Math.max(0, part.dur[i] || 0);
      if (id === BOUNDARY || id === SPACE) {
        flush();
      } else if (isPunct(id)) {
        // Punctuation is a pause, not part of the word; it closes the word before it.
        if (cur) (cur as { end: number }).end = time(frame);
        flush();
      } else {
        const c = VOCAB[id] ?? "?";
        if (!cur) cur = { phonemes: "", size: 0, start: time(frame), end: time(frame + d) };
        cur.phonemes += c;
        if (!isStress(c)) cur.size++;
        cur.end = time(frame + d);
      }
      frame += d;
    }
    flush();
  }
  return out;
}

// ── Words on the page ──────────────────────────────────────────────────────

/** A word of the sentence as displayed, with what is actually spoken for it. */
export interface SpeechWord {
  /** Character range in the displayed sentence. */
  start: number;
  end: number;
  /** What the narrator says for it ("" for a lone dash or symbol that isn't read). */
  spoken: string;
}

export interface WordTime {
  /** Character range in the displayed sentence. */
  start: number;
  end: number;
  /** Seconds into the clip (at 1×). */
  t0: number;
  t1: number;
}

const ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];

/** Roughly how a number is read aloud (only used to estimate its length). */
function numberWords(digits: string): string {
  const n = Number(digits.replace(/,/g, ""));
  if (!Number.isFinite(n)) return digits.split("").map((d) => ONES[Number(d)] ?? "").join(" ");
  if (/^(1[1-9]|20)\d\d$/.test(digits)) return `${numberWords(digits.slice(0, 2))} ${numberWords(digits.slice(2))}`; // years
  const say = (x: number): string => {
    if (x < 20) return ONES[x];
    if (x < 100) return TENS[Math.floor(x / 10)] + (x % 10 ? " " + ONES[x % 10] : "");
    if (x < 1000) return ONES[Math.floor(x / 100)] + " hundred" + (x % 100 ? " " + say(x % 100) : "");
    if (x < 1e6) return say(Math.floor(x / 1000)) + " thousand" + (x % 1000 ? " " + say(x % 1000) : "");
    if (x < 1e9) return say(Math.floor(x / 1e6)) + " million" + (x % 1e6 ? " " + say(x % 1e6) : "");
    return digits.split("").map((d) => ONES[Number(d)] ?? "").join(" ");
  };
  return say(Math.floor(n));
}

const SYMBOL_WORDS: Record<string, string> = { "%": "percent", "&": "and", "+": "plus", "@": "at", $: "dollars", "£": "pounds", "€": "euros", "=": "equals", "#": "number" };

/** Expected phoneme count and spoken word count for a piece of spoken text. */
export function speechSize(spoken: string): { size: number; words: number } {
  let size = 0;
  let words = 0;
  const expanded = spoken
    .replace(/\d[\d,]*(?:\.\d+)?/g, (m) => {
      const [int, frac] = m.split(".");
      return ` ${numberWords(int)}${frac ? " point " + frac.split("").map((d) => ONES[Number(d)]).join(" ") : ""} `;
    })
    .replace(/[%&+@$£€=#]/g, (m) => ` ${SYMBOL_WORDS[m]} `);
  for (const raw of expanded.split(/[\s\-–—/]+/)) {
    const w = raw.replace(/[^\p{L}']/gu, "");
    if (!w) continue;
    words++;
    if (/^\p{Lu}{2,5}s?$/u.test(w)) {
      size += w.length * 2; // read as letters: "FBI"
      continue;
    }
    const letters = w.replace(/'/g, "").toLowerCase();
    // Digraphs and silent letters make words shorter in sound than in spelling.
    const digraphs = (letters.match(/th|sh|ch|ph|ng|ck|ee|oo|ea|ou|ai|ay|oa|ie|qu|wh|gh/g) ?? []).length;
    const silentE = /[^aeiou]e$/.test(letters) && letters.length > 3 ? 1 : 0;
    size += Math.max(1, letters.length - digraphs - silentE);
  }
  return { size, words };
}

/** Rough sounds a word's first letter can start with (for anchoring the alignment). */
const FIRST: Record<string, string> = {
  b: "b", c: "ksʧʃ", d: "dʤ", f: "f", g: "ɡʤʒ", h: "h", j: "ʤjh", k: "kn", l: "l", m: "m", n: "n", p: "pf", q: "k",
  r: "ɹ", s: "szʃ", t: "tθðʧ", v: "v", w: "wɹh", x: "zkɛ", z: "z",
};
const VOWEL_SOUNDS = "aeiouAIOQWYæɑɐɒɔəɚɛɜɪʊʌᵻᵊjw";

function firstSoundCost(spoken: string, phonemes: string): number {
  const letter = spoken.match(/\p{L}|\d/u)?.[0]?.toLowerCase();
  const sound = [...phonemes].find((c) => !isStress(c));
  if (!letter || !sound) return 0;
  if (/\d/.test(letter)) return 0;
  if ("aeiouy".includes(letter)) return VOWEL_SOUNDS.includes(sound) || (letter === "y" && sound === "j") || (letter === "u" && sound === "j") ? 0 : 0.8;
  const options = FIRST[letter];
  if (!options) return 0;
  return options.includes(sound) ? 0 : 1.2;
}

/**
 * Line up the words on the page with the words Kokoro spoke.
 *
 * Monotonic alignment by dynamic programming. Each step pairs 0–3 page words
 * with 0–3 spoken words; the cost compares how many phonemes the page words
 * should have with how many were spoken, plus a check that the first sounds
 * agree, plus a small charge for anything other than one-to-one.
 */
export function alignWords(words: SpeechWord[], spoken: PhonemeWord[]): WordTime[] | null {
  const n = words.length;
  const m = spoken.length;
  if (n === 0 || m === 0) return null;
  const est = words.map((w) => speechSize(w.spoken));
  const INF = 1e9;
  const cost: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(INF));
  const back: Array<Array<[number, number] | null>> = Array.from({ length: n + 1 }, () => new Array<[number, number] | null>(m + 1).fill(null));
  cost[0][0] = 0;
  const MAX = 3;
  for (let i = 0; i <= n; i++) {
    for (let j = 0; j <= m; j++) {
      const base = cost[i][j];
      if (base >= INF) continue;
      for (let a = 0; a <= MAX && i + a <= n; a++) {
        for (let b = 0; b <= MAX && j + b <= m; b++) {
          if (a === 0 && b === 0) continue;
          let c: number;
          let wSize = 0;
          let wWords = 0;
          for (let k = i; k < i + a; k++) {
            wSize += est[k].size;
            wWords += est[k].words;
          }
          let gSize = 0;
          for (let k = j; k < j + b; k++) gSize += spoken[k].size;
          if (b === 0) {
            // Page words with nothing spoken: fine for silent symbols, costly otherwise.
            c = wSize === 0 ? 0 : 3 + wSize;
          } else if (a === 0) {
            // Spoken words with no page word (an inserted "and", "dollars"…).
            c = 2.5 + gSize * 0.4;
          } else {
            const diff = wSize - gSize;
            c = (diff * diff) / (wSize + gSize + 2);
            c += firstSoundCost(words[i].spoken, spoken[j].phonemes);
            if (a > 1 || b > 1) c += 0.7 * (a - 1 + b - 1);
            // Splits that match the expected number of spoken words are natural ("1990" → two words).
            if (b > 1 && wWords >= b) c -= 0.5 * (b - 1);
          }
          const total = base + c;
          if (total < cost[i + a][j + b]) {
            cost[i + a][j + b] = total;
            back[i + a][j + b] = [a, b];
          }
        }
      }
    }
  }
  if (cost[n][m] >= INF) return null;
  // Walk back and assign times.
  const steps: Array<{ i: number; a: number; j: number; b: number }> = [];
  let i = n;
  let j = m;
  while (i > 0 || j > 0) {
    const s = back[i][j];
    if (!s) return null;
    const [a, b] = s;
    i -= a;
    j -= b;
    steps.push({ i, a, j, b });
  }
  steps.reverse();
  const out: WordTime[] = [];
  let lastEnd = spoken[0].start;
  for (const s of steps) {
    if (s.a === 0) {
      if (s.b > 0) lastEnd = spoken[s.j + s.b - 1].end;
      continue;
    }
    if (s.b === 0) {
      for (let k = s.i; k < s.i + s.a; k++) out.push({ start: words[k].start, end: words[k].end, t0: lastEnd, t1: lastEnd });
      continue;
    }
    const t0 = spoken[s.j].start;
    const t1 = spoken[s.j + s.b - 1].end;
    // Several page words in one spoken word: share its time by expected length.
    const sizes = Array.from({ length: s.a }, (_, k) => Math.max(1, est[s.i + k].size));
    const total = sizes.reduce((x, y) => x + y, 0);
    let t = t0;
    for (let k = 0; k < s.a; k++) {
      const d = ((t1 - t0) * sizes[k]) / total;
      out.push({ start: words[s.i + k].start, end: words[s.i + k].end, t0: t, t1: t + d });
      t += d;
    }
    lastEnd = t1;
  }
  return out;
}

/** Pause weights (in phoneme-equivalents) after punctuation, for the estimate. */
function pauseAfter(display: string): number {
  if (/[.!?…]["'”’)\]]*$/.test(display)) return 5;
  if (/[;:—–]["'”’)\]]*$/.test(display)) return 3.5;
  if (/[,]["'”’)\]]*$/.test(display)) return 2.5;
  return 0.6; // the gap between words
}

/**
 * No durations: spread the clip's speech over the words by how long each
 * should take to say (phoneme estimate), with pauses after punctuation.
 */
export function estimateWords(display: string, words: SpeechWord[], speechSeconds: number, lead = 0.05): WordTime[] {
  if (!words.length || !(speechSeconds > 0)) return [];
  const weights = words.map((w) => speechSize(w.spoken).size);
  // What follows each word up to the next one (its punctuation) decides the pause.
  const pauses = words.map((w, k) => (k === words.length - 1 ? 0 : pauseAfter(display.slice(w.start, words[k + 1].start).trimEnd())));
  const total = weights.reduce((x, y) => x + y, 0) + pauses.reduce((x, y) => x + y, 0);
  const usable = Math.max(0.05, speechSeconds - lead * 2);
  const unit = total > 0 ? usable / total : 0;
  const out: WordTime[] = [];
  let t = lead;
  words.forEach((w, k) => {
    const d = weights[k] * unit;
    out.push({ start: w.start, end: w.end, t0: t, t1: t + d });
    t += d + pauses[k] * unit;
  });
  return out;
}

/** Real timings when the clip has them, else the estimate. */
export function wordTimes(display: string, words: SpeechWord[], timing: ClipTiming | null | undefined, speechSeconds: number): { times: WordTime[]; real: boolean } {
  if (timing && isClipTiming(timing)) {
    const aligned = alignWords(words, phonemeWords(timing));
    if (aligned && aligned.length) return { times: aligned, real: true };
  }
  return { times: estimateWords(display, words, speechSeconds), real: false };
}

/**
 * The word to show at `t` seconds into the clip. Switches a little before the
 * word starts (the eye is slower than the ear) and keeps the last word lit
 * through short pauses, so the highlight never flickers off between words.
 */
export function wordAt(times: WordTime[], t: number, anticipate = 0.06): number {
  if (!times.length) return -1;
  const x = t + anticipate;
  // Binary search for the last word that has started.
  let lo = 0;
  let hi = times.length - 1;
  if (x < times[0].t0) return -1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (times[mid].t0 <= x) lo = mid;
    else hi = mid - 1;
  }
  // Skip words that take no time (silent symbols) so they never flash.
  while (lo > 0 && times[lo].t1 - times[lo].t0 <= 0) lo--;
  return lo;
}

/**
 * When (seconds into the clip) `wordAt` will next give a different answer:
 * the next word that takes time starts (less the same anticipation). Lets the
 * player wake up once per word instead of on every screen refresh.
 * `null` when no other word follows.
 */
export function nextWordChange(times: WordTime[], t: number, anticipate = 0.06): number | null {
  const x = t + anticipate;
  // Binary search for the first word that hasn't started yet.
  let lo = 0;
  let hi = times.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid].t0 <= x) lo = mid + 1;
    else hi = mid;
  }
  for (let k = lo; k < times.length; k++) {
    // Words that take no time never show (wordAt skips back over them), except the very first.
    if (k === 0 || times[k].t1 - times[k].t0 > 0) return times[k].t0 - anticipate;
  }
  return null;
}
