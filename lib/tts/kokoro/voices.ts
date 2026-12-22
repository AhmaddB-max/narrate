/**
 * The Kokoro voices worth narrating a book with, best first. Grades are the
 * model authors' own quality ratings; voices graded below C are left out.
 *
 * A voice is a table of 256-number style vectors, one row per input length: the first
 * half is what the voice sounds like (timbre), the second half how it moves (melody and
 * rhythm). An id like "af_heart^af_jessica*0.35" is a blend: af_heart's own timbre, with
 * 35 % of af_jessica's second half mixed into hers (see `voiceMix`).
 */
export interface KokoroVoice {
  /** Kokoro voice name, or a blend. Also part of the stored audio's key, so never reuse one for another sound. */
  id: string;
  name: string;
  accent: "American" | "British";
  gender: "Female" | "Male";
  grade: string;
  note: string;
}

export const KOKORO_VOICES: KokoroVoice[] = [
  { id: "af_heart", name: "Heart", accent: "American", gender: "Female", grade: "A", note: "Warm, expressive narrator" },
  // Not graded by the model's authors (it's Narrate's own blend); listed with the voice it is made from.
  { id: "af_heart^af_jessica*0.35", name: "Heart, livelier", accent: "American", gender: "Female", grade: "A-", note: "Heart with more melody in her voice" },
  { id: "af_bella", name: "Bella", accent: "American", gender: "Female", grade: "A-", note: "Bright and lively" },
  { id: "af_nicole", name: "Nicole", accent: "American", gender: "Female", grade: "B-", note: "Soft and intimate" },
  { id: "bf_emma", name: "Emma", accent: "British", gender: "Female", grade: "B-", note: "Clear, composed" },
  { id: "am_michael", name: "Michael", accent: "American", gender: "Male", grade: "C+", note: "Steady and calm" },
  { id: "am_fenrir", name: "Fenrir", accent: "American", gender: "Male", grade: "C+", note: "Deeper, confident" },
  { id: "am_puck", name: "Puck", accent: "American", gender: "Male", grade: "C+", note: "Lighter, upbeat" },
  { id: "bm_george", name: "George", accent: "British", gender: "Male", grade: "C", note: "Classic British reader" },
  { id: "bm_fable", name: "Fable", accent: "British", gender: "Male", grade: "C", note: "Storyteller" },
];

export const DEFAULT_KOKORO_VOICE = "af_heart";

/** What to load for a voice id: the voice itself, and for a blend whose melody to mix in and how much. */
export function voiceMix(id: string): { base: string; melody?: { from: string; share: number } } {
  const m = /^([a-z]{2}_[a-z]+)\^([a-z]{2}_[a-z]+)\*(0?\.\d+|1)$/.exec(id);
  return m ? { base: m[1], melody: { from: m[2], share: Number(m[3]) } } : { base: id };
}

/** Numbers per style vector, and where its melody half starts. */
export const STYLE_SIZE = 256;
const MELODY_FROM = 128;

/** Mix `share` of another voice's melody half into a voice's style table (or into some of its rows). */
export function blendMelody(own: Float32Array, other: Float32Array, share: number): Float32Array {
  const out = own.slice();
  for (let i = 0; i < out.length; i++) if (i % STYLE_SIZE >= MELODY_FROM) out[i] = (1 - share) * own[i] + share * other[i];
  return out;
}
