# Brief: "Prepare on Mac, send to iPhone" — make whole-book saving fast

## Problem
Saving a whole book for offline takes hours. Generation time = book length ÷ the chip's speed-up over real time.
Measured: Mac browser (WebGPU) ≈ 2.5–3× real time; iPhone Safari (WASM, single thread) < 1× → a 10-hour book takes
>10 hours. FluidAudio's Kokoro on the Neural Engine is reported ≈ 16× real time on an M1. The owner's iPhone 18 runs
iOS 27.2.1; his Mac is Apple silicon on macOS 26.5.2 with Xcode 26.6 (Xcode 27 needs macOS 26.6+, so the iPhone 18
can't be Run from Xcode yet; it will be after he updates). The owner wants books ready much faster and his phone cool.

## Idea
Run the **same native Narrate app on the Mac** ("Designed for iPhone" on Apple silicon — Xcode run destination
"My Mac (Designed for iPhone)", which needs no iPhone and no device toolkit) so FluidAudio uses the **Mac's Neural
Engine** while plugged in. Then **export the prepared book as one file** and AirDrop / Files it to the iPhone, where
Narrate imports it in seconds: no generation on the phone at all.

## Build
1. **Mac readiness of the native app**: make sure the app runs as an iOS app on Mac
   (`ProcessInfo.processInfo.isiOSAppOnMac`): treat power as "charging" there (or honour the setting with Mac power
   state if available), allow whole-book saving at full speed (no thermal back-off unless `.serious`), sensible window
   layout (the web UI is responsive; check the reader at ~1000–1400 px widths), PDF import via the existing file input /
   document picker. Check `Info.plist` / project settings needed for Mac (Designed for iPad/iPhone on Mac is usually on
   by default for iPhone apps on Apple silicon; if a setting is required, edit only that and do NOT touch signing /
   DEVELOPMENT_TEAM). If anything in FluidAudio/Capacitor is known not to work in that mode, find out from source/issues.
2. **"Prepare whole book now" on the Mac**: a clear action that generates every sentence of the book as fast as the
   chip allows (no rests), with progress, time remaining (from measured speed), pause/cancel. Keep the screen-on
   friendliness (it's a Mac, plugged in).
3. **Export / send**: "Send to iPhone" → writes one package file `<Title>.narratebook` (zip or directory-as-file):
   manifest.json (format version, app version, book id, title, author, voice, rate-independent), the book's processed
   JSON (as stored by the app, so the phone needs no PDF processing), the cover if any, and every sentence clip (AAC
   `.m4a`) + its word-timing JSON exactly as `ClipStore` stores them, keyed the same way. Present the iOS share sheet
   (UIActivityViewController) so AirDrop / Save to Files work. Show the file size.
4. **Import on the iPhone**: register a custom document type / UTI for `.narratebook` (exported type declaration,
   conforms to public.data / public.zip-archive as appropriate; `LSSupportsOpeningDocumentsInPlace` false) so AirDrop
   and "Open in Narrate" work, plus an "Import book" entry in the library. Import = unpack into the app's library +
   ClipStore (verify manifest, voice, format version; refuse cleanly with a plain message if incompatible), then the
   book appears in the library as fully offline ("Ready to listen offline"), position starting at the beginning
   (or carried over if present). Large files: stream/unzip without loading everything into memory.
   Use a well-supported SPM zip library ONLY if needed (e.g. ZIPFoundation, pinned exactly) — or store uncompressed
   (AAC doesn't compress further) with a simple directory package; justify the choice.
5. **Web side**: library UI shows "Import book" (native) and Mac-only "Prepare whole book now" / "Send to iPhone"
   (native when `isiOSAppOnMac` — expose via the plugin). Web/PWA builds unaffected; if cheap, also allow exporting /
   importing the same package in the web build (MP3 clips there are a different format — only if it stays simple;
   otherwise say it's native-only).
6. **Owner instructions**: add a short section to `docs/IOS-SETUP.md`: run Narrate on the Mac (Xcode → Product →
   Destination → My Mac (Designed for iPhone) → Run), import a PDF, Prepare whole book now, Send to iPhone via AirDrop,
   open on iPhone. Plain language.

## Constraints
- Work only in `/home/claude/narrate`. No git commands, no pushes. Never change signing (DEVELOPMENT_TEAM, team,
  bundle id). If `project.pbxproj` needs a change (document types usually live in Info.plist; prefer Info.plist), keep
  it minimal and list exactly what changed.
- Swift can't be compiled here (no Xcode, no HF): follow the real APIs (UIKit, UniformTypeIdentifiers, Capacitor 8.6.3,
  FluidAudio 0.18.5) from source/docs; list compile risks.
- Must pass: `npx tsc --noEmit -p .`, `npx eslint .`, `npm run build:pwa`, `npm run test:playback`,
  `npm run test:ios-web` (extend its plugin mock for export/import), `npm run test:speech`, `npm run test:power`,
  `npm run build:ios`.
- Plain, sentence-case UI copy.

## Report back
Design and package format, every file changed (flag any pbxproj/Info.plist edits), test evidence, what only the Mac /
iPhone can confirm, compile risks, and the exact clicks for the owner.
