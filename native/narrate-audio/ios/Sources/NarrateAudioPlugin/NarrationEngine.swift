import AVFoundation
import Foundation
import UIKit

/// Owns everything about the book being narrated in the iPhone app: which
/// sentence is being heard, the playback queue, generating sentences ahead of the
/// listener (and the rest of the book, so it "saves itself"), the stored audio,
/// the audio session and the lock screen.
///
/// Energy (the same rules as the web player, lib/tts/power-policy.ts): generating
/// is what costs battery and heat, so read-ahead works in bursts (fill to about
/// four minutes of listening, then nothing until it's below a minute and a half),
/// the rest of the book is saved only when allowed (by default only while
/// charging), and both back off when iOS reports Low Power Mode or a warm device.
///
/// The web page only sends commands and mirrors events. That matters because iOS
/// suspends the page's JavaScript when the app is in the background or the screen
/// is locked; this class keeps going regardless.
///
/// Use from the main thread only. Long work (the voice model, writing files) runs
/// elsewhere and comes back here.
final class NarrationEngine {
    static let shared = NarrationEngine()

    enum PlayState: String {
        case idle, loading, playing, paused, ended, error
    }

    struct Book {
        let id: String
        let texts: [String]
        let hashes: [String]
        /// Pause after each sentence, in ms at 1× (longer after headings and paragraphs).
        let pauses: [Int]
        let chapters: [Int]
        let chapterTitles: [String]
        let title: String
        let author: String?
        let signature: String
        let unique: Set<String>
        /// Estimated start time of each sentence at 1× (and the end, at `count`).
        let starts: [Double]
        var count: Int { texts.count }
    }

    /// Events for the web page: (name, data).
    var emit: ((String, [String: Any]) -> Void)?

    let store = ClipStore()
    let model = VoiceModel()
    private lazy var player: AudioPlayer = {
        let p = AudioPlayer(format: store.format)
        p.onItemFinished = { [weak self] i in self?.itemFinished(i) }
        p.onEngineReset = { [weak self] why in self?.engineWasReset(why) }
        return p
    }()
    private let nowPlaying = NowPlaying()

    private(set) var book: Book?
    private var voice = VoiceModel.defaultVoice
    private var rate: Float = 1
    private var volume: Float = 1
    private(set) var index = 0
    private(set) var state: PlayState = .idle
    private var lastError: String?
    /// The listener wants sound (playing, or waiting for the next sentence).
    private var wantsPlay = false
    private var pausedByInterruption = false

    /// Sentences (by hash) stored for this book and voice.
    private var known = Set<String>()
    private var knownUnique = 0
    /// Sentences the model couldn't speak (no speakable text, or failed twice): played as a short silence.
    private var failed = Set<String>()
    private var failures: [String: Int] = [:]
    private var consecutiveFailures = 0
    /// First sentence not yet handed to the player.
    private var nextToSchedule = 0
    /// Resume this many frames into the sentence at `index` (after an interruption).
    private var resumeOffset = 0
    private var framesIntoSentence: Int64 = 0

    private var generator: Task<Void, Never>?
    private var inFlight: String?
    private var autosaveCursor = 0
    private var modelInfo: VoiceModel.Info?
    private var modelLoadRequested = false
    private var asideTask: Task<Void, Never>?
    private var pendingAside: ((Bool, String?) -> Void)?

    /// Runs only while playing (position, lock screen, topping up the queue).
    private var ticker: Timer?
    private var appActive = true
    /// Generating failed while the app was in the background (iOS may keep the
    /// Neural Engine from background apps); retried when the app is opened again.
    private var backgroundBlocked = false
    /// Generating in the background failed on the normal route once; use the
    /// processor-only copy of the model until the app is opened again.
    private var backgroundOnProcessor = false
    private var lastProgressEmit: TimeInterval = 0
    private var lastNowPlayingUpdate: TimeInterval = 0
    private var lastOfflineEmit: TimeInterval = 0
    private var engineStoppedTicks = 0
    private var started = false

    // MARK: Energy

    /// "Save the whole book in the background" (Settings → Voice), kept here so it applies
    /// while the page is asleep.
    enum BackgroundSave: String {
        case charging, always, never
    }
    private static let backgroundSaveKey = "narrate.backgroundSave"
    private var backgroundSave =
        BackgroundSave(rawValue: UserDefaults.standard.string(forKey: NarrationEngine.backgroundSaveKey) ?? "") ?? .charging
    /// Books the person asked to save now ("Save now anyway"): the charger rule doesn't apply (this launch).
    private var forcedSave = Set<String>()
    private var charging = false
    private var lowPower = false
    private var thermal: ProcessInfo.ThermalState = .nominal
    /// Read-ahead is filling (true) or resting until the low-water mark (false).
    private var refilling = true
    /// Don't start another non-urgent sentence before this (rests when the device is warm).
    private var restUntil: Date?
    /// The generator's wait, cut short by `poke()` when something changes.
    private var wakeWaiter: CheckedContinuation<Void, Never>?
    /// Counters for diagnostics (this launch).
    private var aheadWork: Double = 0
    private var backgroundWork: Double = 0
    private var aheadCount = 0
    private var backgroundCount = 0
    private var listening: Double = 0
    private var listeningSince: Date?
    private var refills = 0
    private var fulls = 0
    private var lastBurst: String = "none"

    // MARK: Mac ("Prepare whole book now")

    /// Running as the iPhone app on an Apple-silicon Mac ("Designed for iPhone"). There the
    /// page is never suspended, the Mac is (normally) plugged in, and whole books are
    /// prepared at full speed to be sent to the iPhone (BookPackage).
    let onMac = ProcessInfo.processInfo.isiOSAppOnMac
    /// Books to generate completely, now, as fast as the chip allows: no charger rule, no
    /// Low Power Mode hold, no rests; only a seriously hot chip makes it wait. Remembered,
    /// so preparing carries on when the book is opened again (e.g. after a crash).
    private static let preparingKey = "narrate.preparing"
    private var preparing = Set(UserDefaults.standard.stringArray(forKey: NarrationEngine.preparingKey) ?? [])
    /// Keeps the Mac (or iPhone) from idle sleep and App Nap while a book is being prepared.
    private var prepareActivity: NSObjectProtocol?
    private var prepareStarted: Date?
    private var prepareStartDone = 0
    /// Measured work per byte of sentence text (smoothed), for "time left".
    private var secondsPerByte: Double?
    /// Sentences (by hash) with nothing to say, stored as markers so they count as done.
    private var skipped = Set<String>()

    /// Generating counts as foreground work: on the Mac the app is never really in the background.
    private var foreground: Bool { appActive || onMac }

    /// Listening time (seconds, at the current speed) to keep ready, and how long to rest
    /// between sentences (as a multiple of the work the last one took).
    private struct Targets {
        let high: Double
        let low: Double
        let restFactor: Double
        /// Only the sentence about to play (critical heat).
        let nextOnly: Bool
    }

    private init() {}

    // MARK: - Setup

    /// Called once when the plugin loads.
    func start() {
        guard !started else { return }
        started = true
        configureSession()
        let nc = NotificationCenter.default
        let session = AVAudioSession.sharedInstance()
        _ = nc.addObserver(forName: AVAudioSession.interruptionNotification, object: session, queue: .main) { [weak self] n in
            self?.handleInterruption(n)
        }
        _ = nc.addObserver(forName: AVAudioSession.routeChangeNotification, object: session, queue: .main) { [weak self] n in
            self?.handleRouteChange(n)
        }
        _ = nc.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: session, queue: .main) { [weak self] _ in
            self?.mediaServicesReset()
        }
        _ = nc.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
            self?.becameActive()
        }
        _ = nc.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { [weak self] _ in
            self?.resignedActive()
        }
        _ = nc.addObserver(forName: UIApplication.willTerminateNotification, object: nil, queue: .main) { [weak self] _ in
            self?.savePosition()
            NativeLog.shared.flush()
        }
        nowPlaying.install(
            NowPlaying.Handlers(
                play: { [weak self] in self?.play() },
                pause: { [weak self] in self?.pause() },
                toggle: { [weak self] in
                    guard let self else { return }
                    if self.wantsPlay { self.pause() } else { self.play() }
                },
                nextParagraph: { [weak self] in self?.skipParagraph(forward: true) },
                previousParagraph: { [weak self] in self?.skipParagraph(forward: false) }
            ))
        let observer = makeModelObserver()
        let model = self.model
        Task { await model.setObserver(observer) }
        // Charging, Low Power Mode and heat decide how much is generated.
        UIDevice.current.isBatteryMonitoringEnabled = true
        _ = nc.addObserver(forName: UIDevice.batteryStateDidChangeNotification, object: nil, queue: .main) { [weak self] _ in
            self?.powerChanged()
        }
        _ = nc.addObserver(forName: ProcessInfo.thermalStateDidChangeNotification, object: nil, queue: .main) { [weak self] _ in
            self?.powerChanged()
        }
        _ = nc.addObserver(forName: Notification.Name.NSProcessInfoPowerStateDidChange, object: nil, queue: .main) { [weak self] _ in
            self?.powerChanged()
        }
        readPower()
        NativeLog.shared.log(
            "app-start", nil,
            [
                "os": UIDevice.current.systemVersion, "model": UIDevice.current.model, "charging": charging, "lowPower": lowPower,
                "thermal": Self.thermalName(thermal), "backgroundSave": backgroundSave.rawValue, "onMac": onMac,
                "preparing": preparing.count,
            ])
    }

    private func makeModelObserver() -> @Sendable (VoiceModel.Info) -> Void {
        { [weak self] info in
            DispatchQueue.main.async { self?.modelChanged(info) }
        }
    }

    private func configureSession() {
        do {
            try AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio, options: [])
        } catch {
            NativeLog.shared.log("error", "Audio session category: \(error.localizedDescription)")
        }
    }

    private func activateSession() {
        do {
            try AVAudioSession.sharedInstance().setActive(true)
        } catch {
            NativeLog.shared.log("error", "Audio session activation: \(error.localizedDescription)")
        }
    }

    // MARK: - Book

    struct LoadRequest {
        let bookId: String
        let texts: [String]
        /// Extra key per sentence for its stored audio ("" for none), see TextTools.clipHash.
        let cacheKeys: [String]
        let pauses: [Int]
        let chapters: [Int]
        let chapterTitles: [String]
        let title: String
        let author: String?
        let startIndex: Int
        /// When the page last saved its position (epoch ms); the newer of it and ours wins.
        let startUpdatedAt: Double
        let voice: String
        let rate: Float
        let volume: Float
    }

    func load(_ r: LoadRequest) -> [String: Any] {
        let hashes = r.texts.indices.map { i in
            TextTools.clipHash(r.texts[i], cacheKey: i < r.cacheKeys.count ? r.cacheKeys[i] : "")
        }
        let signature = TextTools.hash(hashes.joined(separator: "|"))
        setRateValue(r.rate)
        setVolumeValue(r.volume)
        // The same book is already here (e.g. the page was reloaded while narration
        // kept playing): keep going, just report where we are.
        if let b = book, b.id == r.bookId, b.signature == signature {
            if r.voice != voice { setVoice(r.voice) }
            return snapshot()
        }
        stopPlayback(newState: .idle)
        var starts: [Double] = []
        starts.reserveCapacity(r.texts.count + 1)
        var t = 0.0
        for (i, text) in r.texts.enumerated() {
            starts.append(t)
            t += TextTools.estimatedSeconds(text, pauseMs: i < r.pauses.count ? r.pauses[i] : 0)
        }
        starts.append(t)
        let b = Book(
            id: r.bookId, texts: r.texts, hashes: hashes,
            pauses: r.texts.indices.map { $0 < r.pauses.count ? r.pauses[$0] : 0 },
            chapters: r.texts.indices.map { $0 < r.chapters.count ? r.chapters[$0] : 0 },
            chapterTitles: r.chapterTitles, title: r.title, author: r.author, signature: signature, unique: Set(hashes),
            starts: starts)
        book = b
        voice = VoiceModel.voices.contains(r.voice) ? r.voice : VoiceModel.defaultVoice
        failed.removeAll()
        failures.removeAll()
        consecutiveFailures = 0
        lastError = nil
        reloadKnown()
        index = resolveStart(b, requested: r.startIndex, requestedAt: r.startUpdatedAt)
        nextToSchedule = index
        resumeOffset = 0
        autosaveCursor = index
        state = .idle
        refilling = true
        NativeLog.shared.log("book-load", nil, ["sentences": b.count, "stored": knownUnique, "at": index])
        if preparing.contains(b.id) {
            if knownUnique < b.unique.count {
                // "Prepare whole book now" was under way when the book was closed (or the app quit): carry on.
                forcedSave.insert(b.id)
                setAutosavePaused(b.id, false)
                beginPrepareRun(b)
                NativeLog.shared.log("prepare-resume", nil, ["done": knownUnique, "total": b.unique.count])
            } else {
                preparing.remove(b.id)
                persistPreparing()
            }
        }
        updatePrepareActivity()
        stateChanged()
        updateNowPlaying(force: true)
        ensureGenerator()
        poke()
        if !(modelInfo?.status == .ready) && (knownUnique < b.unique.count) { requestModel() }
        emitOffline(force: true)
        return snapshot()
    }

    func unload() {
        savePosition()
        stopPlayback(newState: .idle)
        book = nil
        known.removeAll()
        skipped.removeAll()
        knownUnique = 0
        nowPlaying.clear()
        updatePrepareActivity()
        emitState()
    }

    private func stopPlayback(newState: PlayState) {
        wantsPlay = false
        pausedByInterruption = false
        player.reset()
        state = newState
        stateChanged()
    }

    /// Our own saved place wins if it's newer than the page's (the page can't save while suspended).
    private func resolveStart(_ b: Book, requested: Int, requestedAt: Double) -> Int {
        let fallback = min(max(0, requested), max(0, b.count - 1))
        guard let saved = UserDefaults.standard.dictionary(forKey: positionKey(b.id)),
            let i = saved["i"] as? Int, let h = saved["h"] as? String, let t = saved["t"] as? Double
        else { return fallback }
        guard t * 1000 > requestedAt else { return fallback }
        if i >= 0, i < b.count, b.hashes[i] == h { return i }
        // The book was edited: look for the same sentence nearby, closest first.
        for distance in 1...300 {
            for j in [i - distance, i + distance] where j >= 0 && j < b.count && b.hashes[j] == h {
                return j
            }
        }
        return fallback
    }

    private func positionKey(_ id: String) -> String { "narrate.position." + id }

    private func savePosition() {
        guard let b = book, index >= 0, index < b.count else { return }
        let place: [String: Any] = ["i": index, "h": b.hashes[index], "t": Date().timeIntervalSince1970]
        UserDefaults.standard.set(place, forKey: positionKey(b.id))
    }

    private func reloadKnown() {
        guard let b = book else { return }
        known = store.knownHashes(book: b.id, voice: voice)
        // Sentences with nothing to say (e.g. a lone dash), found earlier: played as a short silence.
        skipped = store.skippedHashes(book: b.id, voice: voice).subtracting(known)
        failed.formUnion(skipped)
        knownUnique = b.unique.reduce(0) { $0 + (known.contains($1) || skipped.contains($1) ? 1 : 0) }
    }

    /// Clips for this book were added from outside (an imported .narratebook): count them.
    func clipsImported(bookId: String, voice v: String) {
        guard let b = book, b.id == bookId, v == voice else { return }
        reloadKnown()
        NativeLog.shared.log("clips-imported", nil, ["stored": knownUnique, "total": b.unique.count])
        if knownUnique >= b.unique.count && wantsPlay { feed() }
        poke()
        emitOffline(force: true)
    }

    // MARK: - Transport

    func play(at requested: Int? = nil) {
        guard let b = book, b.count > 0 else { return }
        pausedByInterruption = false
        if let i = requested, i != index {
            resetQueue(at: i)
        } else if state == .ended {
            resetQueue(at: 0)
        }
        wantsPlay = true
        lastError = nil
        consecutiveFailures = 0
        if modelInfo?.status == .error {
            // Pressing play is also "try again" after a failed download.
            modelLoadRequested = false
            requestModel()
        }
        activateSession()
        if !player.items.isEmpty {
            if startAudio() {
                player.play()
                setState(.playing)
            }
        } else {
            feed()
        }
        ensureGenerator()
        poke()
        updateNowPlaying(force: true)
    }

    func pause(byInterruption: Bool = false) {
        guard book != nil else { return }
        if let p = player.position() { framesIntoSentence = p.frames }
        wantsPlay = false
        pausedByInterruption = byInterruption
        player.pause()
        setState(.paused)
        savePosition()
        updateNowPlaying(force: true)
    }

    /// Jump to a sentence. Keeps playing if we were (or if `play` says so).
    func seek(to i: Int, play shouldPlay: Bool?) {
        guard let b = book, b.count > 0 else { return }
        let keep = shouldPlay ?? wantsPlay
        resetQueue(at: min(max(0, i), b.count - 1))
        if keep {
            play()
        } else {
            wantsPlay = false
            setState(state == .idle ? .idle : .paused)
            emitProgress(force: true)
            updateNowPlaying(force: true)
        }
    }

    private func skipParagraph(forward: Bool) {
        guard let b = book else { return }
        let target = forward ? TextTools.nextBlockStart(index, pauses: b.pauses) : TextTools.prevBlockStart(index, pauses: b.pauses)
        seek(to: target, play: nil)
    }

    private func resetQueue(at i: Int, offset: Int = 0) {
        player.reset()
        index = i
        nextToSchedule = i
        resumeOffset = offset
        framesIntoSentence = Int64(offset)
        autosaveCursor = i
        savePosition()
        emitProgress(force: true)
        poke()
    }

    /// Make sure the audio engine runs; rebuilds it once if it won't start.
    private func startAudio() -> Bool {
        do {
            try player.startEngine()
            return true
        } catch {
            NativeLog.shared.log("error", "Couldn't start audio: \(error.localizedDescription); rebuilding")
        }
        // Rebuilding drops the queue; requeue from the current sentence.
        player.rebuild()
        player.setRate(rate)
        player.setVolume(volume)
        let back = Int(ClipStore.sampleRate * 0.4)
        let offset = max(0, Int(framesIntoSentence) - back)
        nextToSchedule = index
        resumeOffset = offset
        do {
            try player.startEngine()
            feedQueueOnly()
            return !player.items.isEmpty
        } catch {
            NativeLog.shared.log("error", "Audio still won't start: \(error.localizedDescription)")
            fail("Audio couldn't start on this device. Press play to try again.")
            return false
        }
    }

    func setRate(_ r: Float) {
        setRateValue(r)
        updateNowPlaying(force: true)
    }

    private func setRateValue(_ r: Float) {
        rate = min(4, max(0.25, r))
        player.setRate(rate)
    }

    func setVolume(_ v: Float) { setVolumeValue(v) }

    private func setVolumeValue(_ v: Float) {
        volume = min(1, max(0, v))
        player.setVolume(volume)
    }

    func setVoice(_ v: String) {
        let next = VoiceModel.voices.contains(v) ? v : VoiceModel.defaultVoice
        guard next != voice else { return }
        voice = next
        failed.removeAll()
        failures.removeAll()
        reloadKnown()
        NativeLog.shared.log("voice", next)
        refilling = true
        guard book != nil else { return }
        let wasPlaying = wantsPlay
        resetQueue(at: index)
        if wasPlaying { play() }
        emitOffline(force: true)
    }

    func setRouting(_ r: VoiceModel.Routing) {
        Task { [weak self] in
            guard let self else { return }
            await self.model.setRouting(r)
            DispatchQueue.main.async {
                self.modelLoadRequested = false
                if self.book != nil { self.requestModel() }
            }
        }
    }

    // MARK: - Feeding the player

    /// Hand the player every sentence that's ready, keeping about a minute queued,
    /// and start it (or report that we're waiting).
    private func feed() {
        guard let b = book, wantsPlay else { return }
        feedQueueOnly()
        if !player.items.isEmpty {
            if !player.isPlaying || !player.isEngineRunning {
                activateSession()
                guard startAudio() else { return }
                player.play()
            }
            if player.isPlaying { setState(.playing) }
        } else if nextToSchedule >= b.count {
            finish()
        } else {
            // Waiting for the sentence to be generated (or the model to load).
            index = nextToSchedule
            if state != .loading { NativeLog.shared.log("waiting", nil, ["at": index, "model": modelInfo?.status.rawValue ?? "?"]) }
            setState(.loading)
            if modelInfo?.status == .error && !modelLoadRequested {
                fail(modelInfo?.error ?? "The narrator voice couldn't load.")
            } else {
                requestModel()
            }
        }
    }

    private func feedQueueOnly() {
        guard let b = book else { return }
        while nextToSchedule < b.count && player.secondsQueuedAhead() < 60 {
            let i = nextToSchedule
            let h = b.hashes[i]
            let pauseFrames = Int(Double(b.pauses[i]) / 1000 * ClipStore.sampleRate)
            if failed.contains(h) {
                try? player.schedule(index: i, samples: [], pauseFrames: pauseFrames, store: store)
                nextToSchedule += 1
                continue
            }
            guard known.contains(h), let url = store.existing(book: b.id, voice: voice, hash: h) else { break }
            do {
                let samples = try store.readSamples(url)
                let offset = (i == index) ? resumeOffset : 0
                try player.schedule(index: i, samples: samples, pauseFrames: pauseFrames, offset: offset, store: store)
                if i == index { resumeOffset = 0 }
                nextToSchedule += 1
            } catch {
                // A damaged file: forget it so it's made again.
                NativeLog.shared.log("error", "A stored sentence couldn't be read; making it again", ["at": i, "error": error.localizedDescription])
                store.remove(url)
                known.remove(h)
                knownUnique = max(0, knownUnique - 1)
                break
            }
        }
    }

    private func itemFinished(_ i: Int) {
        guard let b = book else { return }
        if player.items.isEmpty {
            if nextToSchedule >= b.count {
                finish()
            } else {
                // Ran out of prepared audio: rewind the clock and wait for the next sentence.
                player.reset()
                if wantsPlay { feed() }
            }
        } else {
            feed()
        }
    }

    private func finish() {
        guard let b = book else { return }
        wantsPlay = false
        player.reset()
        index = max(0, b.count - 1)
        nextToSchedule = index
        setState(.ended)
        savePosition()
        emitProgress(force: true)
        updateNowPlaying(force: true)
        NativeLog.shared.log("ended")
    }

    private func fail(_ message: String) {
        wantsPlay = false
        player.reset()
        nextToSchedule = index
        lastError = message
        setState(.error)
        updateNowPlaying(force: true)
    }

    // MARK: - Generating ahead ("saves itself")

    /// One loop makes every sentence, one at a time. When there's nothing to do it sleeps
    /// until something changes (`poke()`): no polling while the read-ahead rests.
    private func ensureGenerator() {
        guard generator == nil else { return }
        generator = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                guard let self else { return }
                if let job = self.nextJob() {
                    if !job.urgent, let until = self.restUntil, until.timeIntervalSinceNow > 0 {
                        await self.sleepUntilPoked(until.timeIntervalSinceNow)
                        continue
                    }
                    let started = Date()
                    await self.generate(job)
                    self.generated(job, seconds: Date().timeIntervalSince(started))
                } else {
                    // Resting: woken by playback moving on, a seek, a setting, the charger…
                    await self.sleepUntilPoked(5)
                }
            }
        }
    }

    @MainActor
    private func sleepUntilPoked(_ seconds: Double) async {
        guard seconds > 0 else { return }
        await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in
            self.wakeWaiter?.resume()
            self.wakeWaiter = c
            DispatchQueue.main.asyncAfter(deadline: .now() + seconds) { [weak self] in self?.poke() }
        }
    }

    /// Something changed that may mean work: wake the generator if it's waiting.
    private func poke() {
        guard let c = wakeWaiter else { return }
        wakeWaiter = nil
        c.resume()
    }

    /// Counters, and a rest before the next sentence when the device is warm.
    private func generated(_ job: Job, seconds: Double) {
        let bytes = Double(max(1, job.text.utf8.count))
        secondsPerByte = secondsPerByte.map { $0 * 0.9 + (seconds / bytes) * 0.1 } ?? seconds / bytes
        if job.ahead {
            aheadWork += seconds
            aheadCount += 1
        } else {
            backgroundWork += seconds
            backgroundCount += 1
        }
        if preparing.contains(job.bookId) {
            // "Prepare whole book now": no rests (a seriously hot chip holds it in saveHold instead).
            restUntil = nil
            finishPreparingIfDone()
            return
        }
        var factor = targets().restFactor
        // Saving the rest of the book while merely warm: let the chip breathe between sentences.
        if !job.ahead && thermal == .fair { factor = max(factor, 0.5) }
        restUntil = factor > 0 && !job.urgent ? Date().addingTimeInterval(min(8, seconds * factor)) : nil
    }

    private struct Job {
        let index: Int
        let hash: String
        let text: String
        let bookId: String
        let voice: String
        let ahead: Bool
        /// Needed to keep playing now: never waits for a rest.
        var urgent: Bool = false
    }

    private func autosavePaused(_ id: String) -> Bool {
        (UserDefaults.standard.dictionary(forKey: "narrate.autosavePaused")?[id] as? Bool) ?? false
    }

    private func setAutosavePaused(_ id: String, _ paused: Bool) {
        var d = UserDefaults.standard.dictionary(forKey: "narrate.autosavePaused") ?? [:]
        if paused { d[id] = true } else { d.removeValue(forKey: id) }
        UserDefaults.standard.set(d, forKey: "narrate.autosavePaused")
    }

    /// What to generate next:
    ///  0. the sentence about to play, at once (whatever else is going on);
    ///  1. read-ahead in bursts: fill to the high-water mark, then nothing until what's
    ///     ready drops below the low-water mark (only while the listener wants sound;
    ///     paused, just the next sentence is kept ready so play starts at once);
    ///  2. the rest of the book (unless saving is paused for it or held: by default
    ///     only while charging, never in Low Power Mode or when the iPhone is hot),
    ///     from the listener's place onwards and then from the start.
    private func nextJob() -> Job? {
        guard let b = book, b.count > 0 else { return nil }
        guard modelInfo?.status == .ready else { return nil }
        if backgroundBlocked && !foreground { return nil }
        if consecutiveFailures >= 6 { return nil }
        func job(_ i: Int, ahead: Bool, urgent: Bool = false) -> Job {
            Job(index: i, hash: b.hashes[i], text: b.texts[i], bookId: b.id, voice: voice, ahead: ahead, urgent: urgent)
        }
        func needs(_ i: Int) -> Bool {
            let h = b.hashes[i]
            return !known.contains(h) && !failed.contains(h) && h != inFlight
        }
        let t = targets()
        let start = min(max(0, index), b.count - 1)
        let ready = bufferedAhead(b, from: start, limit: t.high + 30)

        // 0. The sentence about to play.
        if let m = ready.missing, needs(m), state == .loading || ready.seconds < 20 || !wantsPlay {
            if wantsPlay || m <= start + 1 { return job(m, ahead: true, urgent: wantsPlay) }
        }

        // 1. Read-ahead, in bursts (only while listening).
        if wantsPlay && !t.nextOnly {
            if refilling && ready.seconds >= t.high {
                refilling = false
                fulls += 1
                lastBurst = "full at \(Self.secs(ready.seconds)) s"
                NativeLog.shared.log("readahead-full", nil, ["buffer": Self.secs(ready.seconds), "high": Int(t.high), "at": index])
            } else if !refilling && ready.seconds < t.low {
                refilling = true
                refills += 1
                lastBurst = "refill at \(Self.secs(ready.seconds)) s"
                NativeLog.shared.log("readahead-refill", nil, ["buffer": Self.secs(ready.seconds), "low": Int(t.low), "at": index])
            }
            if refilling, let m = ready.missing {
                let from = b.starts[start]
                var i = m
                while i < b.count && (b.starts[i] - from) / Double(rate) < t.high {
                    if needs(i) { return job(i, ahead: true) }
                    i += 1
                }
            }
        }

        // 2. The rest of the book, only when it's cheap (and never mid-burst).
        if wantsPlay && refilling && ready.missing != nil { return nil }
        guard saveHold(b.id) == nil, knownUnique < b.unique.count else { return nil }
        if autosaveCursor < start { autosaveCursor = start }
        while autosaveCursor < b.count {
            if needs(autosaveCursor) { return job(autosaveCursor, ahead: false) }
            autosaveCursor += 1
        }
        for k in 0..<min(index, b.count) where needs(k) {
            return job(k, ahead: false)
        }
        return nil
    }

    /// Listening time (seconds at the current speed, estimated from the text) ready from
    /// sentence `from` on, and the first sentence that isn't ready (nil: ready to the end).
    private func bufferedAhead(_ b: Book, from: Int, limit: Double) -> (seconds: Double, missing: Int?) {
        let speed = Double(max(0.25, rate))
        var i = from
        while i < b.count {
            let h = b.hashes[i]
            let secs = (b.starts[i] - b.starts[from]) / speed
            if !(known.contains(h) || failed.contains(h)) { return (secs, i) }
            if secs > limit { return (secs, nil) }
            i += 1
        }
        return (.infinity, nil)
    }

    /// How much to keep ready, given Low Power Mode and heat (same numbers as the web's power-policy.ts).
    private func targets() -> Targets {
        if thermal == .critical { return Targets(high: 0, low: 0, restFactor: 2, nextOnly: true) }
        if thermal == .serious { return Targets(high: 60, low: 25, restFactor: 1, nextOnly: false) }
        if lowPower { return Targets(high: 120, low: 45, restFactor: 0, nextOnly: false) }
        return Targets(high: 240, low: 90, restFactor: 0, nextOnly: false)
    }

    /// Why saving the rest of a book should wait (nil: go ahead).
    private func saveHold(_ id: String) -> String? {
        if autosavePaused(id) { return "paused" }
        if preparing.contains(id) {
            // Full speed, plugged in or not, Low Power Mode or not; only real heat waits.
            return thermal == .serious || thermal == .critical ? "thermal" : nil
        }
        let forced = forcedSave.contains(id)
        if !forced && backgroundSave == .never { return "setting" }
        if !forced && backgroundSave == .charging && !charging { return "charger" }
        if lowPower { return "low-power" }
        if thermal == .serious || thermal == .critical { return "thermal" }
        return nil
    }

    /// Seconds for the log ("end" when everything to the end of the book is ready).
    private static func secs(_ x: Double) -> String {
        x.isFinite ? String(Int(x.rounded())) : "end"
    }

    // MARK: - Power

    private static func thermalName(_ t: ProcessInfo.ThermalState) -> String {
        switch t {
        case .nominal: return "nominal"
        case .fair: return "fair"
        case .serious: return "serious"
        case .critical: return "critical"
        @unknown default: return "unknown"
        }
    }

    private func readPower() {
        let battery = UIDevice.current.batteryState
        charging = battery == .charging || battery == .full
        // A Mac: on mains power unless it reports running on battery (a desktop Mac, or one
        // UIKit can't read, reports `.unknown`).
        if onMac { charging = battery != .unplugged }
        lowPower = ProcessInfo.processInfo.isLowPowerModeEnabled
        thermal = ProcessInfo.processInfo.thermalState
    }

    /// Charger, Low Power Mode or heat changed: log it, re-plan, tell the page.
    private func powerChanged() {
        let before = (charging, lowPower, thermal)
        readPower()
        guard before.0 != charging || before.1 != lowPower || before.2 != thermal else { return }
        NativeLog.shared.log(
            "power", nil, ["charging": charging, "lowPower": lowPower, "thermal": Self.thermalName(thermal)])
        if thermal != .nominal && thermal != .fair { restUntil = nil }
        poke()
        emitOffline(force: true)
    }

    /// From the page: Settings → Voice → "Save the whole book in the background".
    func setBackgroundSave(_ value: String) {
        let next = BackgroundSave(rawValue: value) ?? .charging
        guard next != backgroundSave else { return }
        backgroundSave = next
        UserDefaults.standard.set(next.rawValue, forKey: Self.backgroundSaveKey)
        NativeLog.shared.log("background-save", next.rawValue, ["charging": charging])
        poke()
        emitOffline(force: true)
    }

    /// Runs on the main actor (the model works on its own actor; the file is written
    /// off the main thread), so every change to this object happens on the main thread.
    @MainActor
    private func generate(_ job: Job) async {
        inFlight = job.hash
        defer { inFlight = nil }
        let store = self.store
        do {
            let clip = try await model.synthesize(text: job.text, voice: job.voice, processorOnly: !foreground && backgroundOnProcessor)
            let samples = clip.samples
            let timing = clip.timing
            guard book?.id == job.bookId, voice == job.voice else { return }
            if samples.isEmpty {
                failed.insert(job.hash)
                // Remembered (and sent with the book), so it counts as done and is never tried again.
                store.markSkipped(book: job.bookId, voice: job.voice, hash: job.hash)
                if skipped.insert(job.hash).inserted, !known.contains(job.hash), book?.unique.contains(job.hash) == true { knownUnique += 1 }
                NativeLog.shared.log("unspeakable", nil, ["at": job.index, "chars": job.text.count])
            } else {
                let (bookId, voice, hash) = (job.bookId, job.voice, job.hash)
                _ = try await Task.detached(priority: .userInitiated) {
                    // Timings first: once the audio exists, the page may ask for them.
                    if let timing { store.writeTiming(timing, book: bookId, voice: voice, hash: hash) }
                    try store.write(samples: samples, book: bookId, voice: voice, hash: hash)
                }.value
                guard book?.id == job.bookId, self.voice == job.voice else { return }
                if known.insert(job.hash).inserted, book?.unique.contains(job.hash) == true { knownUnique += 1 }
            }
            consecutiveFailures = 0
            failures[job.hash] = nil
            clipReady(job.index)
        } catch is CancellationError {
            return
        } catch {
            let message = VoiceModel.describe(error)
            if !foreground {
                // iOS can keep background apps off the Neural Engine and the graphics chip.
                // First try the processor; if that fails too, playback continues from what's
                // prepared and generating resumes when the app is opened.
                if !backgroundOnProcessor {
                    backgroundOnProcessor = true
                    NativeLog.shared.log("background-generation-processor", message)
                } else {
                    if !backgroundBlocked { NativeLog.shared.log("background-generation-blocked", message) }
                    backgroundBlocked = true
                }
                return
            }
            consecutiveFailures += 1
            let n = (failures[job.hash] ?? 0) + 1
            failures[job.hash] = n
            NativeLog.shared.log("error", "Sentence failed: \(message)", ["at": job.index, "chars": job.text.count, "try": n])
            if n >= 2 { failed.insert(job.hash) }
            if consecutiveFailures >= 6 {
                NativeLog.shared.log("model-error", "Several sentences in a row failed; stopping generation")
                if wantsPlay && player.items.isEmpty { fail("The narrator voice stopped working. Press play to try again.") }
            }
            if wantsPlay && player.items.isEmpty { feed() }
        }
    }

    private func clipReady(_ i: Int) {
        if wantsPlay && (state == .loading || player.secondsQueuedAhead() < 60) { feed() }
        emitOffline(force: false)
    }

    private func requestModel() {
        guard !modelLoadRequested else { return }
        if modelInfo?.status == .ready { return }
        modelLoadRequested = true
        // Ask for a little extra time if the app is sent to the background mid-download.
        let bg = BackgroundTask(name: "narrate-model")
        let model = self.model
        let observer = makeModelObserver()
        Task { [weak self] in
            await model.setObserver(observer)
            do {
                try await model.prepare()
            } catch {
                DispatchQueue.main.async { self?.modelLoadRequested = false }
            }
            // Report the outcome even if the model was already loaded (no change to observe).
            let info = await model.info()
            DispatchQueue.main.async {
                self?.modelChanged(info)
                bg.end()
            }
        }
    }

    /// Explicit "Download now" / retry from Settings.
    func prepareModel() {
        modelLoadRequested = false
        requestModel()
    }

    private func modelChanged(_ info: VoiceModel.Info) {
        modelInfo = info
        emit?("model", Self.modelDict(info))
        if info.status == .ready {
            consecutiveFailures = 0
            poke()
            if wantsPlay { feed() }
        } else if info.status == .error {
            modelLoadRequested = false
            if wantsPlay && player.items.isEmpty { fail(info.error ?? "The narrator voice couldn't load.") }
        }
        emitOffline(force: true)
    }

    static func modelDict(_ info: VoiceModel.Info) -> [String: Any] {
        var d: [String: Any] = ["status": info.status.rawValue, "progress": info.progress, "routing": info.routing.rawValue]
        if let e = info.error { d["error"] = e }
        if let s = info.speed { d["speed"] = s }
        return d
    }

    func modelSnapshot() async -> [String: Any] {
        Self.modelDict(await model.info())
    }

    // MARK: - Offline ("saves itself")

    func offlineInfo(_ id: String) -> [String: Any] {
        guard let b = book, b.id == id else {
            return [
                "bookId": id, "done": 0, "total": 0, "running": false, "paused": autosavePaused(id), "voice": voice,
                "preparing": preparing.contains(id),
            ]
        }
        let paused = autosavePaused(id)
        let complete = knownUnique >= b.unique.count
        let hold = saveHold(id)
        let running = !paused && !complete && hold == nil && modelInfo?.status != .error
        var d: [String: Any] = [
            "bookId": id, "done": knownUnique, "total": b.unique.count, "running": running, "paused": paused, "voice": voice,
        ]
        if let hold, hold != "paused", !complete { d["held"] = hold }
        if preparing.contains(id) && !complete {
            d["preparing"] = true
            // Time left from the measured speed of this device (seconds of work per byte of text).
            if let spb = secondsPerByte { d["etaSeconds"] = (Double(remainingBytes(b)) * spb).rounded() }
            if let started = prepareStarted {
                d["preparedThisRun"] = max(0, knownUnique - prepareStartDone)
                d["elapsedSeconds"] = Date().timeIntervalSince(started).rounded()
            }
        }
        return d
    }

    /// Text still to generate (bytes of the sentences not stored yet), for "time left".
    private func remainingBytes(_ b: Book) -> Int {
        var seen = Set<String>()
        var n = 0
        for (i, h) in b.hashes.enumerated() where !known.contains(h) && !failed.contains(h) && seen.insert(h).inserted {
            n += b.texts[i].utf8.count
        }
        return n
    }

    /// "Prepare whole book now" (the Mac): generate every sentence at full speed. The book
    /// must be open (it's generated from the text the page sent); it carries on if reopened.
    func prepareBook(_ id: String) {
        preparing.insert(id)
        persistPreparing()
        setAutosavePaused(id, false)
        forcedSave.insert(id)
        NativeLog.shared.log(
            "prepare-start", nil,
            ["onMac": onMac, "loaded": book?.id == id, "charging": charging, "lowPower": lowPower, "thermal": Self.thermalName(thermal)])
        if let b = book, b.id == id {
            consecutiveFailures = 0
            backgroundBlocked = false
            restUntil = nil
            beginPrepareRun(b)
            requestModel()
            ensureGenerator()
            poke()
        }
        updatePrepareActivity()
        emitOffline(force: true)
    }

    /// Pause (or cancel) preparing: everything made so far is kept; "Prepare" again continues.
    func stopPreparing(_ id: String) {
        let was = preparing.remove(id) != nil
        persistPreparing()
        setAutosavePaused(id, true)
        forcedSave.remove(id)
        if was { NativeLog.shared.log("prepare-stop", nil, ["done": book?.id == id ? knownUnique : -1]) }
        updatePrepareActivity()
        emitOffline(force: true)
    }

    private func beginPrepareRun(_ b: Book) {
        prepareStarted = Date()
        prepareStartDone = knownUnique
    }

    private func persistPreparing() {
        UserDefaults.standard.set(Array(preparing).sorted(), forKey: Self.preparingKey)
    }

    /// Every sentence is stored: preparing is finished.
    private func finishPreparingIfDone() {
        guard let b = book, preparing.contains(b.id), knownUnique >= b.unique.count else { return }
        preparing.remove(b.id)
        persistPreparing()
        let minutes = prepareStarted.map { Date().timeIntervalSince($0) / 60 } ?? 0
        NativeLog.shared.log(
            "prepare-done", nil, ["sentences": b.unique.count, "minutes": String(format: "%.1f", minutes), "speed": modelInfo?.speed ?? 0])
        prepareStarted = nil
        updatePrepareActivity()
        emitOffline(force: true)
    }

    /// While a book is being prepared, keep the system awake (and out of App Nap on the Mac);
    /// the display may still sleep. Let go as soon as it's done, paused or closed.
    private func updatePrepareActivity() {
        let want: Bool = {
            guard let b = book, preparing.contains(b.id) else { return false }
            return knownUnique < b.unique.count
        }()
        if want, prepareActivity == nil {
            prepareActivity = ProcessInfo.processInfo.beginActivity(options: [.userInitiated], reason: "Preparing a book for offline listening")
        } else if !want, let a = prepareActivity {
            ProcessInfo.processInfo.endActivity(a)
            prepareActivity = nil
        }
    }

    /// What "Send to iPhone" packs for a book: its current sentences when it's open in this
    /// voice (nil: every clip stored for it), and how much of it is prepared.
    func exportScope(_ id: String, voice v: String) -> (hashes: Set<String>?, sentences: Int?, prepared: Int?) {
        guard let b = book, b.id == id, v == voice else { return (nil, nil, nil) }
        return (b.unique, b.unique.count, knownUnique)
    }

    var currentVoice: String { voice }

    /// "Continue saving" (follow the setting again) or, with `force`, "Save now anyway".
    func saveOffline(_ id: String, force: Bool = false) {
        setAutosavePaused(id, false)
        if force {
            forcedSave.insert(id)
            NativeLog.shared.log("autosave-forced", nil, ["setting": backgroundSave.rawValue, "charging": charging])
        }
        if book?.id == id {
            consecutiveFailures = 0
            backgroundBlocked = false
            requestModel()
            ensureGenerator()
            poke()
        }
        emitOffline(force: true)
    }

    func stopSaving(_ id: String) {
        setAutosavePaused(id, true)
        forcedSave.remove(id)
        emitOffline(force: true)
    }

    func deleteBook(_ id: String) {
        if preparing.remove(id) != nil { persistPreparing() }
        if book?.id == id { unload() }
        store.deleteBook(id)
        UserDefaults.standard.removeObject(forKey: positionKey(id))
        setAutosavePaused(id, false)
    }

    // MARK: - Word timings

    /// The word timing data stored with a sentence's audio (Kokoro's phoneme durations, see
    /// VoiceModel.Synthesized), for the page's word-by-word highlight. Null until generated,
    /// and for audio made before timings were stored.
    func wordTimings(bookId: String, index: Int) -> [String: Any] {
        guard let b = book, b.id == bookId, index >= 0, index < b.count,
            let data = store.timing(book: b.id, voice: voice, hash: b.hashes[index]),
            let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        else { return ["timing": NSNull()] }
        return ["timing": json]
    }

    // MARK: - One-off texts (voice samples, explanations read aloud)

    func speak(text: String, voice v: String, completion: @escaping (Bool, String?) -> Void) {
        stopSpeaking()
        pendingAside = completion
        let chosen = VoiceModel.voices.contains(v) ? v : VoiceModel.defaultVoice
        asideTask = Task { @MainActor [weak self] in
            guard let self else { return }
            do {
                let samples = try await self.model.synthesize(text: text, voice: chosen).samples
                if Task.isCancelled { return }
                self.activateSession()
                try self.player.startEngine()
                try self.player.playAside(samples: samples, store: self.store) { [weak self] done in
                    self?.finishAside(done, nil)
                }
            } catch is CancellationError {
                return
            } catch {
                self.finishAside(false, VoiceModel.describe(error))
            }
        }
    }

    private func finishAside(_ done: Bool, _ error: String?) {
        let c = pendingAside
        pendingAside = nil
        c?(done, error)
    }

    func stopSpeaking() {
        asideTask?.cancel()
        asideTask = nil
        player.stopAside()
        finishAside(false, nil)
    }

    // MARK: - System events

    private func handleInterruption(_ n: Notification) {
        guard let raw = n.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
            let type = AVAudioSession.InterruptionType(rawValue: raw)
        else { return }
        switch type {
        case .began:
            NativeLog.shared.log("interruption", "began", ["playing": wantsPlay])
            if wantsPlay { pause(byInterruption: true) }
        case .ended:
            let opts = (n.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt).map(AVAudioSession.InterruptionOptions.init(rawValue:)) ?? []
            NativeLog.shared.log("interruption", "ended", ["resume": opts.contains(.shouldResume), "wasPlaying": pausedByInterruption])
            if pausedByInterruption && opts.contains(.shouldResume) {
                pausedByInterruption = false
                restartAfterSystemStop()
            }
        @unknown default:
            break
        }
    }

    /// The system stopped our audio (call, Siri, another app); start cleanly from where we were.
    private func restartAfterSystemStop() {
        let back = Int(ClipStore.sampleRate * 0.4)
        resetQueue(at: index, offset: max(0, Int(framesIntoSentence) - back))
        play()
    }

    private func handleRouteChange(_ n: Notification) {
        guard let raw = n.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt,
            let reason = AVAudioSession.RouteChangeReason(rawValue: raw)
        else { return }
        if reason == .oldDeviceUnavailable && wantsPlay {
            // Headphones unplugged or Bluetooth gone: pause rather than play out loud.
            NativeLog.shared.log("route", "headphones disconnected; pausing")
            pause()
        }
    }

    private func engineWasReset(_ why: String) {
        NativeLog.shared.log("engine-reset", why, ["playing": wantsPlay])
        if wantsPlay { restartAfterSystemStop() } else { resetQueue(at: index, offset: Int(framesIntoSentence)) }
    }

    private func mediaServicesReset() {
        NativeLog.shared.log("engine-reset", "media services were reset")
        configureSession()
        player.rebuild()
        player.setRate(rate)
        player.setVolume(volume)
        if wantsPlay { restartAfterSystemStop() } else { resetQueue(at: index) }
    }

    private func becameActive() {
        appActive = true
        if backgroundBlocked || backgroundOnProcessor {
            backgroundBlocked = false
            backgroundOnProcessor = false
            NativeLog.shared.log("background-generation-resumed")
            let model = self.model
            Task { await model.releaseBackgroundManager() }
        }
        readPower()
        poke()
        // The page was asleep: bring it up to date in one go.
        emitState()
        emitProgress(force: true)
        if let info = modelInfo { emit?("model", Self.modelDict(info)) }
        emitOffline(force: true)
    }

    private func resignedActive() {
        appActive = false
        savePosition()
        NativeLog.shared.flush()
    }

    // MARK: - Clock

    /// Every quarter second, only while playing (see `stateChanged`).
    private func tick() {
        guard let b = book, state == .playing else {
            stopTicker()
            return
        }
        if let p = player.position() {
            framesIntoSentence = p.frames
            if p.index != index {
                index = p.index
                savePosition()
                emitProgress(force: true)
                updateNowPlaying(force: true)
                // Playback moved on: the read-ahead may have dropped below its low-water mark.
                poke()
            } else {
                emitProgress(force: false)
            }
            // Top up the queue as it plays.
            if player.secondsQueuedAhead() < 30 && nextToSchedule < b.count { feed() }
        }
        // The engine stopped by itself while we should be playing (and no interruption
        // was reported): after two seconds, start again from where we were.
        if state == .playing && wantsPlay && !player.isEngineRunning {
            engineStoppedTicks += 1
            if engineStoppedTicks >= 8 {
                engineStoppedTicks = 0
                NativeLog.shared.log("stall", "audio engine stopped while playing")
                restartAfterSystemStop()
            }
        } else {
            engineStoppedTicks = 0
        }
        let now = Date().timeIntervalSince1970
        if now - lastNowPlayingUpdate > 10 { updateNowPlaying(force: false) }
    }

    // MARK: - Reporting

    private func setState(_ s: PlayState) {
        guard s != state || s == .error else { return }
        state = s
        stateChanged()
        emitState()
    }

    /// The clock runs only while playing (it used to wake the app four times a second
    /// whenever a book was open), and listening time is counted for diagnostics.
    private func stateChanged() {
        // Waiting for a sentence, starting, stopping: the generator re-plans at once.
        poke()
        if state == .playing {
            if ticker == nil {
                let t = Timer(timeInterval: 0.25, repeats: true) { [weak self] _ in self?.tick() }
                t.tolerance = 0.05
                RunLoop.main.add(t, forMode: .common)
                ticker = t
            }
            if listeningSince == nil { listeningSince = Date() }
        } else {
            stopTicker()
            if let since = listeningSince {
                listening += Date().timeIntervalSince(since)
                listeningSince = nil
            }
        }
    }

    private func stopTicker() {
        ticker?.invalidate()
        ticker = nil
    }

    private func emitState() {
        var d: [String: Any] = ["state": state.rawValue, "index": index]
        if let id = book?.id { d["bookId"] = id } else { d["bookId"] = NSNull() }
        if state == .error, let e = lastError { d["error"] = e }
        emit?("state", d)
    }

    /// Position updates only while the app is on screen (the page is asleep otherwise),
    /// at most twice a second (the page times the words in between itself); a full
    /// update is sent when it comes back and whenever the sentence changes.
    private func emitProgress(force: Bool) {
        guard let b = book, foreground else { return }
        let now = Date().timeIntervalSince1970
        if !force && now - lastProgressEmit < 0.5 { return }
        lastProgressEmit = now
        var position = 0.0
        var duration = 0.0
        if let p = player.position(), p.index == index {
            position = Double(p.frames) / ClipStore.sampleRate
            duration = Double(p.speechFrames) / ClipStore.sampleRate
        }
        emit?("progress", ["bookId": b.id, "index": index, "position": position, "duration": duration])
    }

    private func emitOffline(force: Bool) {
        guard let b = book, foreground || force else { return }
        let now = Date().timeIntervalSince1970
        if !force && now - lastOfflineEmit < 1 { return }
        lastOfflineEmit = now
        emit?("offline", offlineInfo(b.id))
    }

    private func updateNowPlaying(force: Bool) {
        guard let b = book, b.count > 0 else { return }
        lastNowPlayingUpdate = Date().timeIntervalSince1970
        let i = min(max(0, index), b.count - 1)
        let chapter = b.chapters[i]
        var first = i
        while first > 0 && b.chapters[first - 1] == chapter { first -= 1 }
        var last = i
        while last < b.count - 1 && b.chapters[last + 1] == chapter { last += 1 }
        let into = Double(framesIntoSentence) / ClipStore.sampleRate
        let elapsed = b.starts[i] - b.starts[first] + (state == .playing ? into : 0)
        let duration = b.starts[last + 1] - b.starts[first]
        nowPlaying.update(
            bookTitle: b.title, chapterTitle: chapter < b.chapterTitles.count ? b.chapterTitles[chapter] : nil, author: b.author,
            elapsed: elapsed, duration: duration, rate: rate, playing: state == .playing)
    }

    func snapshot() -> [String: Any] {
        var d: [String: Any] = ["state": state.rawValue, "index": index, "voice": voice]
        if let id = book?.id { d["bookId"] = id } else { d["bookId"] = NSNull() }
        if let e = lastError, state == .error { d["error"] = e }
        if let info = modelInfo { d["model"] = Self.modelDict(info) }
        return d
    }

    func diagnosticsContext() -> [String: Any] {
        let listened = listening + (listeningSince.map { Date().timeIntervalSince($0) } ?? 0)
        let minutes = listened / 60
        let work = aheadWork + backgroundWork
        let perMinute = minutes > 0.05 ? String(format: "%.1f", work / minutes) : "n/a"
        let aheadPerMinute = minutes > 0.05 ? String(format: "%.1f", aheadWork / minutes) : "n/a"
        var readyText = "-"
        if let b = book, b.count > 0 {
            let ready = bufferedAhead(b, from: min(max(0, index), b.count - 1), limit: 3600)
            readyText = ready.seconds.isFinite ? "\(Self.secs(ready.seconds)) s" : "to the end"
        }
        let t = targets()
        let phase = refilling ? "filling" : "resting"
        let held = book.flatMap { saveHold($0.id) } ?? "no"
        let workText = String(format: "%.0f", work)
        let aheadText = String(format: "%.0f", aheadWork)
        let savingText = String(format: "%.0f", backgroundWork)
        let minutesText = String(format: "%.1f", minutes)
        return [
            "energy": "generation \(workText) s (read-ahead \(aheadText) s / \(aheadCount) sentences, saving \(savingText) s / \(backgroundCount)) for \(minutesText) min of listening: \(perMinute) s per listening minute (read-ahead only \(aheadPerMinute))",
            "readAhead": "\(phase), ready \(readyText), target \(Int(t.high))/\(Int(t.low)) s, \(refills) refills / \(fulls) fulls, last \(lastBurst)",
            "power": "charging \(charging), low power \(lowPower), thermal \(Self.thermalName(thermal)), background save \(backgroundSave.rawValue), saving held: \(held)",
            "mac": onMac ? "yes (Designed for iPhone)" : "no",
            "preparing": book.map { preparing.contains($0.id) ? "yes, \(knownUnique)/\($0.unique.count)" : "no" } ?? "no",
            "modelLoads": modelInfo?.loads ?? 0,
            "state": state.rawValue,
            "at": "\(index)/\(book?.count ?? 0)",
            "voice": voice,
            "rate": rate,
            "stored": "\(knownUnique)/\(book?.unique.count ?? 0)",
            "queuedSeconds": Int(player.secondsQueuedAhead()),
            "model": modelInfo.map { "\($0.status.rawValue) \($0.routing.rawValue) speed \(String(format: "%.1f", $0.speed ?? 0))x" } ?? "not loaded",
            "appActive": appActive,
            "backgroundBlocked": backgroundBlocked,
            "backgroundOnProcessor": backgroundOnProcessor,
            "failedSentences": failed.count,
            "route": AVAudioSession.sharedInstance().currentRoute.outputs.map { $0.portType.rawValue }.joined(separator: ","),
        ]
    }
}

/// A UIKit background-task assertion that can be ended once from anywhere.
private final class BackgroundTask {
    private var id: UIBackgroundTaskIdentifier = .invalid
    private let lock = NSLock()

    init(name: String) {
        id = UIApplication.shared.beginBackgroundTask(withName: name) { [weak self] in self?.end() }
    }

    func end() {
        lock.lock()
        let current = id
        id = .invalid
        lock.unlock()
        if current != .invalid { UIApplication.shared.endBackgroundTask(current) }
    }
}
