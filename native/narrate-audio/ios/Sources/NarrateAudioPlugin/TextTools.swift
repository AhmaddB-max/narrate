import Foundation

/// Small pure helpers (Foundation only): recognising sentences and folders by name, and
/// the paragraph navigation the lock-screen buttons use.
enum TextTools {

    /// Stable 64-bit FNV-1a hash of a sentence, to find the listener's place again after an edit.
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

    // Paragraphs: `ends[i]` says whether sentence `i` is the last of its paragraph (or title).
    // Pauses can't tell: every sentence has one after it.

    /// First sentence of the paragraph that contains `index`.
    static func blockStart(_ index: Int, ends: [Bool]) -> Int {
        guard !ends.isEmpty else { return 0 }
        var i = min(max(0, index), ends.count - 1)
        while i > 0 && !ends[i - 1] { i -= 1 }
        return i
    }

    /// "Next track": the start of the next paragraph (the last sentence when there is none).
    static func nextBlockStart(_ index: Int, ends: [Bool]) -> Int {
        guard !ends.isEmpty else { return 0 }
        var i = min(max(0, index), ends.count - 1)
        while i < ends.count - 1 && !ends[i] { i += 1 }
        return min(i + 1, ends.count - 1)
    }

    /// "Previous track": back to the start of this paragraph, or to the previous one
    /// when already at its first sentence (like the web player).
    static func prevBlockStart(_ index: Int, ends: [Bool]) -> Int {
        let start = blockStart(index, ends: ends)
        if index - start >= 1 { return start }
        return start > 0 ? blockStart(start - 1, ends: ends) : 0
    }

    /// Rough length of a sentence at 1×, with its pause, before anything better is known
    /// (14 characters a second).
    static func estimatedSeconds(_ text: String, endsBlock: Bool) -> Double {
        Double(text.count) / 14.0 + (endsBlock ? 0.6 : 0.1)
    }
}
