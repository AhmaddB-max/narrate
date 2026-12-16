import Foundation

/// Small pure helpers (Foundation only): naming stored clips, splitting very long
/// sentences for the voice model, trimming the model's silent padding, and the
/// paragraph navigation the lock-screen buttons use.
enum TextTools {

    /// Stable 64-bit FNV-1a hash of a sentence, used to name its stored clip.
    /// Editing a sentence changes its name, so the old audio is simply not used.
    static func hash(_ text: String) -> String {
        var h: UInt64 = 0xcbf2_9ce4_8422_2325
        for byte in text.utf8 {
            h ^= UInt64(byte)
            h = h &* 0x0000_0100_0000_01b3
        }
        return String(h, radix: 16) + "-" + String(text.utf8.count, radix: 16)
    }

    /// A string that is safe as one path component (book ids, voice ids).
    static func safeName(_ s: String) -> String {
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_"))
        let mapped = s.unicodeScalars.map { allowed.contains($0) ? String($0) : "_" }.joined()
        let trimmed = String(mapped.prefix(80))
        return trimmed.isEmpty ? "book" : trimmed
    }

    /// Very long sentences are spoken in a few pieces (cut after commas, semicolons,
    /// colons or dashes, else at a space) so each model pass stays short. Short
    /// sentences come back unchanged, as one piece.
    static func pieces(_ text: String, maxChars: Int = 220) -> [String] {
        let chars = Array(text)
        guard chars.count > maxChars else { return [text] }
        var result: [String] = []
        var start = 0
        var lastClause = -1
        var lastSpace = -1
        var i = 0
        while i < chars.count {
            let c = chars[i]
            let next: Character? = i + 1 < chars.count ? chars[i + 1] : nil
            if (c == "," || c == ";" || c == ":" || c == "\u{2014}" || c == "\u{2013}") && (next == nil || next == " ") {
                lastClause = i + 1
            }
            if c == " " { lastSpace = i }
            if i - start + 1 >= maxChars {
                let minCut = start + maxChars / 3
                var cut = lastClause > minCut ? lastClause : (lastSpace > minCut ? lastSpace : i + 1)
                if cut <= start { cut = i + 1 }
                let piece = String(chars[start..<cut]).trimmingCharacters(in: .whitespaces)
                if !piece.isEmpty { result.append(piece) }
                start = cut
                lastClause = -1
                lastSpace = -1
            }
            i += 1
        }
        if start < chars.count {
            let piece = String(chars[start...]).trimmingCharacters(in: .whitespaces)
            if !piece.isEmpty { result.append(piece) }
        }
        return result.isEmpty ? [text] : result
    }

    /// The model pads each clip with silence; trim most of it so sentences flow
    /// (the player adds its own pauses). Same thresholds as the web version.
    static func trimSilence(_ samples: [Float], sampleRate: Int) -> [Float] {
        guard let range = speechRange(samples, sampleRate: sampleRate) else { return [] }
        return Array(samples[range])
    }

    /// The part of a clip `trimSilence` keeps (nil when it's all silence). The start is
    /// needed to place word timings in the trimmed clip.
    static func speechRange(_ samples: [Float], sampleRate: Int) -> Range<Int>? {
        guard !samples.isEmpty else { return nil }
        let threshold: Float = 0.006
        let keep = Int(Double(sampleRate) * 0.06)
        var start = 0
        while start < samples.count && abs(samples[start]) < threshold { start += 1 }
        if start >= samples.count { return nil }
        var end = samples.count - 1
        while end > start && abs(samples[end]) < threshold { end -= 1 }
        let lo = max(0, start - keep)
        let hi = min(samples.count, end + keep * 2)
        return lo < hi ? lo..<hi : nil
    }

    /// Name of a sentence's stored audio: its text, plus an extra key when a pronunciation
    /// fix changes how it sounds without changing the text (so older audio is made again).
    static func clipHash(_ text: String, cacheKey: String) -> String {
        cacheKey.isEmpty ? hash(text) : hash(text + "\u{1}" + cacheKey)
    }

    /// First sentence of the paragraph that contains `index`. A paragraph starts at
    /// sentence 0 and after every sentence that has a pause after it.
    static func blockStart(_ index: Int, pauses: [Int]) -> Int {
        guard !pauses.isEmpty else { return 0 }
        var i = min(max(0, index), pauses.count - 1)
        while i > 0 && pauses[i - 1] <= 0 { i -= 1 }
        return i
    }

    /// "Next track": the start of the next paragraph (or the next sentence at the end).
    static func nextBlockStart(_ index: Int, pauses: [Int]) -> Int {
        guard !pauses.isEmpty else { return 0 }
        var i = min(max(0, index), pauses.count - 1)
        while i < pauses.count - 1 && pauses[i] <= 0 { i += 1 }
        return min(i + 1, pauses.count - 1)
    }

    /// "Previous track": back to the start of this paragraph, or to the previous one
    /// when already at its first sentence (like the web player).
    static func prevBlockStart(_ index: Int, pauses: [Int]) -> Int {
        let start = blockStart(index, pauses: pauses)
        if index - start >= 1 { return start }
        return start > 0 ? blockStart(start - 1, pauses: pauses) : 0
    }

    /// Rough length of a sentence at 1× before it has been generated (14 characters a second).
    static func estimatedSeconds(_ text: String, pauseMs: Int) -> Double {
        Double(text.count) / 14.0 + Double(pauseMs) / 1000.0
    }
}
