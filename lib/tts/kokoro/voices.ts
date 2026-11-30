/**
 * The Kokoro voices worth narrating a book with, best first. Grades are the
 * model authors' own quality ratings; the C-grade and lower voices are left out.
 */
export interface KokoroVoice {
  id: string;
  name: string;
  accent: "American" | "British";
  gender: "Female" | "Male";
  grade: string;
  note: string;
}

export const KOKORO_VOICES: KokoroVoice[] = [
  { id: "af_heart", name: "Heart", accent: "American", gender: "Female", grade: "A", note: "Warm, expressive narrator" },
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
