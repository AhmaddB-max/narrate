import FluidAudio
import Foundation

/// The natural narrator: Kokoro-82M split into Core ML stages that run on the
/// iPhone's Neural Engine, through FluidAudio's `KokoroAneManager` (its own
/// English text frontend: number/date normalization, lexicon, neural fallback).
///
/// First use downloads the model (about 150 MB, plus the curated voices) into
/// Application Support/Narrate/Models; after that it loads from there with no
/// connection. Audio is always generated at 1× speed; playback applies the speed.
actor VoiceModel {
    enum Status: String {
        case idle, downloading, warming, ready, error
    }

    /// Where the model runs. Automatic = FluidAudio's default per-stage routing
    /// (Neural Engine for the heavy stages). Processor = CPU only: slower, a
    /// troubleshooting escape hatch if the Neural Engine path misbehaves.
    enum Routing: String {
        case automatic, processor
    }

    /// The voices Narrate offers (lib/tts/kokoro/voices.ts). Fetched with the model
    /// so every one of them works offline.
    static let voices: [String] = [
        "af_heart", "af_bella", "af_nicole", "bf_emma", "am_michael", "am_fenrir", "am_puck", "bm_george", "bm_fable",
    ]
    static let defaultVoice = "af_heart"
    private static let downloadedKey = "narrate.modelDownloaded"
    static let sampleRate = 24_000

    struct Info {
        let status: Status
        let progress: Double
        let error: String?
        let speed: Double?
        let routing: Routing
    }

    let directory: URL
    private(set) var status: Status = .idle
    private var progress: Double = 0
    private var lastError: String?
    /// Seconds of audio per second of work (> 1 is faster than real time), smoothed.
    private var speed: Double?
    private var routing: Routing = .automatic
    private var manager: KokoroAneManager?
    /// Processor-only copy used while the app is in the background, if iOS keeps the
    /// Neural Engine or graphics chip from background apps (loaded only when needed).
    private var backgroundManager: KokoroAneManager?
    private var preparing: Task<Void, Error>?
    private var generation = 0
    private var observer: (@Sendable (Info) -> Void)?

    init() {
        let base =
            FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        directory = base.appendingPathComponent("Narrate/Models", isDirectory: true)
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        ClipStore.excludeFromBackup(directory)
    }

    func setObserver(_ observer: @escaping @Sendable (Info) -> Void) {
        self.observer = observer
    }

    func info() -> Info {
        Info(status: status, progress: progress, error: lastError, speed: speed, routing: routing)
    }

    private func publish() {
        observer?(info())
    }

    var isReady: Bool { status == .ready && manager != nil }

    /// Download (first time only) and load the model. Safe to call repeatedly;
    /// concurrent callers share one load.
    func prepare() async throws {
        if isReady { return }
        if let running = preparing { return try await running.value }
        let gen = generation
        let task = Task { try await self.load(routing: self.routing, generation: gen) }
        preparing = task
        do {
            try await task.value
            preparing = nil
        } catch {
            preparing = nil
            if gen == generation {
                status = .error
                lastError = Self.describe(error)
                publish()
                NativeLog.shared.log("model-error", lastError)
            }
            throw error
        }
    }

    private func load(routing: Routing, generation gen: Int) async throws {
        let started = Date()
        // After the first successful load everything is on disk: skip straight to "starting".
        let downloadedBefore = UserDefaults.standard.bool(forKey: Self.downloadedKey)
        status = downloadedBefore ? .warming : .downloading
        progress = downloadedBefore ? 1 : 0
        lastError = nil
        publish()
        NativeLog.shared.log("model-load", nil, ["routing": routing.rawValue, "os": ProcessInfo.processInfo.operatingSystemVersionString])

        // 1. The Core ML stages (the big download). Skipped when already on disk.
        try await KokoroAneResourceDownloader.ensureModels(
            variant: .english,
            directory: directory,
            progressHandler: { [weak self] p in
                let fraction = p.fractionCompleted
                Task { await self?.downloadProgress(fraction) }
            })
        guard gen == generation else { throw CancellationError() }
        if status == .downloading { progress = 1 }

        // 2. Load and compile for this device (slow the very first time), plus the
        //    English text frontend and every voice Narrate offers (small downloads).
        status = .warming
        progress = 1
        publish()
        let units: KokoroAneComputeUnits = routing == .processor ? .cpuOnly : .default
        let m = KokoroAneManager(
            variant: .english, defaultVoice: Self.defaultVoice, directory: directory, computeUnits: units)
        try await m.initialize(preloadVoices: Set(Self.voices))
        // Warm up so the first real sentence isn't slowed by first-run compilation.
        _ = try? await m.synthesizeDetailed(text: "Ready.", voice: Self.defaultVoice, speed: 1.0)
        guard gen == generation else {
            await m.cleanup()
            throw CancellationError()
        }
        manager = m
        status = .ready
        UserDefaults.standard.set(true, forKey: Self.downloadedKey)
        publish()
        NativeLog.shared.log("model-ready", nil, ["ms": Int(Date().timeIntervalSince(started) * 1000), "routing": routing.rawValue])
    }

    private func downloadProgress(_ fraction: Double) {
        guard status == .downloading else { return }
        // Report in steps of 1% so the bridge isn't flooded.
        let rounded = (min(1, max(0, fraction)) * 100).rounded() / 100
        if rounded != progress {
            progress = rounded
            publish()
        }
    }

    /// Switch between automatic and processor-only. The model reloads on next use.
    func setRouting(_ newValue: Routing) async {
        guard newValue != routing else { return }
        routing = newValue
        generation += 1
        let old = manager
        manager = nil
        let oldBackground = backgroundManager
        backgroundManager = nil
        await oldBackground?.cleanup()
        preparing = nil
        status = .idle
        progress = 0
        publish()
        await old?.cleanup()
        NativeLog.shared.log("model-routing", newValue.rawValue)
    }

    /// One sentence → 24 kHz mono samples at 1× speed, silence trimmed. Very long
    /// sentences are spoken in a few pieces joined with a short breath.
    /// `processorOnly` uses the background copy of the model (CPU only).
    func synthesize(text: String, voice: String, processorOnly: Bool = false) async throws -> [Float] {
        if !isReady { try await prepare() }
        let m: KokoroAneManager
        if processorOnly && routing != .processor {
            m = try await loadBackgroundManager()
        } else {
            guard let main = manager else { throw NarrateError.message("The narrator voice isn't loaded.") }
            m = main
        }
        let started = Date()
        var out: [Float] = []
        let breath = [Float](repeating: 0, count: Self.sampleRate * 12 / 100)
        for piece in TextTools.pieces(text) {
            try Task.checkCancellation()
            let result = try await m.synthesizeDetailed(text: piece, voice: voice, speed: 1.0)
            var samples = TextTools.trimSilence(result.samples, sampleRate: result.sampleRate)
            if result.sampleRate != Self.sampleRate {
                samples = Self.resample(samples, from: result.sampleRate, to: Self.sampleRate)
            }
            if !out.isEmpty && !samples.isEmpty { out.append(contentsOf: breath) }
            out.append(contentsOf: samples)
        }
        let workMs = Date().timeIntervalSince(started) * 1000
        let audioMs = Double(out.count) / Double(Self.sampleRate) * 1000
        NativeLog.shared.synth(ms: workMs, audioMs: audioMs, chars: text.count)
        if workMs > 1, audioMs > 0 {
            let s = audioMs / workMs
            speed = speed.map { $0 * 0.8 + s * 0.2 } ?? s
        }
        return out
    }

    private func loadBackgroundManager() async throws -> KokoroAneManager {
        if let m = backgroundManager { return m }
        let started = Date()
        let m = KokoroAneManager(
            variant: .english, defaultVoice: Self.defaultVoice, directory: directory, computeUnits: .cpuOnly)
        // Everything is on disk already: this only loads.
        try await m.initialize(preloadVoices: Set(Self.voices))
        backgroundManager = m
        NativeLog.shared.log("model-background-ready", nil, ["ms": Int(Date().timeIntervalSince(started) * 1000)])
        return m
    }

    /// Back in the foreground: free the processor-only copy.
    func releaseBackgroundManager() async {
        guard let m = backgroundManager else { return }
        backgroundManager = nil
        await m.cleanup()
    }

    /// Linear resampling; only a safety net (the model produces 24 kHz).
    private static func resample(_ input: [Float], from: Int, to: Int) -> [Float] {
        guard from > 0, to > 0, from != to, input.count > 1 else { return input }
        let ratio = Double(from) / Double(to)
        let count = Int(Double(input.count) / ratio)
        var out = [Float](repeating: 0, count: count)
        for i in 0..<count {
            let x = Double(i) * ratio
            let j = Int(x)
            let f = Float(x - Double(j))
            let a = input[min(j, input.count - 1)]
            let b = input[min(j + 1, input.count - 1)]
            out[i] = a + (b - a) * f
        }
        return out
    }

    static func describe(_ error: Error) -> String {
        if let e = error as? NarrateError { return e.description }
        let text = (error as NSError).localizedDescription
        if (error as NSError).domain == NSURLErrorDomain {
            return "The narrator voice couldn't be downloaded. Check your connection (Wi-Fi is best) and try again."
        }
        return text.isEmpty ? "The narrator voice couldn't load." : text
    }
}

enum NarrateError: Error, CustomStringConvertible {
    case message(String)
    var description: String {
        switch self {
        case .message(let m): return m
        }
    }
}
