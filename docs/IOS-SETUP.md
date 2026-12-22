# Narrate on your iPhone (private app, no App Store)

This puts Narrate on your iPhone as a real app. The voice runs on the iPhone's
Neural Engine, much faster than in Safari, and keeps reading with the screen
locked. It uses your free Apple ID. No terminal, no paid developer account.

You do steps 1 to 9 once. After that, there is one step every 7 days (step 11).

## What you need

- A Mac with the current macOS (Xcode needs a recent one).
- Your iPhone (iPhone 15 or newer, iOS 18 or newer is best) and its cable.
- Your Apple ID and its password.
- Wi-Fi, for the first launch.

## 1. Get the project onto your Mac

1. Open the Narrate repository on github.com.
2. Click the green **Code** button, then **Download ZIP**.
3. Open your **Downloads** folder and double-click the ZIP. You get a folder
   called something like `narrate-main`.
4. Drag that folder into **Documents** (anywhere is fine, just not Downloads,
   so it doesn't get cleaned up).

## 2. Install Xcode

1. Open the **App Store** on the Mac, search for **Xcode**, click **Get**, then
   **Install**. It's free and large; it can take an hour.
2. Open Xcode once. Click **Agree** if it shows a licence.
3. If it asks which platforms to download, make sure **iOS** is ticked and click
   **Download & Install**. Wait for it to finish.

## 3. Add your Apple ID to Xcode

1. In the menu bar: **Xcode → Settings…**
2. Click the **Accounts** tab, then the **+** at the bottom left, choose
   **Apple Account**, and sign in.
3. You'll see your name with **(Personal Team)**. Close the window.

## 4. Open the Narrate project

1. In Finder, open your `narrate-main` folder, then **ios**, then **App**.
2. Double-click **App.xcodeproj**. (There is no `.xcworkspace`; the project
   opens directly.)
3. Wait. The top of the Xcode window shows "Resolving packages" / "Fetching…"
   while it downloads Capacitor and the voice engine (FluidAudio) from GitHub.
   The first time takes a few minutes.
4. If Xcode shows a yellow banner like "Update to recommended settings", you can
   ignore it.

## 5. Sign the app with your Personal Team

1. In the left column, click the blue **App** icon at the very top.
2. In the middle, under **TARGETS**, click **App**.
3. Click the **Signing & Capabilities** tab.
4. Make sure **Automatically manage signing** is ticked.
5. Next to **Team**, choose **your name (Personal Team)**.
6. If a red message says the bundle identifier isn't available, change
   **Bundle Identifier** from `com.arsamkhalilzad.narrate` to something else
   unique, for example `com.arsamkhalilzad.narrate2`, and press Return.

You don't need to add any capabilities. Playing in the background is already
switched on.

## 6. Connect your iPhone

1. Plug the iPhone into the Mac and unlock it.
2. If the iPhone asks **Trust This Computer?**, tap **Trust** and enter your
   passcode.

## 7. Choose your iPhone in Xcode

1. At the top of the Xcode window, next to **App**, there's a device menu
   (it may say "Any iOS Device"). Click it and choose **your iPhone**.
2. The first time, Xcode spends a few minutes "preparing" the iPhone. Wait for
   it to finish.

## 8. Turn on Developer Mode on the iPhone

Only needed the first time (the option appears after step 7).

1. On the iPhone: **Settings → Privacy & Security**, scroll to the bottom,
   tap **Developer Mode**, switch it **on**, and tap **Restart**.
2. After the restart, tap **Turn On** when asked, and enter your passcode.

## 9. Run

1. In Xcode, click the **Run** button (the ▶︎ triangle at the top left).
2. The first build takes a while (often 5 to 15 minutes). Later builds are
   quicker.
3. If the iPhone says **Untrusted Developer**: on the iPhone open
   **Settings → General → VPN & Device Management**, tap your Apple ID under
   **Developer App**, tap **Trust**, and confirm. Then click **Run** in Xcode
   again (or tap the Narrate icon on the iPhone).

## 10. First launch: the voice download

- Narrate downloads the narrator voice right away: about 200 MB, one time.
  Stay on Wi-Fi and keep Narrate open until **Settings → Voice → Narrator
  download** says **Ready and stored on this device**. The progress is shown
  there.
- The very first time, the iPhone then prepares the voice for its Neural
  Engine ("Preparing the voice for this iPhone…"). That takes about a minute.
- After that, Narrate needs no internet for narration, ever. It never downloads
  the voice again.
- Add your books with **Add a PDF**. Books from the website or the Safari
  version aren't copied over; add the PDFs again here.
- Press play and lock the screen: it keeps reading. The lock screen and Control
  Center show the book and chapter, with play/pause and previous/next
  paragraph. Unplugging headphones pauses it; a phone call pauses it and it
  carries on afterwards.
- While a book is open and the iPhone is charging, Narrate saves the whole
  book's narration on the iPhone by itself (the cloud icon in the reader shows
  how far it is, can pause it, and has "Save now anyway" when you're not
  charging). Settings → Voice → "Save the whole book in the background"
  changes this. While you listen, only the next few minutes are prepared, in
  short bursts, and less in Low Power Mode or when the iPhone is warm.
- The first time you open a book, keep Narrate on screen for a few seconds
  (up to half a minute for a very long book) before you lock the iPhone. In
  that time it works out how every word is said. After that the book reads on
  with the screen locked for as long as you like. If you lock it too early,
  the narration can stop when it gets to a part it hasn't worked out; open
  Narrate and it carries on.

## 11. Every 7 days: press Run again

A build made with a free Apple ID stops opening after 7 days. Your books,
saved narration and reading places are not lost.

1. Plug in the iPhone and open **App.xcodeproj** (step 4).
2. Check your iPhone is chosen at the top (step 7).
3. Click **Run** (▶︎).

## 12. Prepare whole books on your Mac, then send them to your iPhone

Making the narration is the heavy part. Your iPhone makes it more slowly than
you listen, so a 10-hour book takes more than 10 hours and warms the phone.
Your Mac's chip does the same work many times faster. So let the Mac do the
cooking, and the iPhone only serves it: the Mac prepares the whole book, you
send it to the iPhone as one file, and the iPhone plays it with nothing left to
make.

**Before you start:** update the Mac to **macOS 26.6 or newer** (**System
Settings → General → Software Update**). macOS 26.4 and 26.5 have an Apple bug
that can make the voice crash during long runs; 26.6 fixes it. (26.6 also lets
you install Xcode 27, which your iPhone 18 needs.)

### Run Narrate on the Mac (no iPhone needed)

1. Open **App.xcodeproj** (step 4).
2. At the top of the Xcode window, click the device menu next to **App** and
   choose **My Mac (Designed for iPhone)**. (Same thing from the menu bar:
   **Product → Destination → My Mac (Designed for iPhone)**.)
   If it isn't in the list: click the blue **App** icon, then the **App**
   target, then **General**. Under **Supported Destinations**, click **+** and
   add **Mac (Designed for iPhone)**.
3. Click **Run** (▶︎). Use the same Personal Team as for the iPhone. If the
   Mac asks for your password so Xcode can sign the app, enter it and click
   **Always Allow**.
4. Narrate opens in an iPhone-sized window (Apple keeps iPhone apps that size
   on a Mac; it can't be made bigger). The first time it downloads the voice
   (about 200 MB) and prepares it for the Mac, as on the iPhone.

### Prepare a book

1. Click **Add a PDF** (a normal Mac file window opens) and review the book
   as usual.
2. In the library, click **•••** under the book, then **Prepare whole book
   now**. (Or open the book, click the cloud icon at the top, then **Prepare
   whole book now**.)
3. Keep the Mac plugged in and the book open. The cloud icon shows how far it
   is; click it to see the sentences done and the time left. **Pause** stops
   it and keeps everything made so far; **Continue preparing** carries on.
   The Mac doesn't go to sleep while it works (the screen may turn off; that's
   fine). If you close the book or Narrate quits, open the book again and it
   carries on by itself.

### Send it to your iPhone

1. When the cloud icon says **Ready to send to your iPhone**, click **Send to
   iPhone**. Narrate makes one file called `<book title>.narratebook` (about
   20 MB per hour of listening; the size is shown under the button).
2. Choose **AirDrop**, then your iPhone (unlocked, nearby, Wi-Fi and Bluetooth
   on). Or click **Save to a folder…**, save it in **iCloud Drive**, then on
   the iPhone open the **Files** app and tap the file.
3. On the iPhone, choose **Narrate** if it asks which app to open it with.
   Narrate imports the book in a few seconds and says it's **ready to listen
   offline**. You can also tap **Import book** in Narrate's library and pick
   the file.
4. Open the book and press play. Nothing is made on the iPhone, so it stays
   cool, and it plays in airplane mode.

Good to know:

- The iPhone needs this version of Narrate (the one with **Import book** in
  the library), so run it on the iPhone from Xcode once (steps 7 to 9) after
  updating. Older versions don't know these files.
- The book is narrated in the voice chosen on the Mac. Importing switches the
  iPhone to that voice.
- Your place, bookmarks and pronunciations travel with the book. If you later
  change a pronunciation or edit the text on the iPhone, only the few
  sentences around the change are made again there.
- Update Narrate on both the Mac and the iPhone before you send a book. A
  `.narratebook` file made before the narration improved (sentences spoken in
  groups) can't be imported any more, and Narrate says so: open the book on the
  Mac, prepare it again, and send the new file.
- You can do this from the **•••** menu in the library too: **Send to iPhone**
  and **Save to a folder…** are there on the Mac.

## Getting a newer version of Narrate

Download the ZIP again (step 1), replace the old folder with the new one,
open **App.xcodeproj** from the new folder, and click **Run**. Your books and
saved narration stay on the iPhone.

The version with the improved narration speaks a few sentences in one go
instead of one at a time. Audio saved by older versions doesn't fit it, so when
you open a book, Narrate removes that book's old audio and makes it again. If
you prepared whole books on the Mac, prepare and send them again.

## If something goes wrong

- **Packages won't download** (red errors about Capacitor or FluidAudio): check
  the Mac's internet connection, then in the menu bar choose
  **File → Packages → Reset Package Caches**, and click **Run** again.
- **"Developer Mode disabled"**: do step 8.
- **"maximum number of apps for free development"**: a free Apple ID can have
  3 such apps on a phone. Delete one you don't use, then click **Run**.
- **The voice download fails**: check Wi-Fi, then open **Settings → Voice** in
  Narrate and tap **Try again** (or just press play).
- **Narration stops by itself or the app closes**: open **Settings → Voice**,
  tap **Copy diagnostics**, and send it to us. You can also set **Voice runs
  on** to **Processor only**, which is slower but avoids the Neural Engine.
- **A sentence sounds wrong or is skipped**: also worth a **Copy diagnostics**.

## For whoever maintains this

- The web part of the app is built into `ios/App/App/public` by
  `npm run build:ios` (Vite build for the app, then `cap sync ios`). That folder
  and `ios/App/App/capacitor.config.json` are committed on purpose so the owner
  only needs Xcode. Run `npm run build:ios` after web changes and commit the
  result.
- Native code lives in `native/narrate-audio` (a local Capacitor plugin, linked
  by Swift Package Manager through `ios/App/CapApp-SPM/Package.swift`, which
  `cap sync` writes).
- `npm run test:ios-web` checks the web side of the app against a stand-in for
  the native plugin in a desktop browser. `node scripts/test-native-logic.mjs`
  checks the Swift files that need no Apple framework (`Passages.swift`,
  `BookPlan.swift`, `TextTools.swift`) against the website's TypeScript; it
  uses the `swiftc` that comes with Xcode. The rest of the Swift side can only
  be tested on the Mac and iPhone.
- How a book gets spoken: the page turns the text into sounds and plans the
  passages (`lib/tts/speech-plan.ts`), and `lib/tts/native/driver.ts` sends
  that to the native side in sections of about 80 sentences (`loadBook` or
  `setPlan`, then `sendSections`; the native side asks with a `needSections`
  event). The native side stores the plan next to the clips (`plan.json`),
  speaks each passage with FluidAudio, cuts it into sentences and plays them.
  `Passages.swift` is a copy of part of `lib/tts/passages.ts`: change both,
  and run the logic test.
- Files per book and voice: `<passage>.<n>.m4a` with `<passage>.<n>.json`
  (word times, and how much silence is at each end), and `plan.json`. Files
  named `<hex>-<hex>` are from before passages and are removed when the book
  is opened.
- "Copy diagnostics" has an `aac-check` line for the first three clips of each
  launch. `shift` should be 0 (within 8): it means the word highlight and the
  pauses match the stored audio. `one-by-one` lines mean a passage couldn't be
  cut into sentences and was spoken one sentence at a time.
- "Prepare on the Mac, send to the iPhone": the native side is
  `BookPackage.swift` (the `.narratebook` file: a ZIP with stored entries,
  `manifest.json`, `book.json`, `extras.json`, `plan.json`,
  `clips/<passage>.<n>.m4a|.json`, named exactly as `ClipStore` stores them) and the `prepareBook`,
  `exportBook`, `shareExport`, `importBook`, `takeImportedBooks` and
  `finishImport` plugin methods; the web side is
  `lib/tts/native/book-package.ts`. The file type (`com.arsamkhalilzad.narrate.book`,
  extension `narratebook`) is declared in `ios/App/App/Info.plist`. Bump
  `BookPackage.formatVersion` if the layout changes in a way older apps can't
  read: they then refuse the file with a plain message. Format 2 is the first
  with passages; format 1 files are refused.
