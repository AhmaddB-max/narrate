import Foundation

// How a passage (two to five sentences spoken in one go, so the melody carries over from
// one to the next) becomes one clip per sentence. The website does the same in
// lib/tts/passages.ts; this file is a line-by-line port of the parts the app needs while
// its page is asleep, checked against it by scripts/test-native-logic.mjs. Change both.
// Foundation only.

/// Kokoro's sounds (phonemes) and their numbers, as in lib/tts/timing.ts.
enum Phonemes {
    private static let characters =
        ";:,.!?—…\"()“” \u{0303}ʣʥʦʨᵝꭧAIOQSTWYᵊabcdefhijklmnopqrstuvwxyzɑɐɒæβɔɕçɖðʤəɚɛɜɟɡɥɨɪʝɯɰŋɳɲɴøɸθœɹɾɻʁɽʂʃʈʧʊʋʌɣɤχʎʒʔˈˌːʰʲ↓→↗↘ᵻ"
    private static let numbers: [Int] = [
        1, 2, 3, 4, 5, 6, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 31, 33, 35, 36, 39, 41, 42, 43,
        44, 45, 46, 47, 48, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71, 72, 75,
        76, 77, 78, 80, 81, 82, 83, 85, 86, 87, 90, 92, 99, 101, 102, 103, 110, 111, 112, 113, 114, 115, 116, 118, 119, 120,
        123, 125, 126, 128, 129, 130, 131, 132, 133, 135, 136, 138, 139, 140, 142, 143, 147, 148, 156, 157, 158, 162, 164,
        169, 171, 172, 173, 177,
    ]
    private static let table: [Unicode.Scalar: Int] = Dictionary(
        zip(characters.unicodeScalars, numbers), uniquingKeysWith: { first, _ in first })

    /// Phonemes → token numbers. Characters Kokoro doesn't know are dropped, as FluidAudio does.
    static func encode(_ phonemes: String) -> [Int] {
        phonemes.unicodeScalars.compactMap { table[$0] }
    }

    /// The phonemes that make tokens `from` up to (not including) `to`.
    static func slice(_ phonemes: String, from: Int, to: Int) -> String {
        var out = String.UnicodeScalarView()
        var token = 0
        for c in phonemes.unicodeScalars where table[c] != nil {
            if token >= from && token < to { out.append(c) }
            token += 1
        }
        return String(out)
    }
}

/// A sentence (or part of a very long one) inside a passage. Sent and stored as five numbers.
struct PassageSentence: Codable, Equatable, Sendable {
    /// The sentence's number in the book.
    let index: Int
    /// 0 for a whole sentence; 0, 1, 2… for the parts of one too long for a single pass.
    let part: Int
    let parts: Int
    /// Its tokens in the passage (end exclusive), not counting Kokoro's start marker.
    let tokenStart: Int
    let tokenEnd: Int

    init(index: Int, part: Int, parts: Int, tokenStart: Int, tokenEnd: Int) {
        self.index = index
        self.part = part
        self.parts = parts
        self.tokenStart = tokenStart
        self.tokenEnd = tokenEnd
    }

    init(from decoder: Decoder) throws {
        var c = try decoder.unkeyedContainer()
        index = try c.decode(Int.self)
        part = try c.decode(Int.self)
        parts = try c.decode(Int.self)
        tokenStart = try c.decode(Int.self)
        tokenEnd = try c.decode(Int.self)
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.unkeyedContainer()
        try c.encode(index)
        try c.encode(part)
        try c.encode(parts)
        try c.encode(tokenStart)
        try c.encode(tokenEnd)
    }
}

/// Text spoken in one go, as planned by the page.
struct Passage: Codable, Equatable, Sendable {
    /// Same key = same audio (it covers everything about the sound except the voice).
    let key: String
    let phonemes: String
    /// Kokoro's `speed` (the voice's audiobook pace, not the listener's speed).
    let speed: Double
    /// Expected length of the audio.
    let seconds: Double
    let sentences: [PassageSentence]

    var tokens: Int { sentences.last?.tokenEnd ?? 0 }

    /// Name of the n-th sentence's stored clip.
    func clipKey(_ n: Int) -> String { "\(key).\(n)" }

    /// Some of its sentences as a passage of their own (a starter, or one sentence alone).
    func cut(_ range: Range<Int>) -> Passage {
        guard !range.isEmpty, range != 0..<sentences.count else { return self }
        let from = sentences[range.lowerBound].tokenStart
        let to = sentences[range.upperBound - 1].tokenEnd
        return Passage(
            key: "\(key):\(range.lowerBound)-\(range.upperBound)", phonemes: Phonemes.slice(phonemes, from: from, to: to), speed: speed,
            seconds: seconds * Double(to - from) / Double(max(1, tokens)),
            sentences: sentences[range].map {
                PassageSentence(index: $0.index, part: $0.part, parts: $0.parts, tokenStart: $0.tokenStart - from, tokenEnd: $0.tokenEnd - from)
            })
    }
}

/// One pass of the model inside a stored clip (lib/tts/timing.ts `TimingPart`).
struct TimingPart: Codable, Equatable, Sendable {
    /// Sample of the clip where its first frame lands.
    var at: Int
    /// Samples per duration frame.
    var spf: Double
    var ids: [Int]
    var dur: [Int]
}

/// What is stored next to each clip (lib/tts/timing.ts `ClipTiming`).
struct ClipTiming: Codable, Equatable, Sendable {
    var v = 1
    var sr: Int
    var parts: [TimingPart]
    /// Samples in the clip, and how many of them are near-silence at its start and end.
    var length: Int
    var lead: Int
    var tail: Int
}

/// One sentence's sound.
struct SentenceClip: Equatable, Sendable {
    var index: Int
    var part: Int
    var parts: Int
    var samples: [Float]
    var lead: Int
    var tail: Int
    var sampleRate: Int
    var timingParts: [TimingPart]

    var timing: ClipTiming {
        ClipTiming(sr: sampleRate, parts: timingParts, length: samples.count, lead: lead, tail: tail)
    }
}

/// How long speech takes in the chosen voice (from the page's `estimateSeconds`).
struct SpeechPace: Codable, Equatable, Sendable {
    var fixed: Double
    var perToken: Double
    /// Length to aim for when sound should start quickly.
    var first: Double

    func seconds(_ tokens: Int) -> Double { fixed + perToken * Double(tokens) }
}

enum Passages {
    /// Near-silence kept around a sentence (seconds), so soft first and last sounds survive.
    static let keepLead = 0.04
    /// Kokoro's own pause after a sentence is kept up to this long.
    static let keepTail = 0.65
    /// Between two parts of one very long sentence, ms.
    static let partPauseMs = 260.0

    /// `Math.round`: halves go up, also below zero.
    private static func round(_ x: Double) -> Int { Int((x + 0.5).rounded(.down)) }
    private static func isSound(_ id: Int) -> Bool { id > 16 && !(id >= 156 && id <= 158) }

    /// Audible, and made of real numbers (a chip in trouble can return nonsense).
    static func isUsable(_ samples: [Float]) -> Bool {
        var peak: Float = 0
        for s in samples {
            let v = abs(s)
            if !(v < 100) { return false }
            if v > peak { peak = v }
        }
        return peak > 1e-4
    }

    /// Loudness (dB) of consecutive steps.
    private static func envelope(_ x: [Float], step: Int) -> [Float] {
        let count = (x.count + step - 1) / step
        var out = [Float](repeating: 0, count: count)
        x.withUnsafeBufferPointer { p in
            for i in 0..<count {
                let from = i * step
                let to = min(p.count, from + step)
                var e = 0.0
                for k in from..<to {
                    let v = Double(p[k])
                    e += v * v
                }
                out[i] = Float(10 * log10(e / Double(max(1, to - from)) + 1e-10))
            }
        }
        return out
    }

    /// Cut a passage's audio into its sentences. `ids` and `durations` are what the model
    /// reports: every token sent (start and end markers included) and its number of frames.
    /// Nil if they don't belong to this passage: then its sentences have to be spoken one by one.
    static func split(_ passage: Passage, samples: [Float], sampleRate: Int, ids: [Int], durations: [Int]) -> [SentenceClip]? {
        let expected = Phonemes.encode(passage.phonemes)
        guard ids.count == expected.count + 2, durations.count == ids.count, Array(ids[1..<(ids.count - 1)]) == expected else { return nil }
        guard passage.sentences.allSatisfy({ $0.tokenStart >= 0 && $0.tokenStart < $0.tokenEnd && $0.tokenEnd <= expected.count }) else { return nil }
        var start = [Double](repeating: 0, count: ids.count + 1)
        for i in 0..<ids.count { start[i + 1] = start[i] + Double(max(0, durations[i])) }
        let frames = start[ids.count]
        guard frames > 0, !samples.isEmpty, !passage.sentences.isEmpty else { return nil }
        let spf = Double(samples.count) / frames
        // First sample of token `t` of the passage.
        func at(_ t: Int) -> Double { start[t + 1] * spf }

        let rate = Double(sampleRate)
        let step = max(1, round(rate * 0.005))
        let env = envelope(samples, step: step)
        let loud = env.sorted()[Int((Double(env.count) * 0.95).rounded(.down))]
        let quiet = Double(loud) - 42
        func isQuiet(_ i: Int) -> Bool { i < env.count && Double(env[i]) < quiet }

        let bounds: [(from: Double, last: Double)] = passage.sentences.map { s in
            var a = s.tokenStart
            var b = s.tokenEnd - 1
            while a < b && !isSound(expected[a]) { a += 1 }
            while b > a && !isSound(expected[b]) { b -= 1 }
            return (from: at(a), last: (at(b) + at(b + 1)) / 2)
        }
        // Cuts between neighbours: from the middle of the last sound on, the longest quiet
        // stretch, near its end (the pause belongs to the sentence before it).
        let lead = Int((keepLead * rate / Double(step)).rounded(.up))
        var cuts = [0]
        for n in 1..<max(1, bounds.count) {
            let lo = max(1, Int((bounds[n - 1].last / Double(step)).rounded(.down)))
            let hi = min(env.count - 2, max(lo + 1, Int((bounds[n].from / Double(step)).rounded(.up)) + 2))
            var best = lo
            var bestE = Double.infinity
            var longest = 0
            var run = 0
            var runEnd = -1
            var i = lo
            while i <= hi {
                let e = Double(env[i - 1]) + Double(env[i]) + Double(env[i + 1])
                if e < bestE {
                    bestE = e
                    best = i
                }
                run = isQuiet(i) ? run + 1 : 0
                if run > longest {
                    longest = run
                    runEnd = i
                }
                i += 1
            }
            let cut = longest >= 6 ? Double(runEnd + 1 - min(lead, longest >> 1)) : Double(best) + 0.5
            cuts.append(min(samples.count, round(cut * Double(step))))
        }
        cuts.append(samples.count)

        return passage.sentences.enumerated().map { n, s in
            let lo = (cuts[n] + step - 1) / step
            let hi = max(lo + 1, cuts[n + 1] / step)
            var first = lo
            while first < hi - 1 && isQuiet(first) { first += 1 }
            var last = hi - 1
            while last > first && isQuiet(last) { last -= 1 }
            let from = max(cuts[n], first * step - round(keepLead * rate))
            let to = min(cuts[n + 1], (last + 1) * step + round(keepTail * rate))
            var clip = from < to ? Array(samples[from..<to]) : []
            // No silence to cut in (two short sentences run together): let the sound die away instead of stopping short.
            let tight = Double(to - (last + 1) * step) < rate * 0.015
            fade(&clip, lead: round(rate * 0.004), tail: round(rate * (tight ? 0.04 : 0.012)))
            return SentenceClip(
                index: s.index, part: s.part, parts: s.parts, samples: clip,
                lead: max(0, first * step - from), tail: max(0, to - (last + 1) * step), sampleRate: sampleRate,
                timingParts: [
                    TimingPart(
                        at: round(at(s.tokenStart) - Double(from)), spf: spf, ids: Array(expected[s.tokenStart..<s.tokenEnd]),
                        dur: Array(durations[(s.tokenStart + 1)..<(s.tokenEnd + 1)]))
                ])
        }
    }

    private static func fade(_ x: inout [Float], lead: Int, tail: Int) {
        let a = min(lead, x.count >> 1)
        let b = min(tail, x.count >> 1)
        for i in 0..<a { x[i] = Float(Double(x[i]) * (Double(i) / Double(a))) }
        for i in 0..<b { x[x.count - 1 - i] = Float(Double(x[x.count - 1 - i]) * (Double(i) / Double(b))) }
    }

    /// Join the parts of one long sentence into a single clip, with a breath between them.
    static func join(_ parted: [SentenceClip]) -> SentenceClip? {
        guard let head = parted.first else { return nil }
        if parted.count == 1 { return head }
        let breath = round(partPauseMs / 1000 * Double(head.sampleRate))
        // A pass ends with more silence than a breath; drop the excess.
        var clips = parted
        for i in 0..<(clips.count - 1) {
            let extra = min(parted[i].tail, max(0, parted[i].tail + parted[i + 1].lead - breath))
            clips[i].samples.removeLast(min(extra, clips[i].samples.count))
            clips[i].tail -= extra
        }
        var out = clips[0]
        for i in 1..<clips.count {
            let gap = max(0, breath - clips[i - 1].tail - clips[i].lead)
            out.samples.append(contentsOf: repeatElement(0, count: gap))
            let at = out.samples.count
            out.samples.append(contentsOf: clips[i].samples)
            out.timingParts.append(
                contentsOf: clips[i].timingParts.map { TimingPart(at: $0.at + at, spf: $0.spf, ids: $0.ids, dur: $0.dur) })
        }
        out.part = 0
        out.parts = 1
        out.tail = clips[clips.count - 1].tail
        return out
    }

    /// Silence (ms) to insert after a clip so that the pause heard is at least `pauseMs`: what is
    /// already quiet at the two edges is taken off. `lead`: of the clip after it (nil: not made yet).
    static func gapMs(_ pauseMs: Int, tail: Int, lead: Int?, sampleRate: Int) -> Int {
        let next = lead.map { Double($0) / Double(sampleRate) } ?? keepLead
        return max(0, round(Double(pauseMs) - (Double(tail) / Double(sampleRate) + next) * 1000))
    }

    /// How many samples later `b` is than `a`, by where they match best (looked at every 8 samples).
    static func shift(from a: [Float], to b: [Float], within limit: Int) -> Int {
        var best = 0
        var bestScore = -Float.infinity
        for lag in stride(from: -limit, through: limit, by: 8) {
            var score: Float = 0
            for i in stride(from: max(0, -lag), to: min(a.count, b.count - lag), by: 3) { score += a[i] * b[i + lag] }
            if score > bestScore {
                bestScore = score
                best = lag
            }
        }
        return best
    }

    /// What to speak to start quickly at sentence `start` of a passage whose audio isn't stored:
    /// a short first piece, then the rest (`planFrom` in passages.ts). Positions in
    /// `passage.sentences`; nil when the passage itself is short and begins there.
    static func starters(_ passage: Passage, from start: Int, isHeading: (Int) -> Bool, pace: SpeechPace) -> [Range<Int>]? {
        let all = passage.sentences
        guard let k = all.firstIndex(where: { $0.index >= start }) else { return [] }
        if k == 0 && all[0].part == 0 && passage.seconds <= pace.first * 1.5 { return nil }
        if all.count - k < 2 { return [k..<all.count] }
        func size(_ n: Int) -> Int { all[n].tokenEnd - all[n].tokenStart }
        var n = k + 1
        var tokens = size(k)
        // A title alone is flat; take the first sentence with it when that isn't long.
        while n < all.count {
            let enough = isHeading(all[n - 1].index) ? pace.first * 1.6 : pace.first
            guard pace.seconds(tokens + 1 + size(n)) <= enough else { break }
            tokens += 1 + size(n)
            n += 1
        }
        guard n < all.count else { return [k..<n] }
        // Don't leave a scrap behind (short passes are Kokoro's weak spot).
        let rest = (n..<all.count).reduce(0) { $0 + size($1) + 1 }
        return pace.seconds(rest) < 2 ? [k..<all.count] : [k..<n, n..<all.count]
    }
}

/// Mixing two voices (lib/tts/kokoro/voices.ts `blendMelody`).
enum VoiceBlend {
    /// `share` of the other voice's melody (the second half of every row) in this voice's.
    static func mix(_ own: [Float], with other: [Float], share: Float, columns: Int) -> [Float] {
        guard own.count == other.count, columns > 1 else { return own }
        var out = own
        for i in out.indices where i % columns >= columns / 2 { out[i] = (1 - share) * own[i] + share * other[i] }
        return out
    }
}
