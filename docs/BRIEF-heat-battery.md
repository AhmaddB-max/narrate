# Brief: Narrate makes devices hot and drains the battery — fix it

## Report from the owner
"It's really making my devices hot when used and consumes a lot of battery." Devices: his Mac (web app in a browser)
and his iPhone 18 (iOS 27.2.1; private native app, and/or the PWA in Safari).

## Why (current design — verify in code)
Audio playback is cheap. The cost is **neural speech generation** (Kokoro-82M) plus a few always-on loops:
1. **Generation never stops while a book is open.** Read-ahead targets ~200 s (web, visible) / 900 s hidden / ~10 min
   native, and then **auto-save keeps generating the whole rest of the book** in the background
   (`lib/tts/kokoro/offline.ts`, native `NarrationEngine.swift`). A 300-page book = hours of continuous GPU/ANE work.
2. **Hottest chip by default.** Web: WebGPU fp32 on Chromium (Mac). Native: FluidAudio `KokoroAneManager` compute units —
   on iOS 26+ FluidAudio's default may route stages to the GPU (see `VoiceModel.swift`); the Neural Engine is far more
   energy-efficient than the GPU for this.
3. **Per-frame UI work.** Word highlighting now runs every animation frame (`lib/tts/timing.ts`, reader highlight code),
   plus native `progress` events ~5×/s across the Capacitor bridge, even when nothing visible changes.
4. Worker recycling (web) reloads the model every 24 sentences — each reload is a burst of work.

## What to build
1. **Burst, then rest (hysteresis).** Generate until the buffer is full (target e.g. 4 min of listening time ahead),
   then stop completely until it drops below a low-water mark (e.g. 90 s), then refill in one burst. The chip idles
   most of the time and cools. Same on web and native. Keep the sentence about to play always urgent.
2. **Whole-book auto-save only when it's cheap.** New setting (Settings → Voice) "Save the whole book in the
   background": *Only while charging* (default) / *Always* / *Never*.
   - Native: `UIDevice.current.batteryState` (.charging/.full) with `isBatteryMonitoringEnabled`, plus notifications.
   - Web: `navigator.getBattery()` where available (Chromium); where unavailable (Safari) treat as *not charging*.
   - Existing pause/continue UI in the offline popover stays.
3. **Back off when the device is warm or saving power.** Native: `ProcessInfo.processInfo.thermalState`
   (.serious/.critical → only generate what's needed for the next ~60 s, longer rests; .critical → pause read-ahead
   beyond the next sentence) and `isLowPowerModeEnabled` (smaller buffer, no background save); observe their
   change notifications. Web: no thermal API — use measured generation speed; if a sentence takes far longer than
   usual, lengthen rests. Log state changes to diagnostics.
4. **Efficient chip.** Native: prefer the Neural Engine (`.cpuAndNeuralEngine` or FluidAudio's equivalent — read
   its source for the right option) instead of GPU; keep the CPU-only fallback. Web on Mac: keep WebGPU (it's faster per
   joule than WASM on Apple silicon) but with bursts + rests; reconsider recycling every 24 sentences — recycle only
   if memory actually grows (or far less often), since reloads cost energy.
5. **Quiet UI.** Highlight updates: schedule the next update at the next word boundary (setTimeout) instead of every
   frame; stop all highlight/progress work when the page is hidden or the screen is locked; native progress events only
   while the web view is visible (and at most ~2/s), resyncing on visibility. Keep the word sync accurate.
6. **Measure it.** Add counters to diagnostics: seconds of generation per minute of listening, number of model
   reloads, current buffer, thermal/battery state. In the web e2e test, assert generation stops once the buffer is
   full and resumes at the low-water mark; assert no background save when "Only while charging" and not charging.

## Constraints
- Work only in `/home/claude/narrate`. No git commands, no pushes. Don't touch Xcode signing (`project.pbxproj`).
- Swift can't be compiled here; follow FluidAudio 0.18.5's real API from source; list compile risks.
- Must pass: `npx tsc --noEmit -p .`, `npx eslint .`, `npm run build:pwa`, `npm run test:playback`,
  `npm run test:ios-web`, `npm run test:speech`, `npm run build:ios`.
- Plain, sentence-case UI copy.

## Report back
What was burning energy (with evidence from the code), each change, test evidence (numbers), every file changed,
what only real devices can confirm, compile risks.
