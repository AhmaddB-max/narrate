import AVFoundation
import Foundation

/// Stored narration: one small audio file per sentence, per book and voice, in
/// Application Support (never purged by iOS, not backed up to iCloud):
///   Application Support/Narrate/Clips/<book>/<voice>/<sentence hash>.m4a
/// Clips are generated once at 1× speed and replayed at any speed afterwards.
/// AAC at 48 kbps keeps an hour of narration around 20 MB.
final class ClipStore {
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

    private func aacURL(book: String, voice: String, hash: String) -> URL {
        folder(book: book, voice: voice).appendingPathComponent(hash + ".m4a")
    }

    private func pcmURL(book: String, voice: String, hash: String) -> URL {
        folder(book: book, voice: voice).appendingPathComponent(hash + ".caf")
    }

    /// The stored file for a sentence, if there is one.
    func existing(book: String, voice: String, hash: String) -> URL? {
        let a = aacURL(book: book, voice: voice, hash: hash)
        if FileManager.default.fileExists(atPath: a.path) { return a }
        let p = pcmURL(book: book, voice: voice, hash: hash)
        if FileManager.default.fileExists(atPath: p.path) { return p }
        return nil
    }

    private func timingURL(book: String, voice: String, hash: String) -> URL {
        folder(book: book, voice: voice).appendingPathComponent(hash + ".json")
    }

    /// Store a sentence's word timing data (JSON) next to its audio. Best effort: a sentence
    /// without it is highlighted with estimated timings.
    func writeTiming(_ data: Data, book: String, voice: String, hash: String) {
        let url = timingURL(book: book, voice: voice, hash: hash)
        try? data.write(to: url, options: .atomic)
    }

    /// The word timing data stored with a sentence, if any.
    func timing(book: String, voice: String, hash: String) -> Data? {
        try? Data(contentsOf: timingURL(book: book, voice: voice, hash: hash))
    }

    /// Hashes of every sentence stored for this book and voice (one directory listing).
    func knownHashes(book: String, voice: String) -> Set<String> {
        let dir = folder(book: book, voice: voice)
        guard let names = try? FileManager.default.contentsOfDirectory(atPath: dir.path) else { return [] }
        var set = Set<String>()
        for name in names where name.hasSuffix(".m4a") || name.hasSuffix(".caf") {
            set.insert(String(name.dropLast(4)))
        }
        return set
    }

    /// A sentence the voice found nothing to say in (a lone dash, a stray symbol): an empty
    /// `<hash>.skip` marker, so it counts as done (and is sent with the book) instead of being
    /// tried again every time the book is opened.
    func markSkipped(book: String, voice: String, hash: String) {
        let dir = folder(book: book, voice: voice)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        try? Data().write(to: dir.appendingPathComponent(hash + ".skip"), options: .atomic)
    }

    /// Hashes of the sentences marked as having nothing to say (see `markSkipped`).
    func skippedHashes(book: String, voice: String) -> Set<String> {
        let dir = folder(book: book, voice: voice)
        guard let names = try? FileManager.default.contentsOfDirectory(atPath: dir.path) else { return [] }
        return Set(names.filter { $0.hasSuffix(".skip") }.map { String($0.dropLast(5)) })
    }

    /// Store a generated sentence. AAC normally; uncompressed 16-bit if the AAC encoder
    /// refuses (larger, but always works). Writes to a temporary file first, then moves
    /// it into place, so a half-written clip is never mistaken for a finished one.
    @discardableResult
    func write(samples: [Float], book: String, voice: String, hash: String) throws -> URL {
        let dir = folder(book: book, voice: voice)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let buffer = try makeBuffer(samples)
        let aac = aacURL(book: book, voice: voice, hash: hash)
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
            let pcm = pcmURL(book: book, voice: voice, hash: hash)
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
