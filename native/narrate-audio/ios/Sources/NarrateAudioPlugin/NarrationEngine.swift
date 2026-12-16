import AVFoundation
import Foundation
import UIKit

/// Owns everything about the book being narrated in the iPhone app: which
/// sentence is being heard, the playback queue, generating sentences ahead of the
/// listener (and the rest of the book, so it "saves itself"), the stored audio,
/// the audio session and the lock screen.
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

    /// Listening time to keep generated ahead of the listener, in seconds.
    private let readAheadSeconds: Double = 600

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
        let t = Timer(timeInterval: 0.25, repeats: true) { [weak self] _ in self?.tick() }
        RunLoop.main.add(t, forMode: .common)
        ticker = t
        NativeLog.shared.log("app-start", nil, ["os": UIDevice.current.systemVersion, "model": UIDevice.current.model])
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
        NativeLog.shared.log("book-load", nil, ["sentences": b.count, "stored": knownUnique, "at": index])
        updateNowPlaying(force: true)
        ensureGenerator()
        if !(modelInfo?.status == .ready) && (knownUnique < b.unique.count) { requestModel() }
        emitOffline(force: true)
        return snapshot()
    }

    func unload() {
        savePosition()
        stopPlayback(newState: .idle)
        book = nil
        known.removeAll()
        knownUnique = 0
        nowPlaying.clear()
        emitState()
    }

    private func stopPlayback(newState: PlayState) {
        wantsPlay = false
        pausedByInterruption = false
        player.reset()
        state = newState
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
        knownUnique = b.unique.reduce(0) { $0 + (known.contains($1) ? 1 : 0) }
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

    private func ensureGenerator() {
        guard generator == nil else { return }
        generator = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                guard let self else { return }
                if let job = self.nextJob() {
                    await self.generate(job)
                } else {
                    try? await Task.sleep(nanoseconds: 400_000_000)
                }
            }
        }
    }

    private struct Job {
        let index: Int
        let hash: String
        let text: String
        let bookId: String
        let voice: String
        let ahead: Bool
    }

    private func autosavePaused(_ id: String) -> Bool {
        (UserDefaults.standard.dictionary(forKey: "narrate.autosavePaused")?[id] as? Bool) ?? false
    }

    private func setAutosavePaused(_ id: String, _ paused: Bool) {
        var d = UserDefaults.standard.dictionary(forKey: "narrate.autosavePaused") ?? [:]
        if paused { d[id] = true } else { d.removeValue(forKey: id) }
        UserDefaults.standard.set(d, forKey: "narrate.autosavePaused")
    }

    /// What to generate next: first whatever the listener will hear in the next few
    /// minutes, then (unless saving is paused for this book) the rest of the book,
    /// from the listener's place onwards and then from the start.
    private func nextJob() -> Job? {
        guard let b = book, b.count > 0 else { return nil }
        guard modelInfo?.status == .ready else { return nil }
        if backgroundBlocked && !appActive { return nil }
        if consecutiveFailures >= 6 { return nil }
        func job(_ i: Int, ahead: Bool) -> Job {
            Job(index: i, hash: b.hashes[i], text: b.texts[i], bookId: b.id, voice: voice, ahead: ahead)
        }
        func needs(_ i: Int) -> Bool {
            let h = b.hashes[i]
            return !known.contains(h) && !failed.contains(h) && h != inFlight
        }
        // 1. Read-ahead, measured in listening time.
        let horizon = readAheadSeconds * Double(rate) * (appActive ? 1 : 3)
        var i = min(index, b.count - 1)
        let from = b.starts[i]
        while i < b.count && b.starts[i] - from < horizon {
            if needs(i) { return job(i, ahead: true) }
            i += 1
        }
        // 2. The rest of the book.
        guard !autosavePaused(b.id), knownUnique < b.unique.count else { return nil }
        if ProcessInfo.processInfo.thermalState == .serious || ProcessInfo.processInfo.thermalState == .critical { return nil }
        if autosaveCursor < i { autosaveCursor = i }
        while autosaveCursor < b.count {
            if needs(autosaveCursor) { return job(autosaveCursor, ahead: false) }
            autosaveCursor += 1
        }
        for k in 0..<min(index, b.count) where needs(k) {
            return job(k, ahead: false)
        }
        return nil
    }

    /// Runs on the main actor (the model works on its own actor; the file is written
    /// off the main thread), so every change to this object happens on the main thread.
    @MainActor
    private func generate(_ job: Job) async {
        inFlight = job.hash
        defer { inFlight = nil }
        let store = self.store
        do {
            let clip = try await model.synthesize(text: job.text, voice: job.voice, processorOnly: !appActive && backgroundOnProcessor)
            let samples = clip.samples
            let timing = clip.timing
            guard book?.id == job.bookId, voice == job.voice else { return }
            if samples.isEmpty {
                failed.insert(job.hash)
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
            if !appActive {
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
            return ["bookId": id, "done": 0, "total": 0, "running": false, "paused": autosavePaused(id), "voice": voice]
        }
        let paused = autosavePaused(id)
        let complete = knownUnique >= b.unique.count
        let running = !paused && !complete && modelInfo?.status != .error
        return ["bookId": id, "done": knownUnique, "total": b.unique.count, "running": running, "paused": paused, "voice": voice]
    }

    func saveOffline(_ id: String) {
        setAutosavePaused(id, false)
        if book?.id == id {
            consecutiveFailures = 0
            backgroundBlocked = false
            requestModel()
            ensureGenerator()
        }
        emitOffline(force: true)
    }

    func stopSaving(_ id: String) {
        setAutosavePaused(id, true)
        emitOffline(force: true)
    }

    func deleteBook(_ id: String) {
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

    private func tick() {
        guard let b = book else { return }
        if state == .playing, let p = player.position() {
            framesIntoSentence = p.frames
            if p.index != index {
                index = p.index
                savePosition()
                emitProgress(force: true)
                updateNowPlaying(force: true)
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
        emitState()
    }

    private func emitState() {
        var d: [String: Any] = ["state": state.rawValue, "index": index]
        if let id = book?.id { d["bookId"] = id } else { d["bookId"] = NSNull() }
        if state == .error, let e = lastError { d["error"] = e }
        emit?("state", d)
    }

    /// Position updates only while the app is on screen (the page is asleep otherwise);
    /// a full update is sent when it comes back.
    private func emitProgress(force: Bool) {
        guard let b = book, appActive else { return }
        let now = Date().timeIntervalSince1970
        if !force && now - lastProgressEmit < 0.2 { return }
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
        guard let b = book, appActive || force else { return }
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
        [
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
