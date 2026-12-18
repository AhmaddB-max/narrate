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

## 11. Every 7 days: press Run again

A build made with a free Apple ID stops opening after 7 days. Your books,
saved narration and reading places are not lost.

1. Plug in the iPhone and open **App.xcodeproj** (step 4).
2. Check your iPhone is chosen at the top (step 7).
3. Click **Run** (▶︎).

## Getting a newer version of Narrate

Download the ZIP again (step 1), replace the old folder with the new one,
open **App.xcodeproj** from the new folder, and click **Run**. Your books and
saved narration stay on the iPhone.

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
  the native plugin in a desktop browser; the Swift side can only be tested on
  the Mac and iPhone.
