# Narrate

Narrate turns any PDF into an audiobook you can read along with. Drop in a book or paper and Narrate removes the parts a narrator would skip: page numbers, running headers, footnotes, citations, the contents page and the index. It then reads the text aloud in the most natural voice available and highlights each sentence as it's spoken. Select any passage to have it explained in one of seven styles.

Everything runs in your browser. PDFs are parsed on your device and stored in IndexedDB. The only server calls are the optional cloud voices and explanations.

## Quick start

```bash
npm install          # also copies the pdf.js worker, fonts and CMaps into /public
cp .env.example .env.local   # optional: add API keys
npm run dev          # http://localhost:3000
```

Requires Node 20.9+ (Next.js 16). For production: `npm run build && npm start`.

**On your phone:** run `npm run phone` on your computer. It builds Narrate, serves it on your local network and prints a URL with a QR code. Scan the code with a phone on the same Wi‑Fi. If macOS asks whether Node may accept incoming connections, click Allow. Books are stored per browser, so the phone has its own library: add PDFs on the phone itself through the Files app.

Two sample PDFs live in `samples/`. One is a short book with running heads, footnotes, citations, a table, notes, references and an index. The other is a two-column paper. Drop either one in to see the cleaning at work.

With no keys configured, Narrate is fully usable. It narrates with your device's voices, and "Concise summary" works offline.

## Ways to run it

| | Where | Voice | Explanations | Offline | Sync |
| --- | --- | --- | --- | --- | --- |
| **Offline app** (`npm run build:pwa`) | Any static host, e.g. GitHub Pages; install it from the browser's "Add to Home Screen" | **Natural narrator**: the open-source Kokoro-82M model running on the device | "Ask Claude" link or offline summary | Yes, fully | No |
| **Claude-hosted page** (`npm run build:hosted`) | A private claude.ai link | Device voices, or Claude voices on desktop Chrome/Edge | Built in (Claude) | Needs a connection to open | Yes, across devices |
| **Next.js server** (`npm run dev` / `start`) | Your own computer or server | Natural narrator, device voices, OpenAI, ElevenLabs | Anthropic/OpenAI with your keys | No | No |
| **iPhone app** (`ios/`, built from Xcode) | Your own iPhone, installed with a free Apple ID ([docs/IOS-SETUP.md](docs/IOS-SETUP.md)) | **Natural narrator, native**: Kokoro-82M on the Neural Engine via Core ML, plays with the screen locked | "Ask Claude" link or offline summary | Yes, fully | No |

### The natural narrator (free, on-device)

Narrate runs [Kokoro-82M](https://github.com/hexgrad/kokoro) (Apache-2.0) in a Web Worker through Transformers.js, the way `kokoro-js` does. It uses WebGPU where available (fp32, ~330 MB one-time download) and otherwise WebAssembly (q8, ~95 MB). After the first download the model lives in the browser's storage and needs no network.

- **How it knows what to say.** Narrate turns text into sounds itself (`lib/text/speech`): numbers, dates and abbreviations are written out, words are looked up in a dictionary, words with two readings ("read", "live") are decided from the sentence, and unknown names go through a small letter-to-sound model. The website, the iPhone and the Mac all use it.
- **How it gets its melody.** The voice only plans intonation within the text it is given in one go, so sentences are spoken in *passages* of two to five (up to 15 seconds, `lib/tts/passages.ts`), then cut apart in the silences between them using the voice's own timing of every sound. If a passage can't be cut, its sentences are spoken one by one. Pauses after sentences, paragraphs and titles follow a human narrator's.
- Each passage is generated **once**, compressed to one MP3 per sentence (64 kbps), and stored in IndexedDB under `book | voice | passage.n`. Replays, rewinds and speed changes never regenerate anything: speed is applied at playback with pitch preserved. When you jump to a sentence that isn't ready, a short starter passage is made first so sound begins quickly. Audio from versions before passages is removed when its book is opened, and made again.
- While you listen, narration is generated ahead in bursts: up to about four minutes of listening, then nothing until less than a minute and a half is left, so the chip rests most of the time. The rest of the book is saved in the background **only while the device is charging** by default (Settings → Voice → "Save the whole book in the background": Only while charging / Always / Never); the cloud icon in the reader shows it and has **Save now anyway**. Generation backs off when it gets much slower than usual (a warm or busy device). Settings → Voice → Copy diagnostics includes energy counters (seconds of generation per minute of listening, model reloads, the buffer, battery). See `lib/tts/power-policy.ts`; `npm run test:power` checks the rules.
- Rough storage: ~30 MB per hour of narration.
- Voices: Heart (A) and Bella (A−) are the best; male voices top out at C+ in Kokoro's own grading. "Heart, livelier" is Narrate's own blend: Heart's voice with 35 % of another voice's melody (`lib/tts/kokoro/voices.ts`).
- If the model can't be downloaded, narration falls back to the device's voice for that session.

The offline app's service worker precaches the app, fonts, pdf.js, the ONNX runtime and English OCR data. The British pronunciation dictionary is downloaded and kept once a British voice is chosen (`lib/platform/keep-dictionary.ts`). Attributions are in Settings → Voice → Credits. Publishing it is automated: `.github/workflows/pages.yml` builds `dist-pwa/` and pushes it to the `gh-pages` branch on every push to `main`; GitHub Pages serves that branch (Settings → Pages → Branch: `gh-pages`).

### The iPhone app

The same web app inside a Capacitor 8 shell (Swift Package Manager, no CocoaPods), with the voice and playback moved to
native code in `native/narrate-audio`: [FluidAudio](https://github.com/FluidInference/FluidAudio)'s Kokoro-82M Core ML
pipeline generates each sentence once and stores it as AAC under Application Support; an `AVAudioEngine` queue plays
them gaplessly with the pauses baked in, speed applied with the pitch kept; the lock screen, interruptions and headphone
changes are handled natively, and the book saves itself in the background while open (by default only while
charging; read-ahead works in bursts and backs off in Low Power Mode or when iOS reports the phone is warm). The page (`lib/tts/native/`)
sends the whole book to the native side and mirrors its events. `npm run build:ios` refreshes the committed web
bundle in `ios/App/App/public`; `npm run test:ios-web` checks the page against a stand-in for the native plugin.
Setup for the iPhone: [docs/IOS-SETUP.md](docs/IOS-SETUP.md).

## Environment variables

All variables are optional. Put them in `.env.local`.

| Variable | Purpose |
| --- | --- |
| `LLM_PROVIDER` | `anthropic` or `openai`. Leave empty to auto-detect from the keys. |
| `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL` | Explanations through Claude (default model `claude-sonnet-5-5`). |
| `OPENAI_API_KEY`, `OPENAI_MODEL` | Explanations through OpenAI (default `gpt-4.1-mini`). |
| `OPENAI_BASE_URL` | Any OpenAI-compatible endpoint, e.g. OpenRouter, Together or a local Ollama (`http://localhost:11434/v1`). |
| `OPENAI_TTS_MODEL` | Cloud voices through OpenAI (default `gpt-4o-mini-tts`). Uses `OPENAI_API_KEY`. |
| `ELEVENLABS_API_KEY`, `ELEVENLABS_MODEL` | Cloud voices through ElevenLabs (default `eleven_multilingual_v2`). |

Keys are only read on the server, in the `app/api/*` routes, and are never sent to the browser. In **Settings → Voice**, a cloud voice engine becomes selectable once its key is present.

> **Deploying publicly?** The `/api/explain` and `/api/tts` routes have no authentication, so anyone who can reach them can spend your API credits. Put them behind auth or a rate limiter, or only run Narrate locally.

## Features

- **Library**: drag and drop or pick a PDF. Books appear on a shelf with generated clothbound covers, reading progress and time remaining. There's also a "pick up where you left off" card.
- **Intelligent extraction**: see [How the cleaning works](#how-the-cleaning-works) below. After processing you land on a **review page**. It shows what was removed, lets you switch chapters in or out of narration, rename chapters, and edit, join or delete paragraphs. Changes autosave.
- **Narration**: play/pause, previous or next sentence and paragraph, speed from 0.75× to 2×, volume and mute, and a voice picker that ranks voices by naturalness. Each sentence is highlighted with a marker-pen sweep, and the word being said is underlined in ink, timed from the natural narrator's own phoneme durations (Kokoro's duration predictor; device voices report their own word boundaries, and cloud voices are estimated). On a phone, tap the player for a full "now playing" view with the live sentence and large controls.
- **Pronunciation**: select a word and choose **Fix pronunciation** to tell the narrator how it should sound ("kun-tree", or exact phonemes in slashes: `/kˈʌntɹi/`), and hear it before you save. Your fixes apply to every book, and only the passages with the word are made again. Settings → Voice lists them. `npm run test:g2p`, `test:passages`, `test:plan` and `test:speech` check sounds, passages and timings. The view follows along automatically, and pauses following while you scroll. A scrubber covers the whole book and marks chapter boundaries. Your position is saved continuously. Media keys and the lock screen work through the Media Session API.
- **Explanations**: select text and choose **Feynman**, **Julius Caesar**, **Socratic**, **Academic**, **Like I'm five**, **Storytelling** or **Concise summary**. The answer streams into a side panel. You can switch styles to regenerate it, copy it, or have it read aloud (the book pauses while it's spoken).
- **Bookmarks**: press `B` or use the player button. Bookmarks are listed in the contents panel.
- **OCR fallback**: if a PDF has no text layer (a scan), Narrate offers to recognise the text in-browser with Tesseract. The result goes through the same cleaning pipeline.
- **Polish**: light, dark and system themes; Literata for reading and Inter for the interface; adjustable text size, spacing and column width; full keyboard control; ARIA labels; visible focus; reduced-motion support.

### Keyboard shortcuts (reader)

| Key | Action |
| --- | --- |
| `Space` | Play / pause |
| `←` / `→` | Previous / next sentence |
| `⇧←` / `⇧→` | Previous / next paragraph |
| `[` / `]` | Slower / faster |
| `M` | Mute |
| `B` | Bookmark current sentence |
| `E` | Explain selection (default style) |
| `1`–`7` | Explain selection in a specific style |
| `C` | Toggle contents |
| `Esc` | Close explanation |
| `?` | Show shortcuts |

Clicking a sentence moves narration to it.

## How the cleaning works

`lib/pdf/` holds the pipeline. Everything after extraction is pure TypeScript, and the same code runs in Node for testing.

1. **Extract** (`extract.ts`): pdf.js text items are converted to top-down coordinates with font sizes. Rotated text is dropped as watermarks or margin stamps.
2. **Lines** (`lines.ts`): items are grouped by baseline. Small, raised digits next to body text are removed as **superscript footnote markers**. Rows that split into several wide gaps are flagged as **table rows**. A **two-column layout** is detected when many narrow segments start near the left margin and just right of centre; columns are then read left, then right, with full-width titles kept on top.
3. **Margins** (`clean.ts`): lines in the top or bottom 10% of a page are checked against a digit-masked signature. If the signature repeats across pages, the line is a **running header or footer**. Short, small text in the top margin counts as a running head even if it never repeats. Lines like `12`, `xiv`, `Page 3 of 10` or `— 7 —` are **page numbers**. Text repeated verbatim on at least half the pages is treated as a **watermark**.
4. **Page notes**: a run of smaller-than-body lines at the foot of a column is treated as **footnotes**, provided it starts with a note marker or is clearly separated from the text. Small-type "Figure 3." or "Table 2:" lines are removed as **captions**.
5. **Page roles**: pages near the front are classified as **contents** (dot leaders or trailing page numbers), **copyright** (©, ISBN, "All rights reserved"…) and **title or dedication** pages. Pages near the back are classified as the **index** ("term, 12, 45–47"). These pages are skipped.
6. **Blocks**: headings are detected from relative size, "Chapter/Part" labels, numbered headings, isolated all-caps lines and a font that differs from the body font. Stacked headings like "CHAPTER ONE" + "The Lighthouse" are merged. Paragraphs are rebuilt from vertical gaps, first-line indents and short final lines, and continue across page breaks when a sentence runs over. Words hyphenated at line ends are rejoined. Drop caps are reattached.
7. **Inline** (`inline.ts`): author-year citations such as `(Smith, 2019; Lee et al., 2020, p. 4)`, numeric citations like `[3–5]`, "Grant (2004)" (becomes "Grant"), note numbers glued to words, URLs and DOIs are removed. Ligatures and odd Unicode are normalised.
8. **Chapters**: chapter-level headings are chosen from the largest repeated heading size and explicit labels. Sections titled References, Bibliography, Notes, Index, Glossary, Acknowledgements, Appendix and so on, or that look like a reference list, are **kept but switched off** by default. You can include any of them from the review page or the reader.

Sentences are segmented with `Intl.Segmenter`, with repairs for abbreviations, initials and quoted speech. Very long sentences are split at clause boundaries so speech engines stay reliable.

To test the heuristics against your own PDFs:

```bash
npm run test:pipeline -- path/to/book.pdf          # prints what would be narrated
npm run test:pipeline -- path/to/book.pdf --full   # include skipped sections
npm run test:text                                  # citation and sentence edge cases
```

### Known limitations

- **Heuristics, not understanding.** Unusual layouts can fool them: magazine-style pages, three or more columns, sidebars, text wrapped around images, or headings set in the same size and font as the body. The review page is there to fix whatever slips through.
- **Footnotes need visual evidence.** They're found by smaller type at the page foot. Notes set at body size, or endnotes in the middle of a chapter, are kept (endnote *sections* are detected by title).
- **Inline citations.** Author-year and bracketed numeric styles are handled. Narrative mentions such as "as Smith argued in 2019" are deliberately left alone.
- **Tables and equations** are skipped when detected as tables, but complex maths will still be read literally.
- **Scanned PDFs** need OCR. Tesseract runs in the browser (English by default) and downloads about 15 MB from a CDN the first time. It takes a few seconds per page, and accuracy depends on scan quality.
- **Right-to-left and vertical scripts** are not specifically handled.
- **Voices.** Device voice quality depends heavily on the browser. Edge (the "Natural" voices) and Safari (Siri and enhanced voices) are far better than Chrome on Linux. Device voices can't change volume or speed mid-sentence, so changes apply when the current sentence restarts or ends. Cloud voices apply them instantly and their word highlighting is estimated from audio progress.
- **Storage** is per browser. Books don't sync between devices, and clearing site data removes them.

## Architecture

```
app/
  page.tsx                    Library
  book/[id]/page.tsx          Reader
  book/[id]/edit/page.tsx     Review & edit extracted text
  api/explain/route.ts        Streams LLM explanations (Anthropic / OpenAI-compatible)
  api/tts/route.ts            Proxies cloud TTS (OpenAI / ElevenLabs)
  api/tts/voices/route.ts     Lists ElevenLabs voices
  api/config/route.ts         Reports which optional services are configured (no secrets)
components/
  ui/                         shadcn/ui-style primitives (Radix + Tailwind)
  library/  reader/  edit/  settings/
lib/
  pdf/       extract → lines → clean (+ inline, ocr, process)
  text/      sentence segmentation, narration index (sentence ↔ block mapping)
  text/speech/  text → phonemes for the natural narrator
  tts/       provider interface, Web Speech + remote providers, NarrationController,
             passages and the book's speech plan; kokoro/ is the browser narrator, native/ the iPhone's
  explain/   styles & prompts, server LLM adapters, streaming client, offline summary
  store/     Zustand stores (library, progress & bookmarks, settings, player)
  storage/   IndexedDB persistence for full books
hooks/  types/  scripts/
```

- **The narration controller** (`lib/tts/controller.ts`) is the single owner of playback. It sequences sentences through the selected provider, adds natural pauses after headings and paragraphs, and reacts live to speed, volume and voice changes. Every speak call carries a generation token, so callbacks from a stale sentence are ignored. That makes rapid skipping and engine switching race-free.
- **Highlighting** writes directly to the DOM (a `data-active` attribute and a CSS Highlight for the word). A 500-page book doesn't re-render React on every sentence, and only the current chapter is mounted.

### Extending

- **Add a TTS provider**: implement `TTSProvider` (`lib/tts/types.ts`), add its id to `ProviderId`, register it in `lib/tts/registry.ts`, and for a cloud engine add a branch to `app/api/tts/route.ts`.
- **Add an explanation style**: add an entry to `EXPLANATION_STYLES` in `lib/explain/styles.ts` and give it an icon in `lib/explain/icons.ts`. Menus, validation and shortcuts pick it up automatically.
- **Add an LLM provider**: write another async-generator adapter in `lib/explain/providers.server.ts` and select it in `resolveLlm()`.

## Tech

Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS 4, shadcn/ui-style components on Radix, pdfjs-dist 5, Zustand, idb-keyval, Motion, Tesseract.js (lazy-loaded), and Literata and Inter via Fontsource (no network fonts).
