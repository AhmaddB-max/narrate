# Brief: make Narrate's playback unbreakable (freeze fix + self-saving)

## The product
Narrate is a PDF-to-audiobook reader, live at https://ahmaddb-max.github.io/narrate/ (GitHub Pages, static, offline PWA).
The owner listens mostly on an **iPhone (Safari / WebKit)** and also on a Mac. Code lives in `/home/claude/narrate`
(Next.js 15 + React 19 + TS + Tailwind v4 + Zustand; the deployed build is the Vite PWA target: `npm run build:pwa` → `dist-pwa/`).

The voice is **Kokoro-82M** running in the browser via `kokoro-js` 1.2.1 in a Web Worker:
- `lib/tts/kokoro/kokoro.worker.ts` – loads the model (WebGPU fp32 ≈330 MB, or WASM q8 ≈95 MB), generates one sentence → trims silence → MP3 (64 kbps, 24 kHz mono, lamejs).
- `lib/tts/kokoro/engine.ts` – main-thread queue (priorities now/soon/background), worker recycling every 24 sentences on WebGPU, pacing, 20 s watchdog → WASM.
- `lib/tts/kokoro/provider.ts` – `KokoroProvider.speak(text)` plays ONE sentence through a shared `<audio>` element (`lib/tts/audio-element.ts`), `prefetch()` queues the next 6.
- `lib/tts/kokoro/clip-cache.ts` – IndexedDB clip store keyed `bookId|voice|hash(text)`.
- `lib/tts/kokoro/offline.ts` – "Save whole book" (generates every sentence in background priority).
- `lib/tts/controller.ts` – `NarrationController`: sentence-by-sentence loop, pauses after headings/paragraphs (setTimeout), Media Session, aside channel.
- `components/reader/reader-view.tsx` – highlighting, auto-scroll, progress persistence (`useProgressStore.setProgress` on every sentence change).

## The bug (what the owner reports)
"It freezes at some point in the reading" — on the Mac AND on the iPhone. A previous fix (engine pacing + worker recycling) did **not** help.

## What has been measured
- In a Chromium-based browser on the Mac, 5 minutes of real Kokoro playback at 2× (93 sentences, 3 worker recycles):
  **no stall, zero long tasks, JS heap flat (~10–25 MB), DOM ~290 nodes.** Whole-book generation also fine.
- So the failure does **not** reproduce in Chromium. The phone is WebKit; the Mac browser is probably Safari too.

## Most likely causes (address all of them; we can't test WebKit from here, so be defensive)
1. **Background / screen-lock suspension (very likely on iPhone).** Playback is one tiny audio clip per sentence, chained by
   JS (`ended` → setTimeout pause → `speak()` → maybe wait for worker). When the screen locks or the user switches apps,
   WebKit suspends timers and the worker; once the current clip ends, nothing starts the next one → "frozen".
   Same on Mac Safari when the window is hidden/occluded (the owner works in full-screen apps).
2. **Safari's WebGPU path** for onnxruntime-web is the likeliest thing to hang the GPU / the whole device. Not proven.
3. **Read-ahead is too short** (6 sentences ≈ 20–40 s). Any hiccup in generation empties the buffer and playback stops.
4. **No recovery.** If anything stalls, playback just sits there until the user intervenes.

## What to build
### A. Continuous audio (the core fix)
Stop depending on JS running between sentences while audio plays.
- Play prepared sentences as **chunks**: concatenate several consecutive sentence MP3s (same encoder params, frames
  concatenate cleanly) plus generated **silent MP3 frames** for the heading/paragraph pauses into one Blob of ~30–90 s and
  play that through the one shared `<audio>` element. Keep per-sentence time offsets so highlighting/auto-scroll/progress
  follow `currentTime` (`timeupdate`). Start the next chunk from the `ended` handler synchronously (no awaits before
  `audio.src=…; audio.play()`), so it also works when the page is in the background with the screen locked.
  (If you prefer MediaSource/ManagedMediaSource, fine, but it must work on iOS Safari 17+; chunked Blobs are the safe default.)
- First sentence after play/seek must still start fast: if the chunk isn't ready, play the single sentence as now and roll into chunks.
- Seek / skip / prev / next / rate / volume / pause must keep working (rate already uses `playbackRate` + `preservesPitch`).
- Media Session stays correct; lock-screen play/pause must work.
- Keep the web-speech (device voice) and remote providers working; chunking is a Kokoro-provider/controller feature. Don't break the `TTSProvider` interface for others.

### B. Read-ahead + "save itself"
- Read-ahead measured in **time**, target ≥ 3 minutes of prepared audio ahead of the playhead (paced, as now).
- **Auto-save**: while a book is open (and the model is ready), keep generating the rest of the book in background
  priority after the read-ahead is full, so the book becomes fully offline without pressing "Save whole book". Show its
  progress in the existing offline UI (`components/reader/offline-button.tsx`). Make it pausable from there.
  Never let background work delay the sentence that's about to play.
- Position is already persisted on every sentence change; make sure it's also written on `pagehide`/`visibilitychange`
  and when the app recovers from a stall (below), so after any crash the book reopens at the right sentence.

### C. Self-recovery watchdog
In the controller: while status is playing/loading, if the playhead hasn't moved for N seconds (e.g. 8 s when visible),
recover automatically, escalating:
1. re-issue play() on the current chunk/sentence;
2. restart the Kokoro worker (engine has `startWorker`/recycle logic) and retry;
3. play that sentence with the device voice (web-speech) and carry on with Kokoro for the next ones;
4. on `visibilitychange` → visible, if we should be playing but aren't, resume from the saved sentence.
Log each recovery to a small in-memory + localStorage ring buffer (`narrate-diagnostics`, last ~200 events: stalls,
recoveries, worker restarts, synth ms per sentence, device, errors) and add a "Copy diagnostics" button in Settings →
Voice so the owner can send it to us.

### D. Safer engine choice on WebKit
- On WebKit (Safari macOS, every iOS browser) default to **WASM q8** instead of WebGPU. Detect WebKit robustly
  (e.g. `navigator.userAgent` contains AppleWebKit and not Chrome/Chromium/Edg/OPR/CriOS…; on iOS every browser is WebKit).
- Add a setting "Voice runs on: Automatic / Graphics chip / Processor" (Settings → Voice) wired into `pickDevice()`.
- WASM is slower; that's why A/B matter. Keep `RECYCLE_AFTER.wasm` generous.

## Constraints
- Pinned dependency versions in package.json; don't upgrade. Avoid new deps unless truly needed (lamejs is already there for silent frames).
- Keep the existing design system/components (shadcn/ui, Tailwind tokens in `app/globals.css`). UI copy: plain, sentence case.
- Must pass: `npx tsc --noEmit -p .`, `npx eslint .`, `npm run build:pwa`, and `npm run build:hosted` if it still builds today.
- Do **not** run git commands, push, or touch `/Users/...` paths. Only edit files under `/home/claude/narrate`.
- Hugging Face is blocked in this sandbox, so the real model can't load here. Test with a **fake Kokoro**:
  e.g. a test-only provider/worker shim that returns real MP3s of N seconds of a tone (use lamejs) with a configurable
  delay, run the PWA build in headless Chromium (Playwright is available; check `npx playwright --version`, install
  browsers only if allowed), and verify: continuous playback across chunk boundaries, highlighting follows, seek/skip,
  watchdog recovery when the fake worker hangs, auto-save fills IndexedDB, position persisted.
  Remove or gate the test shim so it never ships in the production bundle.

## Deliverables (report back)
1. Summary of the design and every file changed.
2. Test evidence: what you ran and the observed numbers.
3. Anything you could not verify (especially WebKit-specific behaviour) and the risk.
