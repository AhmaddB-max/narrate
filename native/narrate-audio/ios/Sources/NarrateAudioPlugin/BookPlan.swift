import Foundation

// What the app knows about how the open book is spoken, and which of it is ready to be
// heard. The page turns text into sounds and sends them section by section (about 80
// sentences each); from then on everything here works without the page, which iOS puts to
// sleep when the screen is locked. Foundation only, tested by scripts/test-native-logic.mjs.

/// One section, as the page sends it (JSON, see lib/tts/native/speech.ts) and as it's stored.
struct SpeechSection: Codable, Equatable, Sendable {
    /// Sentences from ..< to.
    let from: Int
    let to: Int
    /// Silence after each of them, ms at 1×.
    let pauses: [Int]
    let passages: [Passage]

    /// Everything adds up (it came over a bridge or from a file).
    var isValid: Bool {
        guard from >= 0, from < to, pauses.count == to - from else { return false }
        return passages.allSatisfy { p in
            guard !p.key.isEmpty, p.key.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber) }), p.speed > 0, !p.sentences.isEmpty else { return false }
            var token = 0
            for s in p.sentences {
                guard s.index >= from, s.index < to, s.part >= 0, s.part < s.parts, s.tokenStart >= token, s.tokenEnd > s.tokenStart else { return false }
                token = s.tokenEnd
            }
            return true
        }
    }

    static func decode(_ json: String) -> SpeechSection? {
        guard let s = try? JSONDecoder().decode(SpeechSection.self, from: Data(json.utf8)), s.isValid else { return nil }
        return s
    }

    /// Silence (ms) between a passage and the next one.
    func gap(after passage: Passage, _ clips: [SentenceClip]) -> Int {
        guard let s = passage.sentences.last, let c = clips.last else { return 0 }
        let pause = s.part + 1 < s.parts ? Int(Passages.partPauseMs) : pauses[s.index - from]
        return Passages.gapMs(pause, tail: c.tail, lead: nil, sampleRate: c.sampleRate)
    }

    /// Clips of its sentences as one piece of audio, with their pauses (for short texts outside a book).
    func assemble(_ clips: [SentenceClip]) -> [Float] {
        var spoken: [(index: Int, clip: SentenceClip)] = []
        for i in from..<to {
            if let c = Passages.join(clips.filter { $0.index == i }) { spoken.append((i, c)) }
        }
        var out: [Float] = []
        for (k, x) in spoken.enumerated() {
            out.append(contentsOf: x.clip.samples)
            guard k + 1 < spoken.count else { break }
            let ms = Passages.gapMs(pauses[x.index - from], tail: x.clip.tail, lead: spoken[k + 1].clip.lead, sampleRate: x.clip.sampleRate)
            out.append(contentsOf: repeatElement(0, count: ms * x.clip.sampleRate / 1000))
        }
        return out
    }
}

/// Where a sentence's audio is: the n-th clip of a passage. A very long sentence has several.
struct ClipRef: Equatable {
    let passage: Passage
    let n: Int
    var key: String { passage.clipKey(n) }
}

/// How the whole book is spoken in one voice, filled in section by section.
final class BookPlan {
    /// Names the voice, the pronunciations and the rules it was made with. Another key: another plan.
    let key: String
    let count: Int
    /// First sentence of each section.
    let sectionStarts: [Int]
    private(set) var sections: [SpeechSection?]
    private var refs: [[ClipRef]]
    /// The sentences each clip is for (word-for-word the same passage twice in a book is one clip).
    private var owners: [String: [Int]] = [:]
    /// Changed since it was last stored.
    var isDirty = false

    enum Added { case new, same, different, invalid }

    /// Nil when the section starts don't make sense.
    init?(key: String, count: Int, sectionStarts: [Int]) {
        guard !key.isEmpty, count > 0, sectionStarts.first == 0, (sectionStarts.last ?? 0) < count,
            zip(sectionStarts, sectionStarts.dropFirst()).allSatisfy({ $0 < $1 })
        else { return nil }
        self.key = key
        self.count = count
        self.sectionStarts = sectionStarts
        sections = Array(repeating: nil, count: sectionStarts.count)
        refs = Array(repeating: [], count: count)
    }

    /// The section sentence `i` is in.
    func section(of i: Int) -> Int {
        var lo = 0
        var hi = sectionStarts.count - 1
        while lo < hi {
            let mid = (lo + hi + 1) / 2
            if sectionStarts[mid] <= i { lo = mid } else { hi = mid - 1 }
        }
        return lo
    }

    func knows(_ i: Int) -> Bool { i >= 0 && i < count && sections[section(of: i)] != nil }

    /// Clips of sentence `i`, in order (none: nothing to say, or not known yet).
    func clips(_ i: Int) -> [ClipRef] { i >= 0 && i < count ? refs[i] : [] }

    func pause(after i: Int) -> Int {
        guard i >= 0, i + 1 < count, let s = sections[section(of: i)] else { return 0 }
        return max(0, s.pauses[i - s.from])
    }

    /// Add what the page sent. `different`: this section is here already and sounds different
    /// now (a plan stored by another version of the app): nothing is changed, start over.
    func add(_ s: SpeechSection) -> Added {
        guard s.isValid, let k = sectionStarts.firstIndex(of: s.from) else { return .invalid }
        guard s.to == (k + 1 < sectionStarts.count ? sectionStarts[k + 1] : count) else { return .invalid }
        if let old = sections[k] { return old.passages == s.passages ? .same : .different }
        sections[k] = s
        for p in s.passages {
            for (n, x) in p.sentences.enumerated() {
                let ref = ClipRef(passage: p, n: n)
                refs[x.index].append(ref)
                owners[ref.key, default: []].append(x.index)
            }
        }
        isDirty = true
        return .new
    }

    /// Sections not here yet, the ones at and after sentence `near` first.
    func missing(near: Int = 0) -> [Int] {
        let first = section(of: min(max(0, near), count - 1))
        return (0..<sections.count).map { ($0 + first) % sections.count }.filter { sections[$0] == nil }
    }

    var isComplete: Bool { !sections.contains { $0 == nil } }

    /// Every clip of the book, as far as it's known.
    var allKeys: Set<String> { Set(owners.keys) }

    func sentences(for key: String) -> [Int] { owners[key] ?? [] }

    // MARK: On disk (next to the clips, and in a .narratebook)

    /// What is written: values only, so it can be handed to another thread.
    struct Stored: Codable, Sendable {
        let v: Int
        let key: String
        let count: Int
        let starts: [Int]
        let sections: [SpeechSection]

        func encoded() -> Data? { try? JSONEncoder().encode(self) }
    }

    var forStoring: Stored { Stored(v: 1, key: key, count: count, starts: sectionStarts, sections: sections.compactMap { $0 }) }

    static func decode(_ data: Data) -> BookPlan? {
        guard let s = try? JSONDecoder().decode(Stored.self, from: data), s.v == 1,
            let plan = BookPlan(key: s.key, count: s.count, sectionStarts: s.starts)
        else { return nil }
        for x in s.sections where plan.add(x) != .new { return nil }
        plan.isDirty = false
        return plan
    }
}

/// One thing for the voice to make.
struct SpeechJob: Equatable {
    let passage: Passage
    /// The clip each of its sentences becomes.
    let keys: [String]
    /// Kept on disk; otherwise it's only for starting sooner after a jump, and stays in memory.
    let store: Bool

    var index: Int { passage.sentences.first?.index ?? 0 }
    func covers(_ i: Int) -> Bool { passage.sentences.contains { $0.index == i } }
}

/// Which sentences can be heard, and what to make next.
final class BookAudio {
    let plan: BookPlan
    let pace: SpeechPace
    /// Titles, by sentence.
    private let headings: [Bool]
    /// Length of each sentence guessed from its text, until its section is known.
    private let guesses: [Double]

    /// Clips on disk.
    private(set) var stored = Set<String>()
    /// Clips the voice couldn't make (a short silence is played).
    private(set) var failed = Set<String>()
    /// Audio made only to start sooner, by the key of the clip it stands in for.
    private var memory: [String: SentenceClip] = [:]
    private var memoryOrder: [String] = []
    static let memoryLimit = 40

    private var saved: [Bool]
    /// Sentences that need nothing more to be heard offline.
    private(set) var savedCount = 0
    /// Expected start of each sentence at 1×, and the end of the book.
    private(set) var starts: [Double] = [0]

    init(plan: BookPlan, headings: [Bool], guesses: [Double], pace: SpeechPace, stored: Set<String> = []) {
        self.plan = plan
        self.headings = headings
        self.guesses = guesses
        self.pace = pace
        self.stored = stored
        saved = Array(repeating: false, count: plan.count)
        refresh(0..<plan.count)
        measure()
    }

    // MARK: What's here

    func add(_ s: SpeechSection) -> BookPlan.Added {
        let r = plan.add(s)
        if r == .new {
            refresh(s.from..<s.to)
            measure()
        }
        return r
    }

    /// Clips were added or removed outside (an imported book).
    func setStored(_ keys: Set<String>) {
        stored = keys
        refresh(0..<plan.count)
    }

    func markStored(_ keys: [String]) {
        for k in keys {
            stored.insert(k)
            failed.remove(k)
            forgetMemory(k)
        }
        for k in keys { refresh(plan.sentences(for: k)) }
    }

    /// A stored clip turned out to be damaged.
    func forget(_ key: String) {
        stored.remove(key)
        refresh(plan.sentences(for: key))
    }

    func markFailed(_ key: String) { failed.insert(key) }

    func remember(_ clip: SentenceClip, as key: String) {
        guard !stored.contains(key) else { return }
        forgetMemory(key)
        memory[key] = clip
        memoryOrder.append(key)
        if memoryOrder.count > Self.memoryLimit { forgetMemory(memoryOrder[0]) }
    }

    func remembered(_ key: String) -> SentenceClip? { memory[key] }

    /// Keep another plan's audio in memory where this one has the same clips.
    func takeMemory(from old: BookAudio) {
        for key in old.memoryOrder where !plan.sentences(for: key).isEmpty {
            if let clip = old.memory[key] { remember(clip, as: key) }
        }
    }

    private func forgetMemory(_ key: String) {
        if memory.removeValue(forKey: key) != nil { memoryOrder.removeAll { $0 == key } }
    }

    /// Its text is known and everything it needs is here (or can't be made).
    func isReady(_ i: Int) -> Bool {
        guard plan.knows(i) else { return false }
        return plan.clips(i).allSatisfy { stored.contains($0.key) || memory[$0.key] != nil || failed.contains($0.key) }
    }

    private func refresh<S: Sequence>(_ sentences: S) where S.Element == Int {
        for i in sentences {
            let now = plan.knows(i) && plan.clips(i).allSatisfy { stored.contains($0.key) }
            if now != saved[i] {
                saved[i] = now
                savedCount += now ? 1 : -1
            }
        }
    }

    // MARK: Time

    private func measure() {
        var out: [Double] = []
        out.reserveCapacity(plan.count + 1)
        var t = 0.0
        for i in 0..<plan.count {
            out.append(t)
            if plan.knows(i) {
                for r in plan.clips(i) {
                    let s = r.passage.sentences[r.n]
                    t += r.passage.seconds * Double(s.tokenEnd - s.tokenStart) / Double(max(1, r.passage.tokens))
                }
                // Part of the pause is in the passage's own length already.
                t += Double(max(0, plan.pause(after: i) - 400)) / 1000
            } else {
                t += i < guesses.count ? guesses[i] : 3
            }
        }
        out.append(t)
        starts = out
    }

    /// Listening time (seconds at `rate`) ready from sentence `from` on, and the first
    /// sentence that isn't ready (nil: ready to the end, or for longer than `limit`).
    func buffered(from: Int, limit: Double, rate: Double) -> (seconds: Double, missing: Int?) {
        var i = from
        while i < plan.count {
            let secs = (starts[i] - starts[from]) / max(0.25, rate)
            if !isReady(i) { return (secs, i) }
            if secs > limit { return (secs, nil) }
            i += 1
        }
        return (.infinity, nil)
    }

    /// Speech still to be made for the whole book, in seconds of audio.
    var secondsToMake: Double {
        var t = 0.0
        for (k, s) in plan.sections.enumerated() {
            if let s {
                for p in s.passages where needsMaking(p) { t += p.seconds }
            } else {
                let end = k + 1 < plan.sectionStarts.count ? plan.sectionStarts[k + 1] : plan.count
                t += starts[end] - starts[plan.sectionStarts[k]]
            }
        }
        return t
    }

    private func needsMaking(_ p: Passage) -> Bool {
        p.sentences.indices.contains { !stored.contains(p.clipKey($0)) && !failed.contains(p.clipKey($0)) }
    }

    /// Every sentence is known, and either stored or impossible to make.
    var isFinished: Bool { plan.isComplete && nextToSave(from: 0) == nil }

    // MARK: What to make

    /// The whole passage, to keep.
    private func regular(_ p: Passage) -> SpeechJob {
        SpeechJob(passage: p, keys: p.sentences.indices.map { p.clipKey($0) }, store: true)
    }

    private func starter(_ p: Passage, _ range: Range<Int>) -> SpeechJob {
        SpeechJob(passage: p.cut(range), keys: range.map { p.clipKey($0) }, store: false)
    }

    /// What to make so sentence `i` can be heard (nil: nothing is missing, or its text isn't here).
    /// Normally its whole passage. When the listener jumped into the middle of one, only the part
    /// from there on; with `quick` (nothing is playing yet), a short first piece of that.
    func job(for i: Int, quick: Bool) -> SpeechJob? {
        guard plan.knows(i), let r = plan.clips(i).first(where: { !stored.contains($0.key) && memory[$0.key] == nil && !failed.contains($0.key) }) else { return nil }
        let p = r.passage
        // Part of it is stored (the app was closed while storing it): make it again whole.
        if (0..<r.n).contains(where: { stored.contains(p.clipKey($0)) }) { return regular(p) }
        if r.n == 0 && !quick { return regular(p) }
        guard quick else { return starter(p, r.n..<p.sentences.count) }
        // From this very clip on (when it's a later part of a long sentence, the parts before it are here).
        guard let cuts = Passages.starters(p, from: i, isHeading: { $0 < self.headings.count && self.headings[$0] }, pace: pace), let first = cuts.first
        else { return regular(p) }
        return starter(p, first)
    }

    /// The next passage to store for the whole book: from sentence `from` to the end, then from the start.
    func nextToSave(from: Int) -> SpeechJob? {
        func look(_ range: Range<Int>) -> SpeechJob? {
            for i in range where !saved[i] {
                for r in plan.clips(i) where !stored.contains(r.key) && !failed.contains(r.key) { return regular(r.passage) }
            }
            return nil
        }
        let start = min(max(0, from), plan.count)
        return look(start..<plan.count) ?? look(0..<start)
    }
}

/// Files in a book's clip folder.
enum ClipFiles {
    static let plan = "plan.json"

    /// `<passage key>.<n>` (audio made before passages was named `<hex>-<hex>` after its text).
    static func isKey(_ s: String) -> Bool {
        let parts = s.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 2, !parts[0].isEmpty, parts[0].count <= 40, !parts[1].isEmpty, parts[1].count <= 4 else { return false }
        return parts[0].allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber) } && parts[1].allSatisfy { $0.isASCII && $0.isNumber }
    }

    static func split(_ name: String) -> (base: String, ext: String) {
        guard let dot = name.lastIndex(of: ".") else { return (name, "") }
        return (String(name[..<dot]), String(name[name.index(after: dot)...]))
    }

    /// Clips that can be played: the audio and its timing are both there.
    static func playable(_ names: [String]) -> Set<String> {
        var audio = Set<String>()
        var timing = Set<String>()
        for name in names {
            let (base, ext) = split(name)
            guard isKey(base) else { continue }
            if ext == "m4a" || ext == "caf" { audio.insert(base) } else if ext == "json" { timing.insert(base) }
        }
        return audio.intersection(timing)
    }

    /// Audio from before passages: nothing can play it any more.
    static func fromBeforePassages(_ names: [String]) -> [String] {
        names.filter { name in
            let (base, ext) = split(name)
            return ["m4a", "caf", "json", "skip"].contains(ext) && name != plan && !name.hasPrefix(".") && !isKey(base)
        }
    }

    /// Clips that aren't in the book's (complete) plan: its text or a pronunciation changed since.
    static func unused(_ names: [String], wanted: Set<String>) -> [String] {
        names.filter { name in
            let (base, _) = split(name)
            return isKey(base) && !wanted.contains(base)
        }
    }
}
