/** Shared types of the text-to-phonemes engine (see ./index.ts). */

/** American or British pronunciation. */
export type Accent = "us" | "gb";

/** Where a word's sounds came from; handy for tests, diagnostics and "check this name" lists. */
export type PhonemeSource =
  | "user" // your own pronunciation
  | "lexicon" // the dictionary (including -s/-ed/-ing endings and compounds)
  | "rule" // letters, numbers' special cases, stutters, interjections
  | "model" // the letter-to-sound model guessed it
  | "punct"
  | "silent"; // on the page but not read (footnote marks, bullets)

export interface SpeechToken {
  /** Character range in the ORIGINAL text, [start, end). */
  start: number;
  end: number;
  /** The original text of that range. */
  text: string;
  /** What is read, in words ("three dollars and fifty cents" for "$3.50"). */
  spoken: string;
  /** This token's phonemes ("" when silent). */
  phonemes: string;
  /** Range of those phonemes in the sentence's phoneme string, [phonemeStart, phonemeEnd). */
  phonemeStart: number;
  phonemeEnd: number;
  isWord: boolean;
  source: PhonemeSource;
}

export interface PhonemizeResult {
  /** Kokoro/misaki phonemes, ready for the model's vocabulary. */
  phonemes: string;
  tokens: SpeechToken[];
}

/** A pronunciation override: `say` is a respelling ("kun-tree"), other words ("red"), or exact phonemes in slashes ("/kˈʌntɹi/"). */
export interface Override {
  word: string;
  say: string;
}

export interface PhonemizeOptions {
  /** Default "us". Load its dictionary first with loadSpeech(accent). */
  accent?: Accent;
  overrides?: readonly Override[];
  /** The text is a title or heading (a lone "IV" is a number, ALL CAPS is only styling). */
  heading?: boolean;
}

/** One word to pronounce, after normalisation. */
export interface Word {
  /** Spelling used for look-up. */
  text: string;
  /** Range in the cleaned text. */
  start: number;
  end: number;
  /** Written without a space before it (hyphenated compounds, "$" + "5"). */
  glued: boolean;
  /** Exact phonemes, when already decided. */
  ph?: string;
  /** Forced part-of-speech tag. */
  tag?: string;
  /** Read as separate letters. */
  letters?: boolean;
  /** In capitals only because the whole line is (a heading). */
  styledCaps?: boolean;
  /** The false start of a stutter: the word being attempted ("w-" of "w-what"). */
  stutterOf?: string;
  /** Built from digits or symbols, so not a dictionary word on the page. */
  expanded?: boolean;
}

export interface Mark {
  /** Kokoro punctuation, "" for a silent mark. */
  punct: string;
  start: number;
  end: number;
  glued: boolean;
}

export type Item = Word | Mark;
export const isMark = (x: Item): x is Mark => "punct" in x;
