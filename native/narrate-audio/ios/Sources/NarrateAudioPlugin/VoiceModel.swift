import CoreML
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

    /// Where the model runs. Automatic = the most energy-efficient placement FluidAudio
    /// runs reliably on this OS (`efficientUnits`: the Neural Engine for the heavy stages).
    /// Processor = CPU only: slower and warmer, a troubleshooting escape hatch if the
    /// Neural Engine path misbehaves.
    enum Routing: String {
        case automatic, processor
    }

    /// The per-stage placement for "Automatic", from FluidAudio 0.18.5's source
    /// (KokoroAneModelStore.swift, `KokoroAneComputeUnits`):
    ///  - Albert, Alignment, Prosody and the Vocoder (the bulk of the work) run on
    ///    `.cpuAndNeuralEngine` in every preset that isn't CPU- or GPU-only. The Neural
    ///    Engine is the most energy-efficient place for them.
    ///  - PostAlbert is `.cpuOnly` in every shipped preset: on the Neural Engine it is a
    ///    CPU fallback anyway and fails from the second call on iOS 27.2 (FluidAudio #1155,
    ///    #1200), so `.allAne` isn't an option.
    ///  - Noise and the Tail (iSTFT) are fp32-only graphs the Neural Engine can't take.
    ///    On iOS 27+ `.default` puts them on the processor (`.aneTailCpu`: no graphics
    ///    chip at all, because MPSGraph aborts there, #843); on iOS 26 and earlier on the
    ///    graphics chip (`.aneTailGpu`), because the processor path crashes in libBNNS
    ///    there (#667).
    /// So FluidAudio's `.default` already is "prefer the Neural Engine"; naming a preset
    /// here would only stop following its OS-specific fixes. `routing-units` in the log
    /// shows what each stage actually got.
    static var efficientUnits: KokoroAneComputeUnits { .default }

    static func describeUnits(_ u: KokoroAneComputeUnits) -> String {
        func name(_ x: MLComputeUnits) -> String {
            switch x {
            case .cpuOnly: return "cpu"
            case .cpuAndGPU: return "cpu+gpu"
            case .cpuAndNeuralEngine: return "cpu+ane"
            case .all: return "all"
            @unknown default: return "?"
            }
        }
        return "albert \(name(u.albert)), postAlbert \(name(u.postAlbert)), alignment \(name(u.alignment)), prosody \(name(u.prosody)), noise \(name(u.noise)), vocoder \(name(u.vocoder)), tail \(name(u.tail))"
    }

    static func usesGraphicsChip(_ u: KokoroAneComputeUnits) -> Bool {
        [u.albert, u.postAlbert, u.alignment, u.prosody, u.noise, u.vocoder, u.tail].contains { $0 == .cpuAndGPU || $0 == .all }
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
        /// Times a copy of the model was loaded this launch (each is a burst of work).
        let loads: Int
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
    /// Narrate's pronunciation dictionary (word → Misaki phonemes), installed as FluidAudio's
    /// English custom lexicon. Sent by the page (lib/text/pronounce) and kept here so it applies
    /// from launch, before the page is awake.
    private var lexicon: [String: String] = [:]
    private static let lexiconKey = "narrate.lexicon"
    private var loads = 0

    /// One generated sentence: its samples, and when each phoneme is spoken.
    struct Synthesized: Sendable {
        let samples: [Float]
        /// JSON, the format of lib/tts/timing.ts `ClipTiming`: per model pass, the token ids and
        /// Kokoro's predicted frame durations, placed in `samples` (nil if the model gave none).
        let timing: Data?
    }

    init() {
        let base =
            FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        directory = base.appendingPathComponent("Narrate/Models", isDirectory: true)
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        ClipStore.excludeFromBackup(directory)
        lexicon = (UserDefaults.standard.dictionary(forKey: Self.lexiconKey) as? [String: String]) ?? [:]
    }

    /// Install (and remember) the pronunciation dictionary. Unchanged entries cost nothing.
    func setLexicon(_ entries: [String: String]) async {
        guard entries != lexicon else { return }
        lexicon = entries
        UserDefaults.standard.set(entries, forKey: Self.lexiconKey)
        await manager?.setEnglishCustomLexicon(entries)
        await backgroundManager?.setEnglishCustomLexicon(entries)
        NativeLog.shared.log("lexicon", nil, ["entries": entries.count])
    }

    func setObserver(_ observer: @escaping @Sendable (Info) -> Void) {
        self.observer = observer
    }

    func info() -> Info {
        Info(status: status, progress: progress, error: lastError, speed: speed, routing: routing, loads: loads)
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
        let units: KokoroAneComputeUnits = routing == .processor ? .cpuOnly : Self.efficientUnits
        NativeLog.shared.log(
            "routing-units", Self.describeUnits(units),
            ["routing": routing.rawValue, "graphicsChip": Self.usesGraphicsChip(units)])
        let m = KokoroAneManager(
            variant: .english, defaultVoice: Self.defaultVoice, directory: directory, computeUnits: units)
        try await m.initialize(preloadVoices: Set(Self.voices))
        loads += 1
        let appliedLexicon = lexicon
        if !appliedLexicon.isEmpty { await m.setEnglishCustomLexicon(appliedLexicon) }
        // Warm up so the first real sentence isn't slowed by first-run compilation.
        _ = try? await m.synthesizeDetailed(text: "Ready.", voice: Self.defaultVoice, speed: 1.0)
        // FluidAudio downloads Misaki's dictionary separately and, if that fails, quietly guesses
        // every word with its small neural model instead. Check a common word so it shows in
        // diagnostics ("country" must come out as kˈʌntɹi).
        if let probe = try? await m.phonemes(for: "country countries live") {
            let ok = probe.hasPrefix("kˈʌntɹi ")
            NativeLog.shared.log("g2p-probe", probe, ["dictionary": ok ? "loaded" : "missing (words are being guessed)"])
        }
        guard gen == generation else {
            await m.cleanup()
            throw CancellationError()
        }
        manager = m
        // The dictionary may have arrived while the model was loading.
        if lexicon != appliedLexicon { await m.setEnglishCustomLexicon(lexicon) }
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

    /// One sentence → 24 kHz mono samples at 1× speed, silence trimmed, with its word timing
    /// data. Very long sentences are spoken in a few pieces joined with a short breath.
    /// `processorOnly` uses the background copy of the model (CPU only).
    func synthesize(text: String, voice: String, processorOnly: Bool = false) async throws -> Synthesized {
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
        var parts: [[String: Any]] = []
        let breath = [Float](repeating: 0, count: Self.sampleRate * 12 / 100)
        for piece in TextTools.pieces(text) {
            try Task.checkCancellation()
            let result = try await m.synthesizeDetailed(text: piece, voice: voice, speed: 1.0)
            guard let range = TextTools.speechRange(result.samples, sampleRate: result.sampleRate) else { continue }
            var samples = Array(result.samples[range])
            let ratio = Double(Self.sampleRate) / Double(max(1, result.sampleRate))
            if result.sampleRate != Self.sampleRate {
                samples = Self.resample(samples, from: result.sampleRate, to: Self.sampleRate)
            }
            if samples.isEmpty { continue }
            if !out.isEmpty { out.append(contentsOf: breath) }
            // Kokoro's duration predictor: frames per token (25 ms each at 24 kHz). Where this
            // pass's first frame lands in the finished clip = where its samples start, minus
            // what trimming cut off the front.
            let frames = result.predictedDurations.reduce(0) { $0 + Int($1) }
            if frames > 0, result.inputIds.count == result.predictedDurations.count {
                parts.append([
                    "at": out.count - Int((Double(range.lowerBound) * ratio).rounded()),
                    "spf": Double(result.samples.count) * ratio / Double(frames),
                    "ids": result.inputIds.map { Int($0) },
                    "dur": result.predictedDurations.map { Int($0) },
                ])
            }
            out.append(contentsOf: samples)
        }
        let workMs = Date().timeIntervalSince(started) * 1000
        let audioMs = Double(out.count) / Double(Self.sampleRate) * 1000
        NativeLog.shared.synth(ms: workMs, audioMs: audioMs, chars: text.count)
        if workMs > 1, audioMs > 0 {
            let s = audioMs / workMs
            speed = speed.map { $0 * 0.8 + s * 0.2 } ?? s
        }
        var timing: Data?
        if !parts.isEmpty {
            let json: [String: Any] = ["v": 1, "sr": Self.sampleRate, "parts": parts]
            timing = try? JSONSerialization.data(withJSONObject: json)
        }
        return Synthesized(samples: out, timing: timing)
    }

    private func loadBackgroundManager() async throws -> KokoroAneManager {
        if let m = backgroundManager { return m }
        let started = Date()
        let m = KokoroAneManager(
            variant: .english, defaultVoice: Self.defaultVoice, directory: directory, computeUnits: .cpuOnly)
        // Everything is on disk already: this only loads.
        try await m.initialize(preloadVoices: Set(Self.voices))
        loads += 1
        if !lexicon.isEmpty { await m.setEnglishCustomLexicon(lexicon) }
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
