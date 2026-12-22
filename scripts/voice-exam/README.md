# Voice exam

Scores how close a phonemizer (text → the sounds Kokoro is given) is to a careful human reader.
Nothing here ships in the app. The questions and answers are held out: they live outside the repo
(in the voice lab, `/home/claude/lab/exam/exam.jsonl`). Don't tune an engine by reading them.

    npx tsx scripts/voice-exam/run.ts --exam /home/claude/lab/exam/exam.jsonl --adapter <name or file>

| option | what it does |
|---|---|
| `--adapter web` | today's browser path: Narrate's text preparation + kokoro-js/espeak-ng |
| `--adapter fluidaudio` | today's iPhone/Mac path, re-created (see the notes in the file for what it needs) |
| `--adapter misaki` | reference: Kokoro's own front end (needs the voice lab) |
| `--adapter ./my-engine.ts` | anything else, see below |
| `--errors 20` | also list up to 20 mistakes per category |
| `--only numbers,money` | some categories only |
| `--out new.json` | keep every answer; `--against old.json` then adds a "before%" column |
| `--clean` | run the PDF importer's paragraph clean-up first |

## Scoring a new engine

Write a small module and pass its path:

```ts
import { phonemesFor } from "../../lib/text/speech"; // whatever the engine exports
export const name = "new engine";
export async function phonemize(text: string) {
  const r = await phonemesFor(text);
  // phonemes: Misaki alphabet (espeak IPA works too). tokens are optional; offsets count characters of `text`.
  return { phonemes: r.phonemes, tokens: r.tokens.map((t) => ({ start: t.start, end: t.end, phonemes: t.phonemes })) };
}
```

Write a word the engine can't know as `⟦word⟧` to have it counted as "guessed".

## How answers are judged

The target is taken from the tokens when they cover it exactly; otherwise it is found by lining the
engine's sounds up with the rest of the sentence. The best match among all accepted pronunciations counts.

- **exact**: nobody would hear a difference. Treated as the same: cot/caught (ɑ, ɔ); ə, ɪ, ʌ, ʊ in unstressed syllables;
  final i/ɪ; flapped t (ɾ, T, t, d); syllabic l/n/m with or without ə; vowels before r that most Americans merge
  (merry/marry, near); n(y)ew; hw/w; schwa dropped before r, l, n, m (fam(i)ly); "ear" with a glide; secondary stress marks.
- **minor**: small and fine to most ears: a fuller or weaker unstressed vowel, ʒ/ʤ in "garage", "thee" for "the",
  the letter name for "a", a soft s/z next to a voiced sound.
- **stress**: right sounds, main stress on the wrong syllable.
- **wrong**: another vowel, consonant or syllable count. "other*" is the part that is a real reading of the spelling, but not here
  (he *read* said "reed").
- **guessed**: the app would ask FluidAudio's small neural guesser, which can't run here. Neither right nor wrong; left out of right%.

right% = (exact + minor) / everything except guessed.
