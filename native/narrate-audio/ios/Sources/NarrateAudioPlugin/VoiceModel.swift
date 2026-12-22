import CoreML
import FluidAudio
import Foundation

/// The natural narrator: Kokoro-82M split into Core ML stages that run on the
/// iPhone's Neural Engine, through FluidAudio's `KokoroAneManager`. It is given sounds
/// (phonemes), made by the page (lib/text/speech), so FluidAudio's own way of turning
/// English into sounds is neither downloaded nor loaded.
///
/// First use downloads the model (about 150 MB, plus the curated voices) into
/// Application Support/Narrate/Models; after that it loads from there with no
/// connection. Audio is made at the voice's own reading pace; playback applies the
/// listener's speed.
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

    /// "Heart, livelier" and the like: one voice's sound with part of another's melody, written
    /// `af_heart^af_jessica*0.35` (lib/tts/kokoro/voices.ts). A voice pack has 256 numbers per
    /// row, the first 128 for how the voice sounds and the rest for how it moves
    /// (KokoroAneConstants.voicePackCols); only the second half is mixed.
    struct Blend: Equatable {
        let base: String
        let melody: String
        let share: Float
        /// Name of its voice pack file: FluidAudio keeps only letters, digits and "_".
        var packName: String { "narrate_\(base)_\(melody)_\(Int((share * 100).rounded()))" }
    }

    static let blends: [String] = ["af_heart^af_jessica*0.35"]

    static func blend(_ id: String) -> Blend? {
        guard blends.contains(id) else { return nil }
        let halves = id.split(separator: "^")
        guard halves.count == 2 else { return nil }
        let mix = halves[1].split(separator: "*")
        guard mix.count == 2, let share = Float(mix[1]) else { return nil }
        return Blend(base: String(halves[0]), melody: String(mix[0]), share: share)
    }

    /// Can this app speak with this voice?
    static func isKnown(_ id: String) -> Bool { voices.contains(id) || blends.contains(id) }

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
    /// The Core ML files' folder, once known (the voice packs are next to them).
    private var modelFolder: URL?
    private var loads = 0

    /// A spoken passage: one clip per sentence, in order.
    struct Spoken: Sendable {
        /// Nil for a sentence the voice couldn't say (only when they were spoken one by one).
        let clips: [SentenceClip?]
        /// Why the sentences were spoken one by one, if they were.
        let apart: String?
    }

    init() {
        let base =
            FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        directory = base.appendingPathComponent("Narrate/Models", isDirectory: true)
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        ClipStore.excludeFromBackup(directory)
        // Left by versions that let FluidAudio read the text: its dictionary and word guesser
        // (never opened again), and Narrate's word list for it.
        UserDefaults.standard.removeObject(forKey: "narrate.lexicon")
        try? FileManager.default.removeItem(at: directory.appendingPathComponent("kokoro", isDirectory: true))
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
        let folder = try await KokoroAneResourceDownloader.ensureModels(
            variant: .english,
            directory: directory,
            progressHandler: { [weak self] p in
                let fraction = p.fractionCompleted
                Task { await self?.downloadProgress(fraction) }
            })
        guard gen == generation else { throw CancellationError() }
        if status == .downloading { progress = 1 }

        // 2. Load and compile for this device (slow the very first time), plus every
        //    voice Narrate offers (small downloads).
        modelFolder = folder
        status = .warming
        progress = 1
        publish()
        let units: KokoroAneComputeUnits = routing == .processor ? .cpuOnly : Self.efficientUnits
        NativeLog.shared.log(
            "routing-units", Self.describeUnits(units),
            ["routing": routing.rawValue, "graphicsChip": Self.usesGraphicsChip(units)])
        let m = try await makeManager(units)
        loads += 1
        // Warm up so the first real passage isn't slowed by first-run compilation.
        _ = try? await m.synthesizeFromPhonemesDetailed(Self.easyWord, voice: Self.defaultVoice, speed: 1.0)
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

    /// FluidAudio's Kokoro with the model and all voices in memory. Its own `initialize()` isn't
    /// called: for English that also downloads and loads its dictionary and word guesser, which
    /// aren't needed when it is given phonemes. This does the rest of what it does.
    private func makeManager(_ units: KokoroAneComputeUnits) async throws -> KokoroAneManager {
        let store = KokoroAneModelStore(directory: directory, computeUnits: units, variant: .english)
        try await store.loadIfNeeded()
        for voice in Self.voices { _ = try await store.voicePack(voice) }
        for id in Self.blends {
            do {
                try await makePack(for: id)
            } catch {
                // Tried again when it's used.
                NativeLog.shared.log("voice-blend-failed", Self.describe(error), ["voice": id])
            }
        }
        return KokoroAneManager(
            variant: .english, defaultVoice: Self.defaultVoice, directory: directory, computeUnits: units, modelStore: store)
    }

    /// Write a blended voice's pack next to the others (once), where FluidAudio finds it by name.
    private func makePack(for id: String) async throws {
        guard let blend = Self.blend(id), let folder = modelFolder else { return }
        let url = folder.appendingPathComponent(blend.packName + ".bin")
        if FileManager.default.fileExists(atPath: url.path) { return }
        let base = try KokoroAneVoicePack.load(from: try await KokoroAneResourceDownloader.ensureVoicePack(blend.base, repoDirectory: folder))
        let melody = try KokoroAneVoicePack.load(from: try await KokoroAneResourceDownloader.ensureVoicePack(blend.melody, repoDirectory: folder))
        let mixed = VoiceBlend.mix(
            base.storage, with: melody.storage, share: blend.share, columns: KokoroAneConstants.voicePackCols)
        try KokoroAneVoicePack(storage: mixed).binaryData.write(to: url, options: .atomic)
        NativeLog.shared.log("voice-blend", id)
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

    /// Speak a passage in one go and cut it into its sentences. When that can't be done (the
    /// model's timings don't fit the text) or with `apart`, its sentences are spoken one by one.
    /// `processorOnly` uses the background copy of the model (CPU only).
    func speak(_ passage: Passage, voice: String, processorOnly: Bool = false, apart: Bool = false) async throws -> Spoken {
        if !isReady { try await prepare() }
        let m: KokoroAneManager
        if processorOnly && routing != .processor {
            m = try await loadBackgroundManager()
        } else {
            guard let main = manager else { throw NarrateError.message("The narrator voice isn't loaded.") }
            m = main
        }
        var name = voice
        if let blend = Self.blend(voice) {
            try await makePack(for: voice)
            name = blend.packName
        }
        var why = "it failed twice in one go"
        if !apart {
            let result = try await run(m, passage, voice: name)
            if let clips = Passages.split(passage, samples: result.samples, sampleRate: result.sampleRate, ids: result.ids, durations: result.durations) {
                return Spoken(clips: clips, apart: nil)
            }
            if passage.sentences.count == 1 { return Spoken(clips: [try Self.whole(passage, result)], apart: nil) }
            why = "the timings don't fit the text (\(result.ids.count) ids, \(result.durations.count) durations, \(passage.tokens) sounds)"
        }
        var clips: [SentenceClip?] = []
        var lastFailure: Error?
        for n in passage.sentences.indices {
            try Task.checkCancellation()
            let one = passage.cut(n..<(n + 1))
            do {
                let result = try await run(m, one, voice: name)
                let cut = Passages.split(one, samples: result.samples, sampleRate: result.sampleRate, ids: result.ids, durations: result.durations)
                clips.append(try cut?.first ?? Self.whole(one, result))
            } catch is CancellationError {
                throw CancellationError()
            } catch {
                lastFailure = error
                clips.append(nil)
            }
        }
        if let lastFailure, clips.allSatisfy({ $0 == nil }) { throw lastFailure }
        return Spoken(clips: clips, apart: why)
    }

    /// Does the voice still work at all?
    func canSpeak() async -> Bool {
        guard let m = manager else { return false }
        let r = try? await m.synthesizeFromPhonemesDetailed(Self.easyWord, voice: Self.defaultVoice, speed: 1.0)
        return r.map { Passages.isUsable($0.samples) } ?? false
    }

    /// "Ready."
    private static let easyWord = "ɹˈɛdi."

    private struct Pass {
        let samples: [Float]
        let sampleRate: Int
        let ids: [Int]
        let durations: [Int]
    }

    /// One pass of the model.
    private func run(_ m: KokoroAneManager, _ passage: Passage, voice: String) async throws -> Pass {
        try Task.checkCancellation()
        let started = Date()
        let result = try await m.synthesizeFromPhonemesDetailed(passage.phonemes, voice: voice, speed: Float(passage.speed))
        guard result.sampleRate == Self.sampleRate else { throw NarrateError.message("The narrator voice gave audio at \(result.sampleRate) Hz.") }
        guard Passages.isUsable(result.samples) else { throw NarrateError.message("The narrator voice gave no usable sound.") }
        let workMs = Date().timeIntervalSince(started) * 1000
        let audioMs = Double(result.samples.count) / Double(Self.sampleRate) * 1000
        NativeLog.shared.synth(ms: workMs, audioMs: audioMs, chars: passage.tokens)
        if workMs > 1, audioMs > 0 {
            let s = audioMs / workMs
            speed = speed.map { $0 * 0.8 + s * 0.2 } ?? s
        }
        return Pass(
            samples: result.samples, sampleRate: result.sampleRate, ids: result.inputIds.map { Int($0) },
            durations: result.predictedDurations.map { Int($0) })
    }

    /// A single sentence needs no cutting, only its edges found: its word times are then estimated.
    private static func whole(_ passage: Passage, _ r: Pass) throws -> SentenceClip {
        let ids = [0] + Phonemes.encode(passage.phonemes) + [0]
        let clips = Passages.split(passage, samples: r.samples, sampleRate: r.sampleRate, ids: ids, durations: ids.map { _ in 1 })
        guard var clip = clips?.first else { throw NarrateError.message("The sentence has nothing to say.") }
        clip.timingParts = []
        return clip
    }

    private func loadBackgroundManager() async throws -> KokoroAneManager {
        if let m = backgroundManager { return m }
        let started = Date()
        // Everything is on disk already: this only loads.
        let m = try await makeManager(.cpuOnly)
        loads += 1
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
