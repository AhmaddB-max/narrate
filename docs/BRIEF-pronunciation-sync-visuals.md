# Brief: better pronunciation, true word-by-word sync, and a visual refresh

## Context
Narrate turns PDFs into audiobooks. Repo: `/home/claude/narrate`. Two runtimes share one React/TS UI:
- **iPhone app (main use)**: Capacitor 8.6.3 shell; native plugin `native/narrate-audio` (Swift) runs **Kokoro-82M via
  FluidAudio 0.18.5** (`KokoroAneManager`, Core ML / Neural Engine; G2P = NeMo text normalisation → Misaki lexicon →
  BART fallback). Native side owns generation, AAC clip cache, gapless AVAudioEngine playback, lock screen.
  Web side mirrors its events (`lib/tts/native/*`). Setup: `docs/IOS-SETUP.md`. The owner has built and run it.
- **Web/PWA** (https://ahmaddb-max.github.io/narrate/): kokoro-js 1.2.1 in a worker (espeak-ng phonemizer), continuous
  chunked MP3 playback (`lib/tts/kokoro/continuous.ts`, `mp3.ts`), controller in `lib/tts/controller.ts`.
- Word highlighting today is **estimated** (both providers declare `wordTiming = "estimated"`: words spread over the clip
  by character length). Reader UI: `components/reader/*`, styles/tokens in `app/globals.css`.

## The owner's three asks
1. **Mispronunciations**, e.g. "country" and other everyday words. Fix this properly.
2. **Better visuals** for the app.
3. **Real word-by-word sync**: the highlighted word must match the word the narrator is saying.

He explicitly asked to research GitHub (starting from https://github.com/sindresorhus/awesome and the relevant awesome
lists it links, e.g. speech/TTS, audio, iOS, ebooks/reading) for similar projects and borrow their best ideas.

## 1. Research first (keep notes; they go in the report with links)
Look at projects such as (verify each yourself; add better ones you find): Kokoro-FastAPI (word-level "captioned
speech" timestamps from the duration predictor, custom pronunciations), abogen (Kokoro audiobooks, pronunciation
fixes), audiblez, ebook2audiobook, kokoro-onnx, hexgrad/misaki (G2P, lexicons, homographs), the
`onnx-community/Kokoro-82M-v1.0-ONNX-timestamped` export (durations output), Readest / Foliate (reader UX + TTS
highlighting), Local Narrator (iOS audiobook reader on FluidAudio), FluidAudio's own Kokoro docs/issues
(pronunciation problems, word timings, custom lexicon/phoneme input). GitHub via `git clone` / WebFetch works; the
REST API may 403 from here. Hugging Face is blocked from this sandbox.

## 2. Pronunciation — find the real cause, then fix it at the cause
- Work out **why** "country" goes wrong on the iPhone path: read FluidAudio 0.18.5's G2P path (normaliser, lexicon
  lookup, BART fallback, any casing/punctuation/tokenisation quirks, what happens to words glued to punctuation or
  from PDF text like soft hyphens, ligatures "ﬁ", odd Unicode, small caps, line-break hyphenation). Also check
  Narrate's own text pipeline (`lib/text/*`, `lib/pdf/*`, native `TextTools.swift`) for things that mangle words
  before they reach the model. Check the web path (kokoro-js / espeak-ng) too; the phonemizer can run in Node here
  without the model, so you can actually test words.
- Fix the cause. Then add the defence the good projects use: a **pronunciation override dictionary** applied before
  synthesis (word → replacement spelling or phonemes, if FluidAudio/kokoro-js accept phoneme input — check), shipped
  with sensible defaults for words you found wrong, and **user-editable** in the app: e.g. select/tap a word →
  "Fix pronunciation" → type how it should sound, hear a preview, save (per device, applies to all books; cached clips
  containing that word are regenerated). Keep it simple and plain-language.
- Build a small regression list of tricky everyday words (country, read/lead/live/close homographs, numbers, dates,
  currency, abbreviations like "Dr.", "e.g.", Roman numerals, words with apostrophes/curly quotes) and test what you
  can here (web phonemizer; Narrate's own normalisation). List what can only be checked on the iPhone.

## 3. True word-by-word sync
- Get real per-word timings from the model's **duration predictor** instead of estimating:
  - Native: check whether FluidAudio's `synthesizeDetailed` (or another API) exposes token/phoneme durations or word
    timings; if not, find the cleanest supported way (read its source). Map durations → words (account for silence
    trimming, inserted pauses, chunk joins, playback rate) and send word start times with each sentence to the web
    side, which highlights by `progress.position`.
  - Web: use the timestamped Kokoro export or whatever kokoro-js exposes; same mapping through the continuous MP3
    chunks (`continuous.ts` offsets, encoder padding).
  - Where real timings are unavailable, fall back to the current estimate, but improve it (e.g. weight by syllables /
    phoneme counts, punctuation pauses) — the way the better projects do.
- Highlight: current word clearly visible, smooth, no flicker, follows auto-scroll; current sentence stays softly
  marked. Respect reduced motion.

## 4. Visual refresh
- Look at how the best reading/audiobook apps present this (Apple Books, Readest, Speechify, Voice Dream, Local
  Narrator, etc. — screenshots/READMEs on GitHub or the web) and the current Narrate screens (build the PWA and
  screenshot library, reader, player, settings in light and dark, desktop and iPhone-size, with Playwright).
- Load the frontend-design skill guidance (it's in `/mnt/skills/public/frontend-design/SKILL.md`) and follow it: write
  a short design plan first (palette, type, layout, the one memorable element), check it isn't a generic default, then
  build. Keep what works (paper/ink feel, accessibility, light/dark), keep it calm for long reading, make the player
  and the reading surface feel like a premium audiobook app on a phone (safe areas, thumb reach, large play control,
  lock-screen-like now-playing view is a nice touch). Don't break flows or tests; update test selectors if needed.
- Save before/after screenshots to `docs/screens/` (before-*.png, after-*.png) so the owner can see the change.

## Constraints
- Work only in `/home/claude/narrate`. **No git commands, no pushes.** Don't touch `ios/App/App.xcodeproj` signing
  settings (DEVELOPMENT_TEAM etc.).
- Swift can't be compiled here: keep native changes minimal and follow FluidAudio 0.18.5's real API from its source;
  list every compile risk. Don't change dependency versions unless essential (explain if you do).
- Must pass at the end: `npx tsc --noEmit -p .`, `npx eslint .`, `npm run build:pwa`, `npm run test:playback`,
  `npm run test:ios-web`, and `npm run build:ios` (refresh the committed iOS web bundle in `ios/App/App/public`).
- Plain, sentence-case UI copy.

## Report back
1. Research: projects looked at (links) and which idea you took from each.
2. Pronunciation: the root cause(s) you found (with evidence), the fix, the override feature, regression results.
3. Word sync: how timings are obtained on each path, fallback, evidence it lines up.
4. Visuals: the design plan, what changed, screenshot paths.
5. Every file changed; what only the iPhone can verify; compile risks.
