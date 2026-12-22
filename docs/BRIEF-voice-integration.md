# Brief: put the new voice into the app (swarm, phase 2)

Read docs/BRIEF-human-voice.md and /home/claude/lab/README.md for background. Decisions are made; build them.

## Decisions
- ONE front end everywhere: `lib/tts/speech-plan.ts` (`BookSpeech`, `tokenTimes`) on top of `lib/text/speech` (phonemes) and
  `lib/tts/passages.ts` (passages, pauses, splitting). espeak, FluidAudio's own G2P, `lib/text/pronounce` respellings and
  dictionary tokens are no longer used for Kokoro voices. (Device/cloud voices, which take text, keep `speakable`.)
- Passages capped at 15 s; default voice stays af_heart. Vocoder stays float16 because of the cap.
- New extra voice "Heart, livelier" = af_heart's timbre half with 35 % of af_jessica's prosody half in the other half of the
  256-value style vector. Exact recipe: how set C was made in /home/claude/lab/prosody. Offered in the voice list, not default.
- British voices use accent "gb" (automatic from the voice id).

## Shared files: owned by the coordinator, don't edit (ask via your report if something is missing)
lib/tts/speech-plan.ts, lib/tts/passages.ts, lib/text/speech/**, package.json scripts, scripts/voice-exam/**

## W. WEB integrator owns
lib/tts/kokoro/**, lib/tts/controller.ts, lib/tts/timing.ts, lib/tts/types.ts, components/**, lib/store/**,
lib/text/pronounce/** (trim what nothing uses any more, carefully), test/**, scripts/e2e-playback.mjs, scripts/test-speech.ts,
README.md, docs/screens. You also own the voice list (voices.ts) and the reader UI.
## N. NATIVE integrator owns
native/narrate-audio/**, lib/tts/native/**, scripts/e2e-native-mock.mjs, docs/IOS-SETUP.md. For anything you need in the
controller, define it as a method on the native driver and tell W's side by keeping the driver's current public methods
compatible; if a controller change is unavoidable, make it minimal, in one place, and list it.
Both run at the same time in one tree: re-read a file right before editing, touch only your own, and don't "fix" type errors in
the other's files. Use separate output folders when building/testing if the scripts allow; if port or folder clashes make a
test flaky, wait and re-run rather than change the other's work.

## Must hold (both)
- Sound starts as fast as now after play/seek (starter passage); seeking to any sentence works; pause/speed/skip, auto-save,
  "Save whole book", burst-then-rest energy policy, recovery watchdog, offline, progress saving: all as before.
- One passage yields several sentence clips. Never generate the same passage twice at once. Store regular clips per sentence
  under the passage-based key with lead/tail and timing; starter audio stays in memory. Old clips keyed by text are
  obsolete: remove a book's old audio once its new audio exists or when the book is next opened (don't leave gigabytes
  behind), and say in the UI only what matters ("Improved narration: this book's audio is being made again").
- Pauses via `gapMs(book.pauseAfter(i), clip, next, overhead)`; measure your codec's real padding (MP3 for web, AAC for native).
- Word highlighting uses `tokenTimes` (exact), falling back to timing.ts.
- "Fix pronunciation" and its preview go through the new engine (Override = {word, say}); only affected passages are remade.
- If splitting a passage fails or the model gives no durations: speak that passage's sentences one by one. Never skip text.
- Phonemizing must not freeze the page: use BookSpeech's sections; prepare around the listener first.
- Passing at the end: tsc, eslint, build:pwa, test:playback, test:ios-web, test:speech, test:power, test:text, test:g2p,
  test:passages, test:plan, build:ios.
- No git commands in the repo, no pushes, no Xcode signing changes, no dependency version changes.
- Verify with the REAL voice in the lab where you can, and say plainly what only a real device can confirm.
