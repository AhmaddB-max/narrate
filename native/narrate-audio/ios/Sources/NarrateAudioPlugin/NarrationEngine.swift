import AVFoundation
import Foundation
import UIKit

/// Owns everything about the book being narrated in the iPhone app: which
/// sentence is being heard, the playback queue, generating ahead of the
/// listener (and the rest of the book, so it "saves itself"), the stored audio,
/// the audio session and the lock screen.
///
/// Speech is made a passage at a time (two to five sentences in one go, so the melody
/// carries over) and cut into sentences, which is what everything else counts in. The page
/// plans the passages (lib/tts/native/speech.ts) and sends them section by section; they
/// are kept with the audio (BookPlan), so a book needs the page only once.
///
/// Energy (the same rules as the web player, lib/tts/power-policy.ts): generating
/// is what costs battery and heat, so read-ahead works in bursts (fill to about
/// four minutes of listening, then nothing until it's below a minute and a half),
/// the rest of the book is saved only when allowed (by default only while
/// charging), and both back off when iOS reports Low Power Mode or a warm device.
///
/// The web page only sends commands and mirrors events. That matters because iOS
/// suspends the page's JavaScript when the app is in the background or the screen
/// is locked; this class keeps going regardless, as far as the book's plan has arrived.
///
/// Use from the main thread only. Long work (the voice model, writing files) runs
/// elsewhere and comes back here. (`@unchecked`: that rule, not the compiler, keeps it safe.)
final class NarrationEngine: @unchecked Sendable {
    static let shared = NarrationEngine()

    enum PlayState: String {
        case idle, loading, playing, paused, ended, error
    }

    struct Book {
        let id: String
        /// Recognise a sentence again after the book was edited.
        let hashes: [String]
        /// The last sentence of a paragraph, and titles (for the lock-screen buttons and for starting).
        let ends: [Bool]
        let headings: [Bool]
        /// Length of each sentence guessed from its text.
        let guesses: [Double]
        let chapters: [Int]
        let chapterTitles: [String]
        let title: String
        let author: String?
        let signature: String
        var count: Int { hashes.count }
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

    /// How the book is spoken in this voice, and what of it is ready.
    private var audio: BookAudio?
    /// The page has confirmed that a plan found on disk is still how it would speak the book.
    private var planConfirmed = false
    /// What is in the player's queue: when each word of a sentence is said.
    private var queued: [Int: ClipTiming] = [:]
    /// Times a passage failed, by its key: then its sentences are spoken one by one.
    private var failures: [String: Int] = [:]
    /// The voice fails even at a word it can surely say: nothing is made until the listener presses play.
    private var voiceBroken = false
    /// First sentence not yet handed to the player.
    private var nextToSchedule = 0
    /// Resume this many frames into the sentence at `index` (after an interruption).
    private var resumeOffset = 0
    private var framesIntoSentence: Int64 = 0

    private var generator: Task<Void, Never>?
    /// What the voice is making, and the way to stop it (when the listener jumps elsewhere).
    private var inFlight: SpeechJob?
    private var inFlightWork: Task<VoiceModel.Spoken, Error>?
    private var lastAsk: TimeInterval = 0
    private var codecChecks = 0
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
    /// The same for saving the rest of a book, which rests far more (see `saveRest`).
    private var savingRestUntil: Date?
    /// Grows each time saving a book made the iPhone hot, so the next stretch is gentler (1 to 4).
    private var heatCaution = 1.0
    private var lastHot: Date?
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
    /// Measured work per second of speech (smoothed), for "time left".
    private var workPerSecond: Double?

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
            DispatchQueue.main.async { [weak self] in self?.modelChanged(info) }
        }
    }

    private func configureSession() {
        do {
            try AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio, options: [])
        } catch {
            NativeLog.shared.log("error", "Audio session category: \(error.localizedDescription)")
        }
    }

    /// Activating takes a moment and holds up the screen, so only when it isn't active already.
    private var sessionActive = false

    private func activateSession() {
        guard !sessionActive else { return }
        do {
            try AVAudioSession.sharedInstance().setActive(true)
            sessionActive = true
        } catch {
            NativeLog.shared.log("error", "Audio session activation: \(error.localizedDescription)")
        }
    }

    // MARK: - Book

    /// How the book will be spoken (`NativePlan` in lib/tts/native/speech.ts), with any sections ready now.
    struct PlanRequest {
        let key: String
        let voice: String
        let sectionStarts: [Int]
        let pace: SpeechPace
        /// JSON, see `SpeechSection`.
        let sections: [String]
    }

    struct LoadRequest {
        let bookId: String
        /// The sentences as shown.
        let texts: [String]
        let ends: [Bool]
        let headings: [Bool]
        let chapters: [Int]
        let chapterTitles: [String]
        let title: String
        let author: String?
        let startIndex: Int
        /// When the page last saved its position (epoch ms); the newer of it and ours wins.
        let startUpdatedAt: Double
        let rate: Float
        let volume: Float
        let plan: PlanRequest
    }

    func load(_ r: LoadRequest) -> [String: Any] {
        let hashes = r.texts.map { TextTools.hash($0) }
        let signature = TextTools.hash(hashes.joined(separator: "|"))
        setRateValue(r.rate)
        setVolumeValue(r.volume)
        // The same book is already here (e.g. the page was reloaded while narration
        // kept playing): keep going, just report where we are.
        if let b = book, b.id == r.bookId, b.signature == signature {
            setPlan(r.plan)
            return planReply()
        }
        savePosition()
        savePlan()
        stopPlayback(newState: .idle)
        let ends = r.texts.indices.map { $0 < r.ends.count && r.ends[$0] }
        let b = Book(
            id: r.bookId, hashes: hashes, ends: ends, headings: r.texts.indices.map { $0 < r.headings.count && r.headings[$0] },
            guesses: r.texts.indices.map { TextTools.estimatedSeconds(r.texts[$0], endsBlock: ends[$0]) },
            chapters: r.texts.indices.map { $0 < r.chapters.count ? r.chapters[$0] : 0 },
            chapterTitles: r.chapterTitles, title: r.title, author: r.author, signature: signature)
        book = b
        lastError = nil
        index = resolveStart(b, requested: r.startIndex, requestedAt: r.startUpdatedAt)
        openPlan(r.plan, b)
        nextToSchedule = index
        resumeOffset = 0
        framesIntoSentence = 0
        state = .idle
        refilling = true
        let saved = audio?.savedCount ?? 0
        NativeLog.shared.log(
            "book-load", nil, ["sentences": b.count, "stored": saved, "at": index, "missingSections": audio?.plan.missing().count ?? -1])
        if preparing.contains(b.id) {
            if audio?.isFinished != true {
                // "Prepare whole book now" was under way when the book was closed (or the app quit): carry on.
                forcedSave.insert(b.id)
                setAutosavePaused(b.id, false)
                beginPrepareRun()
                NativeLog.shared.log("prepare-resume", nil, ["done": saved, "total": b.count])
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
        if !(modelInfo?.status == .ready) && saved < b.count { requestModel() }
        emitOffline(force: true)
        clearOldAudio(b.id)
        return planReply()
    }

    func unload() {
        savePosition()
        savePlan()
        stopPlayback(newState: .idle)
        book = nil
        audio = nil
        inFlightWork?.cancel()
        nowPlaying.clear()
        updatePrepareActivity()
        updateKeepAwake()
        emitState()
    }

    private func stopPlayback(newState: PlayState) {
        wantsPlay = false
        pausedByInterruption = false
        player.reset()
        queued.removeAll()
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
        // Places saved before passages remember the sentence in another way: go by its number.
        if saved["v"] == nil { return min(max(0, i), max(0, b.count - 1)) }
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
        let place: [String: Any] = ["i": index, "h": b.hashes[index], "t": Date().timeIntervalSince1970, "v": 2]
        UserDefaults.standard.set(place, forKey: positionKey(b.id))
    }

    // MARK: - How it's spoken

    /// Start with a plan: the one stored for this book and voice if it is the same, and the audio stored for it.
    private func openPlan(_ p: PlanRequest, _ b: Book) {
        voice = VoiceModel.isKnown(p.voice) ? p.voice : VoiceModel.defaultVoice
        failures.removeAll()
        voiceBroken = false
        var plan = store.readPlan(book: b.id, voice: voice)
        if let found = plan, found.key != p.key || found.count != b.count || found.sectionStarts != p.sectionStarts { plan = nil }
        planConfirmed = plan == nil
        guard let use = plan ?? BookPlan(key: p.key, count: b.count, sectionStarts: p.sectionStarts) else {
            audio = nil
            NativeLog.shared.log("error", "The page sent a book plan that doesn't fit", ["sentences": b.count, "sections": p.sectionStarts.count])
            return
        }
        audio = BookAudio(
            plan: use, headings: b.headings, guesses: b.guesses, pace: p.pace, stored: store.playable(book: b.id, voice: voice))
        addSections(p.sections)
    }

    /// Another voice, or other pronunciations: carry on from the sentence being heard. Everything
    /// that sounds the same as before is found again; only the rest is made.
    func setPlan(_ p: PlanRequest) {
        guard let b = book else { return }
        if let a = audio, a.plan.key == p.key, voice == p.voice {
            addSections(p.sections)
            planGrew()
            return
        }
        let sameVoice = voice == p.voice
        NativeLog.shared.log("plan", nil, ["voice": p.voice, "sameVoice": sameVoice])
        savePlan()
        swapAudio(keepSound: sameVoice) { self.openPlan(p, b) }
        if audio?.isFinished != true { requestModel() }
    }

    /// Change what the queue is filled from, without losing the place. `keepSound`: when the
    /// sentence being heard sounds the same in the new plan, go on in the middle of it.
    private func swapAudio(keepSound: Bool, _ change: () -> Void) {
        if let p = player.position(), p.index == index { framesIntoSentence = p.frames }
        let old = audio
        let before = old?.plan.clips(index).map { $0.key } ?? []
        let wasPlaying = wantsPlay
        change()
        if keepSound, let old { audio?.takeMemory(from: old) }
        let goOn = keepSound && !before.isEmpty && audio?.plan.clips(index).map { $0.key } == before
        refilling = true
        resetQueue(at: index, offset: goOn ? Int(framesIntoSentence) : 0)
        if wasPlaying { play() }
        planGrew()
    }

    /// Sections from the page (JSON). Returns true if any changed what we know.
    @discardableResult
    private func addSections(_ sections: [String]) -> Bool {
        var changed = false
        for json in sections {
            guard let a = audio, let b = book else { break }
            guard let s = SpeechSection.decode(json) else {
                NativeLog.shared.log("error", "A section of the book couldn't be read", ["length": json.count])
                continue
            }
            switch a.add(s) {
            case .new:
                changed = true
            case .same:
                planConfirmed = true
            case .different:
                // The stored plan was made by another build of the app that said this differently: start over.
                NativeLog.shared.log("plan-outdated", nil, ["from": s.from])
                guard let fresh = BookPlan(key: a.plan.key, count: b.count, sectionStarts: a.plan.sectionStarts) else { break }
                _ = fresh.add(s)
                planConfirmed = true
                let next = BookAudio(plan: fresh, headings: b.headings, guesses: b.guesses, pace: a.pace, stored: a.stored)
                swapAudio(keepSound: true) { self.audio = next }
                changed = true
            case .invalid:
                NativeLog.shared.log("error", "A section of the book doesn't fit", ["from": s.from, "to": s.to])
            }
        }
        return changed
    }

    /// From the page: more of the book's plan. Ignored when it's for another book, voice or pronunciation.
    func receive(bookId: String, planKey: String, sections: [String]) -> [String: Any] {
        guard let b = book, b.id == bookId, let a = audio, a.plan.key == planKey else { return ["missing": [Int]()] }
        if addSections(sections) || a.plan.isComplete { planGrew() }
        return ["missing": audio?.plan.missing(near: index) ?? []]
    }

    /// More of the book is known: go on with whatever was waiting for it.
    private func planGrew() {
        guard let b = book, let a = audio else { return }
        poke()
        if wantsPlay && state == .loading { feed() }
        if a.plan.isComplete {
            savePlan()
            if planConfirmed { clearUnusedAudio(b, a) }
            finishPreparingIfDone()
        }
        updatePrepareActivity()
        updateNowPlaying(force: true)
        emitOffline(force: a.plan.isComplete)
    }

    /// Keep the plan with the audio, so the page needn't make it again.
    private func savePlan() {
        guard let b = book, let plan = audio?.plan, plan.isDirty else { return }
        plan.isDirty = false
        let (id, v, content, store) = (b.id, voice, plan.forStoring, self.store)
        writing.async {
            if let data = content.encoded() { store.writePlan(data, book: id, voice: v) }
        }
    }

    /// Files are written and cleared out one after another here, in the order asked for.
    private let writing = DispatchQueue(label: "narrate.files", qos: .utility)
    /// The plan whose left-over clips were cleared out last.
    private var clearedFor = ""

    private func clearUnusedAudio(_ b: Book, _ a: BookAudio) {
        guard clearedFor != b.id + a.plan.key else { return }
        clearedFor = b.id + a.plan.key
        let (id, v, wanted, store) = (b.id, voice, a.plan.allKeys, self.store)
        writing.async {
            let n = store.removeUnused(book: id, voice: v, wanted: wanted)
            if n > 0 { NativeLog.shared.log("clips-unused", nil, ["removed": n]) }
        }
    }

    /// Audio made a sentence at a time, by versions before passages, can't be used any more.
    private func clearOldAudio(_ id: String) {
        let store = self.store
        writing.async { [weak self] in
            let n = store.removeAudioFromBeforePassages(book: id)
            guard n > 0 else { return }
            NativeLog.shared.log("clips-old", nil, ["removed": n])
            DispatchQueue.main.async { [weak self] in self?.emit?("improved", ["bookId": id, "sentences": n]) }
        }
    }

    /// Part of the book's plan hasn't arrived: ask the page (it answers while the app is open).
    private func askForSections(force: Bool = false) {
        guard let b = book, let a = audio, !a.plan.isComplete else { return }
        let now = Date().timeIntervalSince1970
        guard force || now - lastAsk > 2 else { return }
        lastAsk = now
        emit?("needSections", ["bookId": b.id, "planKey": a.plan.key, "missing": a.plan.missing(near: index)])
    }

    /// Answer to `loadBook` and `setPlan`: where we are, and which sections the page should send.
    func planReply() -> [String: Any] {
        var d = snapshot()
        d["planKey"] = audio?.plan.key ?? ""
        d["missing"] = audio?.plan.missing(near: index) ?? []
        return d
    }

    /// Clips for this book were added from outside (an imported .narratebook): count them.
    func clipsImported(bookId: String, voice v: String) {
        guard let b = book, b.id == bookId, v == voice, let a = audio else { return }
        if !a.plan.isComplete, let plan = store.readPlan(book: b.id, voice: v), plan.key == a.plan.key, plan.sectionStarts == a.plan.sectionStarts {
            let next = BookAudio(plan: plan, headings: b.headings, guesses: b.guesses, pace: a.pace, stored: store.playable(book: b.id, voice: v))
            swapAudio(keepSound: true) { self.audio = next }
        } else {
            a.setStored(store.playable(book: b.id, voice: v))
        }
        NativeLog.shared.log("clips-imported", nil, ["stored": audio?.savedCount ?? 0, "total": b.count])
        if wantsPlay { feed() }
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
        voiceBroken = false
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
        let target = forward ? TextTools.nextBlockStart(index, ends: b.ends) : TextTools.prevBlockStart(index, ends: b.ends)
        seek(to: target, play: nil)
    }

    private func resetQueue(at i: Int, offset: Int = 0) {
        player.reset()
        queued.removeAll()
        index = i
        nextToSchedule = i
        resumeOffset = offset
        framesIntoSentence = Int64(offset)
        // Something else is being made: don't make the listener wait for it.
        if let making = inFlight, let a = audio, !a.isReady(i), !making.covers(i) { inFlightWork?.cancel() }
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
        sessionActive = false
        activateSession()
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
            if voiceBroken {
                fail("The narrator voice stopped working. Press play to try again.")
            } else if modelInfo?.status == .error && !modelLoadRequested {
                fail(modelInfo?.error ?? "The narrator voice couldn't load.")
            } else {
                requestModel()
            }
        }
    }

    private func feedQueueOnly() {
        guard let b = book, let a = audio else { return }
        while nextToSchedule < b.count && player.secondsQueuedAhead() < 60 {
            let i = nextToSchedule
            guard a.isReady(i) else { break }
            do {
                let pause = a.plan.pause(after: i)
                if let clip = try clip(i, b, a) {
                    let gap = Passages.gapMs(pause, tail: clip.tail, lead: lead(of: i + 1, b, a), sampleRate: clip.sampleRate)
                    let offset = (i == index) ? resumeOffset : 0
                    try player.schedule(index: i, samples: clip.samples, pauseFrames: Self.frames(gap), offset: offset, store: store)
                    queued[i] = clip.timing
                } else {
                    // Nothing to say (or the voice couldn't): a short silence.
                    try player.schedule(index: i, samples: [], pauseFrames: Self.frames(pause), store: store)
                }
                if i == index { resumeOffset = 0 }
                nextToSchedule += 1
            } catch {
                // A damaged file: it's forgotten and made again.
                NativeLog.shared.log("error", "A stored sentence couldn't be read; making it again", ["at": i, "error": error.localizedDescription])
                for r in a.plan.clips(i) where a.stored.contains(r.key) {
                    store.remove(book: b.id, voice: voice, key: r.key)
                    a.forget(r.key)
                }
                poke()
                break
            }
        }
    }

    private static func frames(_ ms: Int) -> Int { Int(Double(ms) / 1000 * ClipStore.sampleRate) }

    /// A sentence's sound, from memory or disk (nil: there is nothing to hear).
    private func clip(_ i: Int, _ b: Book, _ a: BookAudio) throws -> SentenceClip? {
        var parts: [SentenceClip] = []
        for r in a.plan.clips(i) {
            if let c = a.remembered(r.key) {
                parts.append(c)
            } else if a.stored.contains(r.key) {
                parts.append(try store.read(book: b.id, voice: voice, key: r.key))
            }
        }
        return Passages.join(parts)
    }

    /// Quiet at the start of a sentence's sound (nil: not made yet, or nothing to hear).
    private func lead(of i: Int, _ b: Book, _ a: BookAudio) -> Int? {
        guard let r = a.plan.clips(i).first else { return nil }
        if let c = a.remembered(r.key) { return c.lead }
        return a.stored.contains(r.key) ? store.timing(book: b.id, voice: voice, key: r.key)?.lead : nil
    }

    private func itemFinished(_ i: Int) {
        guard let b = book else { return }
        queued[i] = nil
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

    /// One loop makes every passage, one at a time. When there's nothing to do it sleeps
    /// until something changes (`poke()`): no polling while the read-ahead rests.
    private func ensureGenerator() {
        guard generator == nil else { return }
        generator = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                guard let self else { return }
                if let job = self.nextJob() {
                    let rest = (job.ahead ? self.restUntil : self.savingRestUntil ?? self.restUntil).map { $0.timeIntervalSince(Date()) } ?? 0
                    if !job.urgent, rest > 0.01 {
                        await self.sleepUntilPoked(rest)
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
        let work = seconds / max(0.5, job.speech.passage.seconds)
        // (The very first pass is far slower than the rest: the voice is still warming up.)
        if aheadCount + backgroundCount > 0 { workPerSecond = workPerSecond.map { $0 * 0.9 + work * 0.1 } ?? work }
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
            savingRestUntil = nil
            finishPreparingIfDone()
            return
        }
        if job.ahead {
            let factor = targets().restFactor
            restUntil = factor > 0 && !job.urgent ? Date().addingTimeInterval(min(20, seconds * factor)) : nil
        } else {
            savingRestUntil = Date().addingTimeInterval(min(30, seconds * saveRest()))
        }
    }

    private static let sprintSeconds = 3600.0

    /// Listening time (at the current speed) stored from the listener's place on, without a gap.
    private func secondsAhead() -> Double {
        guard let b = book, let a = audio, b.count > 0 else { return 0 }
        return a.buffered(from: min(max(0, index), b.count - 1), limit: .infinity, rate: Double(rate)).seconds
    }

    /// Saving a whole book is hours of work. Flat out, an iPhone gets hot within minutes and has to
    /// stop, so it's paced: this much rest after each passage, as a multiple of the work it took.
    /// Hot, it goes on at a crawl (about a tenth of the time), which lets the iPhone cool down.
    private func saveRest() -> Double {
        if heatCaution > 1, thermal == .nominal, let hot = lastHot, Date().timeIntervalSince(hot) > 900 {
            heatCaution = max(1, heatCaution / 2)
            lastHot = Date()
        }
        // What's heard next matters most: from the listener's place on, an hour is made flat out while the
        // iPhone is cool, but only ten minutes (and with short rests) when it's warm already: a sprint from
        // there makes it hot within half a minute.
        let ahead = secondsAhead()
        if thermal == .nominal && ahead < Self.sprintSeconds { return 0 }
        if thermal == .fair && ahead < 600 { return 0.3 }
        switch thermal {
        case .nominal: return 0.6 * heatCaution
        case .fair: return 1.5 * heatCaution
        default: return 8 * heatCaution
        }
    }

    private struct Job {
        let speech: SpeechJob
        let bookId: String
        let voice: String
        let ahead: Bool
        /// Needed to keep playing now: never waits for a rest.
        let urgent: Bool
        /// It failed before: speak its sentences one by one.
        let apart: Bool
        var index: Int { speech.index }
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
    ///  0. the sentence about to play, at once (whatever else is going on). When nothing can be
    ///     heard yet, only a short first piece of its passage, so sound starts soon;
    ///  1. read-ahead in bursts: fill to the high-water mark, then nothing until what's
    ///     ready drops below the low-water mark (only while the listener wants sound;
    ///     paused, just the next sentence is kept ready so play starts at once);
    ///  2. the rest of the book (unless saving is paused for it or held: by default
    ///     only while charging, never in Low Power Mode or when the iPhone is hot),
    ///     from the listener's place onwards and then from the start.
    private func nextJob() -> Job? {
        guard let b = book, let a = audio, b.count > 0 else { return nil }
        guard modelInfo?.status == .ready else { return nil }
        if backgroundBlocked && !foreground { return nil }
        if voiceBroken { return nil }
        func job(_ s: SpeechJob, ahead: Bool, urgent: Bool = false) -> Job {
            Job(speech: s, bookId: b.id, voice: voice, ahead: ahead, urgent: urgent, apart: (failures[s.passage.key] ?? 0) >= 2)
        }
        let t = targets()
        let start = min(max(0, index), b.count - 1)
        let ready = a.buffered(from: start, limit: t.high + 30, rate: Double(rate))
        if let m = ready.missing, !a.plan.knows(m), wantsPlay || m == start { askForSections() }

        // 0. The sentence about to play.
        if let m = ready.missing, state == .loading || ready.seconds < 20 || !wantsPlay, wantsPlay || m == start {
            if let full = a.job(for: m, quick: false) {
                // A short piece first when nothing can be heard yet, or when what's playing would end
                // before the whole passage is made.
                let left = min(ready.seconds, player.secondsQueuedAhead() / Double(rate))
                let quick = state != .playing || full.passage.seconds * (workPerSecond ?? 0.2) > left
                return job(quick ? a.job(for: m, quick: true) ?? full : full, ahead: true, urgent: wantsPlay)
            }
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
            if refilling, let m = ready.missing, let s = a.job(for: m, quick: false) { return job(s, ahead: true) }
        }

        // 2. The rest of the book, only when it's cheap (and never mid-burst).
        guard saveHold(b.id) == nil, let s = a.nextToSave(from: start) else { return nil }
        return job(s, ahead: false)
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
        // Hot, it only slows down (`saveRest`); very hot, it waits.
        if thermal == .critical { return "thermal" }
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
        if before.2 != thermal && (thermal == .serious || thermal == .critical) {
            restUntil = nil
            heatCaution = min(4, heatCaution * 2)
            lastHot = Date()
        }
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
        let model = self.model
        let store = self.store
        let processorOnly = !foreground && backgroundOnProcessor
        let work = Task { try await model.speak(job.speech.passage, voice: job.voice, processorOnly: processorOnly, apart: job.apart) }
        inFlight = job.speech
        inFlightWork = work
        defer {
            inFlight = nil
            inFlightWork = nil
        }
        let keys = job.speech.keys
        do {
            let spoken = try await work.value
            guard let b = book, b.id == job.bookId, voice == job.voice else { return }
            if let why = spoken.apart { NativeLog.shared.log("one-by-one", why, ["at": job.index, "sentences": keys.count]) }
            var made: [(key: String, clip: SentenceClip)] = []
            for (key, clip) in zip(keys, spoken.clips) {
                if let clip {
                    made.append((key, clip))
                } else {
                    audio?.markFailed(key)
                    NativeLog.shared.log("error", "A sentence couldn't be spoken; a short silence instead", ["clip": key, "at": job.index])
                }
            }
            if job.speech.store {
                let (bookId, voice, clips) = (job.bookId, job.voice, made)
                try await Task.detached(priority: .userInitiated) {
                    for m in clips { try store.write(m.clip, book: bookId, voice: voice, key: m.key) }
                }.value
                if codecChecks < 3, let m = clips.first {
                    codecChecks += 1
                    writing.async { store.checkCodec(m.clip, book: bookId, voice: voice, key: m.key) }
                }
                guard book?.id == job.bookId, self.voice == job.voice else { return }
                audio?.markStored(made.map { $0.key })
            } else {
                for m in made { audio?.remember(m.clip, as: m.key) }
            }
            failures[job.speech.passage.key] = nil
            if wantsPlay && (state == .loading || player.secondsQueuedAhead() < 60) { feed() }
            emitOffline(force: false)
        } catch is CancellationError {
            // The listener went elsewhere (or the model was reloaded): what's needed now comes next.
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
            // Twice in one go, then twice sentence by sentence.
            let n = (failures[job.speech.passage.key] ?? 0) + 1
            failures[job.speech.passage.key] = n
            NativeLog.shared.log("error", "Passage failed: \(message)", ["at": job.index, "sounds": job.speech.passage.tokens, "try": n])
            if n >= 4 {
                // Is it this text, or the voice? Text is only passed over when the voice works.
                let works = await model.canSpeak()
                guard book?.id == job.bookId, voice == job.voice else { return }
                failures[job.speech.passage.key] = nil
                if works {
                    for key in keys { audio?.markFailed(key) }
                    NativeLog.shared.log("error", "A passage couldn't be spoken; a short silence instead", ["at": job.index, "sentences": keys.count])
                } else {
                    voiceBroken = true
                    NativeLog.shared.log("model-error", "The voice doesn't work any more; stopping generation")
                }
            }
            if wantsPlay && player.items.isEmpty { feed() }
        }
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
                DispatchQueue.main.async { [weak self] in self?.modelLoadRequested = false }
            }
            // Report the outcome even if the model was already loaded (no change to observe).
            let info = await model.info()
            DispatchQueue.main.async { [weak self] in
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
            voiceBroken = false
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
        let saved = audio?.savedCount ?? 0
        let complete = saved >= b.count
        let hold = saveHold(id)
        let running = !paused && !complete && hold == nil && modelInfo?.status != .error
        var d: [String: Any] = [
            "bookId": id, "done": saved, "total": b.count, "running": running, "paused": paused, "voice": voice,
        ]
        if let hold, hold != "paused", !complete { d["held"] = hold }
        if !complete {
            let ahead = secondsAhead()
            if ahead.isFinite { d["readySeconds"] = ahead.rounded() }
        }
        if running && !preparing.contains(id) {
            if thermal == .serious { d["slow"] = true }
            // Time left at the pace it's really going, rests included.
            if aheadCount + backgroundCount >= 6, let w = workPerSecond, let a = audio {
                // (At the usual pace: neither the first sprint nor a crawl while hot lasts.)
                let rest = (thermal == .nominal ? 0.6 : 1.5) * min(2, heatCaution)
                d["etaSeconds"] = (a.secondsToMake * w * (1 + rest)).rounded()
            }
        }
        if preparing.contains(id) && !complete {
            d["preparing"] = true
            // Time left from the measured speed of this device (seconds of work per second of speech).
            if let w = workPerSecond, let a = audio { d["etaSeconds"] = (a.secondsToMake * w).rounded() }
            if let started = prepareStarted {
                d["preparedThisRun"] = max(0, saved - prepareStartDone)
                d["elapsedSeconds"] = Date().timeIntervalSince(started).rounded()
            }
        }
        return d
    }

    /// iOS stops the app soon after the screen locks (unless it's reading aloud), so the screen
    /// stays on while a book is being saved on the charger.
    private func updateKeepAwake() {
        var on = false
        if let b = book, charging, modelInfo?.status == .ready { on = (audio?.savedCount ?? 0) < b.count && saveHold(b.id) == nil }
        let app = UIApplication.shared
        if app.isIdleTimerDisabled != on { app.isIdleTimerDisabled = on }
    }

    /// "Prepare whole book now" (the Mac): generate every sentence at full speed. The book
    /// must be open (it's made from the plan the page sent); it carries on if reopened.
    func prepareBook(_ id: String) {
        preparing.insert(id)
        persistPreparing()
        setAutosavePaused(id, false)
        forcedSave.insert(id)
        NativeLog.shared.log(
            "prepare-start", nil,
            ["onMac": onMac, "loaded": book?.id == id, "charging": charging, "lowPower": lowPower, "thermal": Self.thermalName(thermal)])
        if let b = book, b.id == id {
            voiceBroken = false
            backgroundBlocked = false
            restUntil = nil
            beginPrepareRun()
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
        if was { NativeLog.shared.log("prepare-stop", nil, ["done": book?.id == id ? audio?.savedCount ?? 0 : -1]) }
        updatePrepareActivity()
        emitOffline(force: true)
    }

    private func beginPrepareRun() {
        prepareStarted = Date()
        prepareStartDone = audio?.savedCount ?? 0
    }

    private func persistPreparing() {
        UserDefaults.standard.set(Array(preparing).sorted(), forKey: Self.preparingKey)
    }

    /// Every sentence is stored: preparing is finished.
    private func finishPreparingIfDone() {
        guard let b = book, preparing.contains(b.id), let a = audio, a.isFinished else { return }
        preparing.remove(b.id)
        persistPreparing()
        let minutes = prepareStarted.map { Date().timeIntervalSince($0) / 60 } ?? 0
        NativeLog.shared.log(
            "prepare-done", nil, ["sentences": a.savedCount, "of": b.count, "minutes": String(format: "%.1f", minutes), "speed": modelInfo?.speed ?? 0])
        prepareStarted = nil
        updatePrepareActivity()
        emitOffline(force: true)
    }

    /// While a book is being prepared, keep the system awake (and out of App Nap on the Mac);
    /// the display may still sleep. Let go as soon as it's done, paused or closed.
    private func updatePrepareActivity() {
        let want: Bool = {
            guard let b = book, preparing.contains(b.id) else { return false }
            return audio?.isFinished != true
        }()
        if want, prepareActivity == nil {
            prepareActivity = ProcessInfo.processInfo.beginActivity(options: [.userInitiated], reason: "Preparing a book for offline listening")
        } else if !want, let a = prepareActivity {
            ProcessInfo.processInfo.endActivity(a)
            prepareActivity = nil
        }
    }

    /// Before "Send to iPhone": have the plan of the open book on disk.
    func finishWriting(_ done: @escaping () -> Void) {
        savePlan()
        writing.async(execute: done)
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
            voiceBroken = false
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
        let store = self.store
        writing.async { store.deleteBook(id) }  // after anything still being written for it
        UserDefaults.standard.removeObject(forKey: positionKey(id))
        setAutosavePaused(id, false)
    }

    // MARK: - Word timings

    /// When each word of a sentence is said (Kokoro's phoneme durations), for the page's
    /// word-by-word highlight: of the sound that's in the player's queue, or else of what's
    /// ready. `seconds` is that sound's length, so the page notices when it was made again.
    func wordTimings(bookId: String, index i: Int) -> [String: Any] {
        guard let b = book, b.id == bookId, let a = audio, i >= 0, i < b.count, a.isReady(i),
            let t = queued[i] ?? (try? clip(i, b, a))?.timing
        else { return ["timing": NSNull()] }
        let seconds = Double(t.length) / Double(max(1, t.sr))
        guard !t.parts.isEmpty else { return ["timing": NSNull(), "seconds": seconds] }
        let parts: [[String: Any]] = t.parts.map { ["at": $0.at, "spf": $0.spf, "ids": $0.ids, "dur": $0.dur] }
        return ["timing": ["v": 1, "sr": t.sr, "parts": parts] as [String: Any], "seconds": seconds]
    }

    // MARK: - One-off texts (voice samples, explanations read aloud)

    func speak(_ section: SpeechSection, voice v: String, completion: @escaping (Bool, String?) -> Void) {
        stopSpeaking()
        pendingAside = completion
        let chosen = VoiceModel.isKnown(v) ? v : VoiceModel.defaultVoice
        asideTask = Task { @MainActor [weak self] in
            guard let self else { return }
            do {
                self.player.beginAside()
                // Heard as soon as its first passage is made; the rest is added while it plays.
                for (k, passage) in section.passages.enumerated() {
                    let clips = try await self.model.speak(passage, voice: chosen).clips.compactMap { $0 }
                    if Task.isCancelled { return }
                    let last = k == section.passages.count - 1
                    self.activateSession()
                    try self.player.startEngine()
                    try self.player.addAside(
                        samples: section.assemble(clips), pauseFrames: last ? 1200 : Self.frames(section.gap(after: passage, clips)),
                        store: self.store, whenHeard: last ? { [weak self] in self?.finishAside(true, nil) } : nil)
                }
                if section.passages.isEmpty { self.finishAside(true, nil) }
            } catch is CancellationError {
                return
            } catch {
                self.player.stopAside()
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
            sessionActive = false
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
        sessionActive = false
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
        sessionActive = false
        player.rebuild()
        player.setRate(rate)
        player.setVolume(volume)
        if wantsPlay { restartAfterSystemStop() } else { resetQueue(at: index) }
    }

    private func becameActive() {
        appActive = true
        // Another app may have taken over the sound while nothing was playing here.
        if state != .playing { sessionActive = false }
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
        askForSections(force: true)
    }

    private func resignedActive() {
        appActive = false
        savePosition()
        savePlan()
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
        updateKeepAwake()
        guard let b = book, foreground || force else { return }
        let now = Date().timeIntervalSince1970
        if !force && now - lastOfflineEmit < 1 { return }
        lastOfflineEmit = now
        emit?("offline", offlineInfo(b.id))
    }

    private func updateNowPlaying(force: Bool) {
        guard let b = book, b.count > 0, let starts = audio?.starts, starts.count == b.count + 1 else { return }
        lastNowPlayingUpdate = Date().timeIntervalSince1970
        let i = min(max(0, index), b.count - 1)
        let chapter = b.chapters[i]
        var first = i
        while first > 0 && b.chapters[first - 1] == chapter { first -= 1 }
        var last = i
        while last < b.count - 1 && b.chapters[last + 1] == chapter { last += 1 }
        let into = Double(framesIntoSentence) / ClipStore.sampleRate
        let elapsed = starts[i] - starts[first] + (state == .playing ? into : 0)
        let duration = starts[last + 1] - starts[first]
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
        if let b = book, let a = audio, b.count > 0 {
            let ready = a.buffered(from: min(max(0, index), b.count - 1), limit: 3600, rate: Double(rate))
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
            "energy": "generation \(workText) s (read-ahead \(aheadText) s / \(aheadCount) passages, saving \(savingText) s / \(backgroundCount)) for \(minutesText) min of listening: \(perMinute) s per listening minute (read-ahead only \(aheadPerMinute))",
            "readAhead": "\(phase), ready \(readyText), target \(Int(t.high))/\(Int(t.low)) s, \(refills) refills / \(fulls) fulls, last \(lastBurst)",
            "power": "charging \(charging), low power \(lowPower), thermal \(Self.thermalName(thermal)), background save \(backgroundSave.rawValue), saving held: \(held)",
            "mac": onMac ? "yes (Designed for iPhone)" : "no",
            "preparing": book.map { preparing.contains($0.id) ? "yes, \(audio?.savedCount ?? 0)/\($0.count)" : "no" } ?? "no",
            "modelLoads": modelInfo?.loads ?? 0,
            "state": state.rawValue,
            "at": "\(index)/\(book?.count ?? 0)",
            "voice": voice,
            "rate": rate,
            "stored": "\(audio?.savedCount ?? 0)/\(book?.count ?? 0)",
            "plan": audio.map { "\($0.plan.sections.count - $0.plan.missing().count)/\($0.plan.sections.count) sections, \($0.plan.key.prefix(40))" } ?? "none",
            "queuedSeconds": Int(player.secondsQueuedAhead()),
            "model": modelInfo.map { "\($0.status.rawValue) \($0.routing.rawValue) speed \(String(format: "%.1f", $0.speed ?? 0))x" } ?? "not loaded",
            "appActive": appActive,
            "backgroundBlocked": backgroundBlocked,
            "backgroundOnProcessor": backgroundOnProcessor,
            "failedClips": audio?.failed.count ?? 0,
            "route": AVAudioSession.sharedInstance().currentRoute.outputs.map { $0.portType.rawValue }.joined(separator: ","),
        ]
    }
}

/// A UIKit background-task assertion that can be ended once from anywhere.
/// (`@unchecked`: the lock guards its only variable.)
private final class BackgroundTask: @unchecked Sendable {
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
