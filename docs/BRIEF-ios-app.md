# Brief: Narrate as a private native iPhone app

## Why
Narrate (PDF → audiobook, repo at `/home/claude/narrate`, live web version https://ahmaddb-max.github.io/narrate/)
works on the owner's Mac, but on his **iPhone 15 or newer** in Safari the Kokoro voice (kokoro-js, WASM, single
thread — Safari gives a website no SharedArrayBuffer here) generates **slower than real time**, so playback stops every
few seconds to "prepare narration". WebKit also limits background audio. The owner wants his **own private iPhone app**
instead of Safari. He installs it with a **free Apple ID (Personal Team)**: Xcode → Run onto his own iPhone; the build
expires after 7 days and he re-runs it. No App Store, no paid capabilities.

## Goal
Same Narrate UI and features, wrapped in a native iOS app, with the **voice and playback moved to native code**:
Kokoro-82M running on the iPhone's **Neural Engine / GPU** (Core ML or MLX), faster than real time, playing continuously
with the screen locked, lock-screen controls, fully offline after a one-time model download.

## Architecture (recommended; deviate only with a stated reason)
1. **Shell: Capacitor** (current stable major; check npm for the version and pin it exactly) using **Swift Package
   Manager, not CocoaPods**, so the owner never needs a terminal. App lives in `ios/` in the repo.
   Web assets = the existing Vite PWA build (`npm run build:pwa` → `dist-pwa/`). Add a script `build:ios` that builds the
   web bundle for the app (service worker/PWA bits off inside the app is fine) and runs `cap sync ios`.
   - Bundle id `com.arsamkhalilzad.narrate`, display name "Narrate", reuse the existing icons (`scripts/write-icons.mjs`
     data / `public/icon.svg`) to make the AppIcon set.
   - Info.plist: `UIBackgroundModes` = `audio`; usage strings only if actually needed; allow file import of PDFs
     (Files app / share sheet "Open in Narrate" is a nice-to-have, document picker via the existing `<input type=file>` is enough).
2. **Native voice engine (Swift)** — research and pick ONE Swift package that runs **Kokoro-82M** on Apple silicon via
   Core ML (Neural Engine) or MLX, includes or pairs with English **G2P/phonemizer**, supports the curated voices
   (af_heart, af_bella, af_nicole, bf_emma, am_michael, am_fenrir, am_puck, bm_george, bm_fable — see
   `lib/tts/kokoro/voices.ts`), has a permissive license, installs via SPM, and is known to run on iOS 17/18+.
   Candidates to evaluate (verify current status yourself): FluidAudio (FluidInference) Kokoro TTS on ANE;
   mlalma/kokoro-ios (MLX Swift + eSpeak NG); Core ML conversions on Hugging Face (e.g. mattmireles/kokoro-coreml,
   mlboydaisuke/Kokoro-82M-CoreML) + a Swift G2P. Prefer whatever gives the best speed on iPhone 15 with the least
   custom code. Document the choice and evidence in the report.
   - **Models are downloaded on first launch** inside the app (from Hugging Face or wherever the package fetches them),
     with progress shown in the existing narrator download UI, stored in Application Support, never re-downloaded.
     Do NOT try to commit model weights to the repo (this sandbox can't reach Hugging Face anyway).
3. **Native playback owns the queue** (crucial: WKWebView JavaScript is suspended when the app is in the background,
   so JS must not drive sentence-by-sentence playback). A Capacitor plugin, e.g. `NarrateAudio`, with methods like:
   `load({bookId, segments:[{text, pauseAfterMs, chapterIndex}], startIndex, voice, rate, volume})`, `play()`,
   `pause()`, `seek({index})`, `setRate`, `setVolume`, `setVoice`, `prepareModel()`, `modelStatus()`,
   `saveBookOffline()/stopSaving()/offlineProgress()`, and events `progress {index, positionInSentence}`,
   `state {playing|paused|loading|ended|error}`, `model {status, progress}`, `offline {done,total}`.
   Native side: generate ahead (≥3 min), cache every sentence as audio files per book/voice (the "saves itself"
   behaviour: keep generating the rest of the book in the background while the book is open, pausable), play gaplessly
   with AVAudioEngine/AVQueuePlayer, apply heading/paragraph pauses, rate with pitch preserved
   (AVAudioUnitTimePitch or AVPlayer audioTimePitchAlgorithm), AVAudioSession `.playback` (spoken audio mode),
   handle interruptions (calls) and route changes (headphones out → pause), MPNowPlayingInfoCenter (book + chapter
   title, elapsed) and MPRemoteCommandCenter (play/pause/skip forward/back by paragraph).
   Persist the current index natively too so the book reopens at the right sentence even if the web view was killed.
4. **Web side integration**: add a `native` TTS provider/controller path used automatically when
   `Capacitor.isNativePlatform()` (iOS): the controller hands the whole book's segments to the plugin and mirrors its
   events into the existing player store (highlighting, auto-scroll, progress, Media Session not needed natively).
   Keep the web (Safari/Chrome/PWA) behaviour exactly as it is now when not native. Settings → Voice in the app should
   show the native narrator (download/ready state, voice list). Explanations (LLM) keep the existing static behaviour.
   Keep `Copy diagnostics` working and include native events.
5. **Owner instructions**: write `docs/IOS-SETUP.md` — click-only steps for someone with no Xcode experience:
   install Xcode from the Mac App Store, open `ios/App/App.xcworkspace` or `.xcodeproj` (whichever applies with SPM),
   Signing & Capabilities → Team → his Apple ID (Personal Team), plug in iPhone, enable Developer Mode on the iPhone,
   select the iPhone as run destination, press Run, trust the developer profile in iPhone Settings → General →
   VPN & Device Management, and "every 7 days: press Run again". Explain the first-launch model download (Wi-Fi).

## Constraints
- Work only in `/home/claude/narrate`. **No git commands, no pushes.** Don't touch anything outside the repo.
- This sandbox is Linux: **no Xcode, no iOS compile.** So be meticulous: follow the chosen packages' documented APIs
  exactly (read their source/README via the web or npm/GitHub where reachable), keep Swift simple and idiomatic,
  avoid APIs newer than iOS 17 unless guarded, and list every place you're unsure of in the report. If a Swift
  toolchain can be installed here cheaply to at least type-check pure-Swift files, do it; otherwise skip.
- Hugging Face is blocked from this sandbox; GitHub and the npm registry are reachable.
- Existing checks must still pass: `npx tsc --noEmit -p .`, `npx eslint .`, `npm run build:pwa` (and its shim check),
  `npm run test:playback` (the web playback e2e test) — the web app must not regress.
- Pin new npm dependency versions exactly. Keep UI copy plain, sentence case.

## Report back
1. Chosen native TTS package and why (with evidence of iPhone speed if found), Capacitor version, SPM vs pods.
2. Design summary and every file added/changed.
3. What you verified here and how; what can only be verified in Xcode on the Mac/iPhone; your list of likely compile
   risks so the first Xcode run can be fixed quickly.
4. Exactly what the owner must click, in order.
