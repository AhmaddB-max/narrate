import AVFoundation
import Foundation

/// Stored narration: one small audio file per sentence, per book and voice, in
/// Application Support (never purged by iOS, not backed up to iCloud):
///   Application Support/Narrate/Clips/<book>/<voice>/<passage>.<n>.m4a   the sound
///                                                  .../<passage>.<n>.json  when each word is said, and
///                                                                          how quiet its ends are
///                                                  .../plan.json           how the book is spoken (BookPlan)
/// A clip's name covers everything that decides how it sounds, so a stored clip is never
/// out of date. Clips are generated once and replayed at any speed afterwards.
/// AAC at 48 kbps keeps an hour of narration around 20 MB.
/// (`@unchecked`: it has no variables of its own; every call works on files.)
final class ClipStore: @unchecked Sendable {
    static let sampleRate: Double = 24_000

    /// The format everything is played in: 24 kHz mono float.
    let format: AVAudioFormat
    let root: URL

    init() {
        format = AVAudioFormat(standardFormatWithSampleRate: ClipStore.sampleRate, channels: 1)!
        let base =
            FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        root = base.appendingPathComponent("Narrate/Clips", isDirectory: true)
        try? FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        ClipStore.excludeFromBackup(root.deletingLastPathComponent())
    }

    static func excludeFromBackup(_ url: URL) {
        var u = url
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? u.setResourceValues(values)
    }

    func folder(book: String, voice: String) -> URL {
        root.appendingPathComponent(TextTools.safeName(book), isDirectory: true)
            .appendingPathComponent(TextTools.safeName(voice), isDirectory: true)
    }

    private func aacURL(book: String, voice: String, key: String) -> URL {
        folder(book: book, voice: voice).appendingPathComponent(key + ".m4a")
    }

    private func pcmURL(book: String, voice: String, key: String) -> URL {
        folder(book: book, voice: voice).appendingPathComponent(key + ".caf")
    }

    /// The stored file for a sentence, if there is one.
    func existing(book: String, voice: String, key: String) -> URL? {
        let a = aacURL(book: book, voice: voice, key: key)
        if FileManager.default.fileExists(atPath: a.path) { return a }
        let p = pcmURL(book: book, voice: voice, key: key)
        if FileManager.default.fileExists(atPath: p.path) { return p }
        return nil
    }

    private func timingURL(book: String, voice: String, key: String) -> URL {
        folder(book: book, voice: voice).appendingPathComponent(key + ".json")
    }

    /// The timing stored with a clip, if any.
    func timing(book: String, voice: String, key: String) -> ClipTiming? {
        guard let data = try? Data(contentsOf: timingURL(book: book, voice: voice, key: key)) else { return nil }
        return try? JSONDecoder().decode(ClipTiming.self, from: data)
    }

    /// Names of the files stored for this book and voice (one directory listing).
    func files(book: String, voice: String) -> [String] {
        (try? FileManager.default.contentsOfDirectory(atPath: folder(book: book, voice: voice).path)) ?? []
    }

    /// Clips that can be played.
    func playable(book: String, voice: String) -> Set<String> {
        ClipFiles.playable(files(book: book, voice: voice))
    }

    // MARK: The book's plan

    func planURL(book: String, voice: String) -> URL {
        folder(book: book, voice: voice).appendingPathComponent(ClipFiles.plan)
    }

    func readPlan(book: String, voice: String) -> BookPlan? {
        guard let data = try? Data(contentsOf: planURL(book: book, voice: voice)) else { return nil }
        return BookPlan.decode(data)
    }

    func writePlan(_ data: Data, book: String, voice: String) {
        do {
            try FileManager.default.createDirectory(at: folder(book: book, voice: voice), withIntermediateDirectories: true)
            try data.write(to: planURL(book: book, voice: voice), options: .atomic)
        } catch {
            NativeLog.shared.log("error", "The book's plan couldn't be stored: \(error.localizedDescription)")
        }
    }

    // MARK: Clearing out

    /// Remove a book's audio from before passages, in every voice: nothing can play it any
    /// more. Returns how many sentences that was.
    func removeAudioFromBeforePassages(book: String) -> Int {
        let base = root.appendingPathComponent(TextTools.safeName(book), isDirectory: true)
        let voices = (try? FileManager.default.contentsOfDirectory(atPath: base.path)) ?? []
        var clips = 0
        for voice in voices {
            let dir = base.appendingPathComponent(voice, isDirectory: true)
            let names = (try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? []
            for name in ClipFiles.fromBeforePassages(names) {
                remove(dir.appendingPathComponent(name))
                if name.hasSuffix(".m4a") || name.hasSuffix(".caf") { clips += 1 }
            }
        }
        return clips
    }

    /// Remove clips that aren't in the book's complete plan (its text or a pronunciation changed
    /// since). Returns how many files that was.
    func removeUnused(book: String, voice: String, wanted: Set<String>) -> Int {
        let dir = folder(book: book, voice: voice)
        let names = ClipFiles.unused(files(book: book, voice: voice), wanted: wanted)
        for name in names { remove(dir.appendingPathComponent(name)) }
        return names.count
    }

    // MARK: Writing and reading a sentence

    /// Store a sentence: its timing, then its sound (once the sound is there, the clip is complete).
    func write(_ clip: SentenceClip, book: String, voice: String, key: String) throws {
        let dir = folder(book: book, voice: voice)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let timing = try JSONEncoder().encode(clip.timing)
        try timing.write(to: timingURL(book: book, voice: voice, key: key), options: .atomic)
        _ = try write(samples: clip.samples, book: book, voice: voice, key: key)
    }

    /// AAC works in blocks and starts with a short run-in; Apple's reader is meant to take the
    /// run-in off again. Pauses and the word highlight rely on that, so a few clips are read back
    /// and compared (see the engine): `extra` samples at the end are cut off by `read`, `shift`
    /// (samples of delay, found to within 8) should be 0.
    func checkCodec(_ clip: SentenceClip, book: String, voice: String, key: String) {
        guard let url = existing(book: book, voice: voice, key: key), let back = try? readSamples(url) else { return }
        NativeLog.shared.log(
            "aac-check", nil,
            [
                "samples": clip.samples.count, "extra": back.count - clip.samples.count,
                "shift": Passages.shift(from: clip.samples, to: back, within: 3000), "type": url.pathExtension,
            ])
    }

    /// Read a stored sentence back.
    func read(book: String, voice: String, key: String) throws -> SentenceClip {
        guard let url = existing(book: book, voice: voice, key: key), let t = timing(book: book, voice: voice, key: key) else {
            throw NSError(domain: "Narrate", code: 5, userInfo: [NSLocalizedDescriptionKey: "A stored sentence is missing."])
        }
        var samples = try readSamples(url)
        // The end may have been padded to a whole block when written: cut it back to the clip's length.
        if samples.count > t.length { samples.removeLast(samples.count - t.length) }
        guard !samples.isEmpty else {
            throw NSError(domain: "Narrate", code: 6, userInfo: [NSLocalizedDescriptionKey: "A stored sentence is empty."])
        }
        return SentenceClip(
            index: 0, part: 0, parts: 1, samples: samples, lead: min(t.lead, samples.count), tail: min(t.tail, samples.count), sampleRate: t.sr,
            timingParts: t.parts)
    }

    func remove(book: String, voice: String, key: String) {
        remove(aacURL(book: book, voice: voice, key: key))
        remove(pcmURL(book: book, voice: voice, key: key))
        remove(timingURL(book: book, voice: voice, key: key))
    }

    /// Store a generated sentence. AAC normally; uncompressed 16-bit if the AAC encoder
    /// refuses (larger, but always works). Writes to a temporary file first, then moves
    /// it into place, so a half-written clip is never mistaken for a finished one.
    private func write(samples: [Float], book: String, voice: String, key: String) throws -> URL {
        let buffer = try makeBuffer(samples)
        let aac = aacURL(book: book, voice: voice, key: key)
        do {
            try writeFile(buffer, to: aac, settings: [
                AVFormatIDKey: Int(kAudioFormatMPEG4AAC),
                AVSampleRateKey: ClipStore.sampleRate,
                AVNumberOfChannelsKey: 1,
                AVEncoderBitRateKey: 48_000,
            ])
            return aac
        } catch {
            NativeLog.shared.log("clip-aac-failed", error.localizedDescription)
            let pcm = pcmURL(book: book, voice: voice, key: key)
            try writeFile(buffer, to: pcm, settings: [
                AVFormatIDKey: Int(kAudioFormatLinearPCM),
                AVSampleRateKey: ClipStore.sampleRate,
                AVNumberOfChannelsKey: 1,
                AVLinearPCMBitDepthKey: 16,
                AVLinearPCMIsFloatKey: false,
                AVLinearPCMIsBigEndianKey: false,
            ])
            return pcm
        }
    }

    private func writeFile(_ buffer: AVAudioPCMBuffer, to url: URL, settings: [String: Any]) throws {
        let ext = url.pathExtension
        let tmp = url.deletingLastPathComponent().appendingPathComponent(".tmp-\(UUID().uuidString).\(ext)")
        defer { try? FileManager.default.removeItem(at: tmp) }
        // The file is finished (and closed) when `encode` returns and the AVAudioFile is released.
        try encode(buffer, to: tmp, settings: settings)
        if FileManager.default.fileExists(atPath: url.path) { try? FileManager.default.removeItem(at: url) }
        try FileManager.default.moveItem(at: tmp, to: url)
    }

    private func encode(_ buffer: AVAudioPCMBuffer, to url: URL, settings: [String: Any]) throws {
        let file = try AVAudioFile(forWriting: url, settings: settings, commonFormat: .pcmFormatFloat32, interleaved: false)
        try file.write(from: buffer)
    }

    /// Samples → a buffer in the playback format.
    func makeBuffer(_ samples: [Float], extraSilenceFrames: Int = 0) throws -> AVAudioPCMBuffer {
        let total = samples.count + max(0, extraSilenceFrames)
        guard total > 0, let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(total)),
            let channel = buffer.floatChannelData?[0]
        else {
            throw NSError(domain: "Narrate", code: 1, userInfo: [NSLocalizedDescriptionKey: "Couldn't make an audio buffer."])
        }
        buffer.frameLength = AVAudioFrameCount(total)
        samples.withUnsafeBufferPointer { src in
            if let base = src.baseAddress, src.count > 0 { channel.update(from: base, count: src.count) }
        }
        if total > samples.count { (channel + samples.count).update(repeating: 0, count: total - samples.count) }
        return buffer
    }

    /// Read a stored clip as samples in the playback format.
    func readSamples(_ url: URL) throws -> [Float] {
        let file = try AVAudioFile(forReading: url, commonFormat: .pcmFormatFloat32, interleaved: false)
        let frames = AVAudioFrameCount(max(0, file.length))
        guard frames > 0, let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: frames) else {
            return []
        }
        try file.read(into: buffer)
        let source: AVAudioPCMBuffer
        if file.processingFormat.sampleRate == format.sampleRate && file.processingFormat.channelCount == 1 {
            source = buffer
        } else {
            source = try convert(buffer)
        }
        guard let channel = source.floatChannelData?[0] else { return [] }
        return Array(UnsafeBufferPointer(start: channel, count: Int(source.frameLength)))
    }

    /// Safety net: resample/downmix a clip that didn't decode at 24 kHz mono.
    private func convert(_ input: AVAudioPCMBuffer) throws -> AVAudioPCMBuffer {
        guard let converter = AVAudioConverter(from: input.format, to: format) else {
            throw NSError(domain: "Narrate", code: 2, userInfo: [NSLocalizedDescriptionKey: "Unsupported clip format."])
        }
        let ratio = format.sampleRate / input.format.sampleRate
        let capacity = AVAudioFrameCount(Double(input.frameLength) * ratio + 1024)
        guard let output = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else {
            throw NSError(domain: "Narrate", code: 3, userInfo: [NSLocalizedDescriptionKey: "Couldn't make an audio buffer."])
        }
        // A reference box rather than a captured `var`, so this compiles whether or not
        // the SDK marks the input block as @Sendable.
        final class Fed { var done = false }
        let fed = Fed()
        var conversionError: NSError?
        let status = converter.convert(to: output, error: &conversionError) { _, outStatus in
            if fed.done {
                outStatus.pointee = .endOfStream
                return nil
            }
            fed.done = true
            outStatus.pointee = .haveData
            return input
        }
        if status == .error { throw conversionError ?? NSError(domain: "Narrate", code: 4) }
        return output
    }

    func remove(_ url: URL) {
        try? FileManager.default.removeItem(at: url)
    }

    /// Forget all stored audio of a book (every voice).
    func deleteBook(_ book: String) {
        try? FileManager.default.removeItem(at: root.appendingPathComponent(TextTools.safeName(book), isDirectory: true))
    }
}
