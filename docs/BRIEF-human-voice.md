# Brief: human-accurate pronunciation and natural tonality (swarm)

Owner's words: "swarm my application and make the pronunciation be as accurate as a human and also the tonality be
immaculate. Use any GitHub lists that you think have similar projects and emulate their solutions."

Read `/home/claude/lab/README.md` first: the REAL Kokoro voice and a speech recogniser run in this sandbox. Judge by real
audio and real numbers, not by reading code. App repo: `/home/claude/narrate` (see README.md and earlier docs/BRIEF-*.md).

## Facts already established
- Two different front ends turn text into sounds today: web = kokoro-js + espeak; iPhone/Mac app = FluidAudio 0.18.5's
  own lexicon + BART guesser. Narrate patches both through `lib/text/pronounce/*` (respellings, dictionary tokens).
- FluidAudio 0.18.5 has `synthesizeFromPhonemesDetailed(...)` (check its exact signature at tag v0.18.5), and kokoro-js
  accepts token ids (`generate_from_ids`). So ONE phonemizer written in TypeScript can drive every platform.
- The app synthesizes ONE SENTENCE AT A TIME and glues clips with fixed pauses. Kokoro picks its style vector by token
  count and plans intonation only within the input, so isolated short sentences are a prime suspect for flat, samey,
  "list-reading" delivery.
- Kokoro phoneme set: misaki's (see misaki/EN_PHONES.md); max 510 tokens per pass.

## Target architecture
text -> `lib/text/speech/` (shared TS: normalise, tag, look up, disambiguate, phonemes) -> passages (prosody-aware groups of
sentences) -> phonemes to the model on every platform -> durations split audio back into sentences and words.

## Roles (stay inside your files)
A. PHONEMIZER  owns `lib/text/speech/**` (new) and `scripts/build-lexicon.mjs`. Must not touch other app files.
B. PROSODY     owns `/home/claude/lab/prosody/**` and `lib/tts/passages.ts` + `scripts/test-passages.ts` (new).
C. MODEL SCOUT owns `/home/claude/lab/models/REPORT.md`. Read-only on the app.
D. EXAMINER    owns `/home/claude/lab/exam/**` and `scripts/voice-exam/**` (new). Read-only on the rest. Independent of A:
   A must not look at D's held-out test sentences, and D must not tune them to suit A.
Integration into engine/controller/Swift happens AFTER your reports, by someone else: give exact interfaces.

## Everyone
No git commands in the app repo, no pushes, no changes to dependency versions or Xcode signing. Check licences of any data
that would ship (note GPL/ShareAlike explicitly). Anything shipped must work offline and stay small (aim: under 2 MB gzipped
for all pronunciation data; it's a phone app). Credit projects with links. Be honest about what you did not verify: nobody
here can listen, so say "measured" and give the measure, never "sounds great".
