// Checks the app's own copy of the passage logic (Passages.swift, BookPlan.swift, TextTools.swift)
// against what the website's TypeScript makes of the same book and audio.
// Run by scripts/test-native-logic.mjs; needs only Foundation (works on a Mac or on Linux).
import Foundation

let folder = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "/tmp/vec"
var failures = 0
var checks = 0
func check(_ name: String, _ ok: Bool, _ detail: @autoclosure () -> String = "") {
    checks += 1
    if !ok { failures += 1 }
    print("\(ok ? "PASS" : "FAIL")  \(name)\(ok ? "" : "  — " + detail())")
}

func floats(_ name: String) -> [Float] {
    guard let d = try? Data(contentsOf: URL(fileURLWithPath: folder + "/" + name)) else { return [] }
    var out = [Float](repeating: 0, count: d.count / 4)
    _ = out.withUnsafeMutableBytes { d.copyBytes(to: $0) }
    return out
}

// MARK: - The vectors

struct Encoded: Decodable { let text: String; let ids: [Int] }
struct Plan: Decodable { let key: String; let voice: String; let sectionStarts: [Int]; let pace: SpeechPace }
struct Starter: Decodable { let regular: Bool; let ids: [Int]; let sentences: [PassageSentence] }
struct Sentence: Decodable { let keys: [String]; let pause: Int; let starters: [Starter] }
struct TestBook: Decodable { let plan: Plan; let count: Int; let headings: [Bool]; let ends: [Bool]; let sections: [String]; let sentences: [Sentence] }
struct Timing: Decodable { let sr: Int; let parts: [TimingPart] }
struct Clip: Decodable { let index: Int; let part: Int; let parts: Int; let length: Int; let lead: Int; let tail: Int; let timing: Timing }
struct Split: Decodable { let name: String; let sampleRate: Int; let passage: Passage; let ids: [Int]; let durations: [Int]; let clips: [Clip]? }
struct Join: Decodable { let clips: [Clip]; let joined: Clip }
struct Gap: Decodable { let pause: Int; let tail: Int; let lead: Int?; let gap: Int }
struct Vectors: Decodable { let encode: [Encoded]; let books: [TestBook]; let splits: [Split]; let joins: [Join]; let gaps: [Gap] }

let v = try JSONDecoder().decode(Vectors.self, from: Data(contentsOf: URL(fileURLWithPath: folder + "/vectors.json")))

/// Largest difference between two lists of samples (infinite when they aren't the same length).
func distance(_ a: ArraySlice<Float>, _ b: ArraySlice<Float>) -> Float {
    a.count == b.count ? zip(a, b).reduce(0) { max($0, abs($1.0 - $1.1)) } : .infinity
}
func same(_ a: SentenceClip, _ b: Clip) -> Bool {
    a.index == b.index && a.part == b.part && a.parts == b.parts && a.samples.count == b.length && a.lead == b.lead && a.tail == b.tail
        && a.sampleRate == b.timing.sr && a.timingParts.count == b.timing.parts.count
        && zip(a.timingParts, b.timing.parts).allSatisfy { $0.at == $1.at && abs($0.spf - $1.spf) < 1e-9 && $0.ids == $1.ids && $0.dur == $1.dur }
}

// MARK: - Sounds, cutting, joining, pauses

check("phonemes get the same numbers (\(v.encode.count) texts)", v.encode.allSatisfy { Phonemes.encode($0.text) == $0.ids })

var cut = 0
var refused = 0
var worst: Float = 0
var wrong: [String] = []
for s in v.splits {
    let mine = Passages.split(s.passage, samples: floats(s.name + ".in.f32"), sampleRate: s.sampleRate, ids: s.ids, durations: s.durations)
    guard let theirs = s.clips else {
        refused += 1
        if mine != nil { wrong.append(s.name) }
        continue
    }
    cut += 1
    guard let mine, mine.count == theirs.count, zip(mine, theirs).allSatisfy({ same($0, $1) }) else {
        wrong.append(s.name)
        continue
    }
    let samples = mine.flatMap { $0.samples }
    worst = max(worst, distance(samples[...], floats(s.name + ".out.f32")[...]))
}
check("\(cut) passages are cut into the same clips, \(refused) refused alike (largest sample difference \(worst))", wrong.isEmpty && worst < 1e-6, wrong.joined(separator: ", "))
check("real passages among them: \(v.splits.filter { $0.name.hasPrefix("real") }.count)", true)

wrong = []
for (k, j) in v.joins.enumerated() {
    let samples = floats("join\(k).in.f32")
    var at = 0
    let clips = j.clips.map { c -> SentenceClip in
        defer { at += c.length }
        return SentenceClip(
            index: c.index, part: c.part, parts: c.parts, samples: Array(samples[at..<(at + c.length)]), lead: c.lead, tail: c.tail, sampleRate: c.timing.sr,
            timingParts: c.timing.parts)
    }
    guard let mine = Passages.join(clips), same(mine, j.joined), distance(mine.samples[...], floats("join\(k).out.f32")[...]) == 0 else {
        wrong.append("\(k)")
        continue
    }
}
check("\(v.joins.count) joins are the same", wrong.isEmpty, wrong.joined(separator: ", "))
check("\(v.gaps.count) pauses are the same", v.gaps.allSatisfy { Passages.gapMs($0.pause, tail: $0.tail, lead: $0.lead, sampleRate: 24_000) == $0.gap })
check("nonsense from the model is noticed", !Passages.isUsable([0, .nan]) && !Passages.isUsable([0, 0]) && !Passages.isUsable([500]) && !Passages.isUsable([]) && Passages.isUsable([0, 0.1]))

// MARK: - The plan

func makePlan(_ b: TestBook, only: [Int]? = nil) -> BookPlan {
    let plan = BookPlan(key: b.plan.key, count: b.count, sectionStarts: b.plan.sectionStarts)!
    for k in only ?? Array(b.sections.indices) {
        guard let s = SpeechSection.decode(b.sections[k]) else { check("section \(k) can be read", false); continue }
        if plan.add(s) != .new { check("section \(k) fits", false) }
    }
    return plan
}

for b in v.books {
    let plan = makePlan(b)
    check("\(b.plan.voice): the plan is complete and every sentence has the page's clips and pauses", plan.isComplete && b.sentences.indices.allSatisfy {
        plan.clips($0).map(\.key) == b.sentences[$0].keys && plan.pause(after: $0) == b.sentences[$0].pause
    })
    let audio = BookAudio(plan: plan, headings: b.headings, guesses: [], pace: b.plan.pace)
    // Starting at any sentence: the same pieces as the page would make.
    var off: [Int] = []
    var cuts = 0
    for i in b.sentences.indices where !b.sentences[i].keys.isEmpty {
        let want = b.sentences[i].starters
        guard let p = plan.clips(i).first?.passage else { continue }
        let mine: [Passage]
        if let ranges = Passages.starters(p, from: i, isHeading: { b.headings[$0] }, pace: b.plan.pace) {
            mine = ranges.map { p.cut($0) }
            cuts += 1
            if want.contains(where: { $0.regular }) { off.append(i) }
        } else {
            mine = [p]
            if want.count != 1 || !want[0].regular { off.append(i) }
        }
        if mine.map({ Phonemes.encode($0.phonemes) }) != want.map(\.ids) || mine.map(\.sentences) != want.map(\.sentences) { off.append(i) }
        let job = audio.job(for: i, quick: true)
        if job.map({ Phonemes.encode($0.passage.phonemes) }) != want.first?.ids || job?.store != want.first?.regular { off.append(i) }
    }
    check("\(b.plan.voice): starting anywhere makes the page's starter passages (\(cuts) of \(b.count) need one)", off.isEmpty, "\(off.prefix(10))")
    // Stored and read again.
    let again = plan.forStoring.encoded().flatMap(BookPlan.decode)
    check("\(b.plan.voice): the plan survives being stored", again != nil && again!.isComplete && again!.key == plan.key && b.sentences.indices.allSatisfy { again!.clips($0) == plan.clips($0) })
}

let b = v.books[0]
let last = b.plan.sectionStarts.count - 1
check("the book has several sections", last >= 1)

// MARK: - Sections arriving in any order

do {
    let plan = makePlan(b, only: [last])
    let audio = BookAudio(plan: plan, headings: b.headings, guesses: Array(repeating: 4, count: b.count), pace: b.plan.pace)
    let end = b.plan.sectionStarts[last]
    check("sentences of a section that isn't here are unknown, not silent", !plan.knows(0) && !audio.isReady(0) && plan.knows(end) && audio.job(for: 0, quick: true) == nil)
    check("missing sections are asked for from the listener on", plan.missing(near: end) == Array(0..<last) && plan.missing() == Array(0..<last))
    check("a section can't be added twice", plan.add(SpeechSection.decode(b.sections[last])!) == .same)
    let first = SpeechSection.decode(b.sections[0])!
    check("a section that sounds different is noticed", {
        let p = first.passages[0]
        let other = Passage(key: "other", phonemes: p.phonemes, speed: p.speed, seconds: p.seconds, sentences: p.sentences)
        _ = audio.add(first)
        return plan.add(SpeechSection(from: first.from, to: first.to, pauses: first.pauses, passages: [other] + first.passages.dropFirst())) == .different
    }())
    check("a section from another book is refused", plan.add(SpeechSection(from: 1, to: 3, pauses: [0, 0], passages: [])) == .invalid && SpeechSection.decode("{\"from\":0}") == nil && SpeechSection.decode("nonsense") == nil)
    check("a passage key that could leave the clip folder is refused", SpeechSection.decode("{\"from\":0,\"to\":1,\"pauses\":[0],\"passages\":[{\"key\":\"../a\",\"phonemes\":\"a\",\"speed\":1,\"seconds\":1,\"sentences\":[[0,0,1,0,1]]}]}") == nil)
}

// MARK: - A whole book, as the engine makes it

func clip(_ index: Int) -> SentenceClip {
    SentenceClip(index: index, part: 0, parts: 1, samples: [0.1], lead: 0, tail: 0, sampleRate: 24_000, timingParts: [])
}

do {
    let audio = BookAudio(plan: makePlan(b), headings: b.headings, guesses: [], pace: b.plan.pace)
    let silent = b.sentences.filter { $0.keys.isEmpty }.count
    check("sentences with nothing to say count as saved (\(silent))", silent > 0 && audio.savedCount == silent)
    // The listener jumps into the middle of a passage of three or more.
    let at = b.sentences.indices.first { i in
        guard let r = audio.plan.clips(i).first else { return false }
        return r.n == 1 && r.passage.sentences.count >= 4
    }!
    var jobs: [SpeechJob] = []
    let whole = audio.plan.clips(at)[0].passage
    var i = at
    var quick = true
    while i <= whole.sentences.last!.index, let j = audio.job(for: i, quick: quick) {
        jobs.append(j)
        for (k, key) in j.keys.enumerated() { audio.remember(clip(j.passage.sentences[k].index), as: key) }
        quick = false
        i = audio.buffered(from: at, limit: 60, rate: 1).missing ?? b.count
    }
    check("a jump into a passage: a starter, then the rest of it, both in memory only", jobs.count == b.sentences[at].starters.count && jobs.allSatisfy { !$0.store } && jobs.flatMap(\.keys).count == whole.sentences.count - 1, "\(jobs.count)")
    let next = audio.job(for: i, quick: false)
    check("after it the book's regular passages carry on, whole", next?.store == true && next?.keys.count == next?.passage.sentences.count && next?.passage.sentences.first?.index == i)
    check("audio in memory doesn't count as saved", audio.savedCount == silent)
    let save = audio.nextToSave(from: at)
    check("saving makes that passage again as a whole", save?.passage == whole && save?.store == true)
    audio.markStored(save!.keys)
    check("…and then the memory copy is dropped", save!.keys.allSatisfy { audio.remembered($0) == nil } && audio.isReady(at))
    // Save everything.
    var n = 1
    var stored: [String] = save!.keys
    var twice = 0
    while let j = audio.nextToSave(from: at) {
        if j.keys.allSatisfy({ stored.contains($0) }) { twice += 1 }
        audio.markStored(j.keys)
        stored += j.keys
        n += 1
        if n > 5000 { break }
    }
    check("saving the whole book makes every passage once (\(n) passages)", audio.savedCount == b.count && audio.isFinished && twice == 0 && Set(stored) == audio.plan.allKeys && audio.secondsToMake == 0, "\(audio.savedCount)/\(b.count)")
    let bad = audio.plan.clips(at)[0].key
    audio.forget(bad)
    check("a damaged clip is made again, with its passage", audio.savedCount < b.count && !audio.isReady(at) && audio.job(for: at, quick: false)?.keys.contains(bad) == true && audio.job(for: at, quick: false)?.store == true)
    audio.markFailed(bad)
    check("a clip that can't be made doesn't block the rest", audio.isReady(at) && audio.isFinished && audio.savedCount < b.count)
    for k in 0..<100 { audio.remember(clip(k), as: "m\(k).0") }
    check("memory stays small", audio.remembered("m0.0") == nil && audio.remembered("m99.0") != nil)
}

// A sentence in several parts.
do {
    let audio = BookAudio(plan: makePlan(b), headings: b.headings, guesses: [], pace: b.plan.pace)
    let i = b.sentences.indices.first { b.sentences[$0].keys.count >= 3 }!
    let refs = audio.plan.clips(i)
    audio.markStored(audio.job(for: i, quick: false).map { $0.store ? $0.keys : [] } ?? [])
    var guardCount = 0
    while !audio.isReady(i), let j = audio.job(for: i, quick: false), guardCount < 20 {
        if j.store { audio.markStored(j.keys) } else { for (k, key) in j.keys.enumerated() { audio.remember(clip(j.passage.sentences[k].index), as: key) } }
        guardCount += 1
    }
    check("a very long sentence is ready once all its \(refs.count) parts are", audio.isReady(i) && refs.count == refs[0].passage.sentences.last.map { _ in refs.count })
}

// A pronunciation fix: only what it touches is made again.
do {
    let c = v.books[1]
    let other = BookPlan(key: "x", count: c.count, sectionStarts: c.plan.sectionStarts)!
    let s0 = SpeechSection.decode(c.sections[0])!
    // (The test book repeats itself, and the same passage twice is one clip: take one that occurs once.)
    let before = makePlan(c)
    let p = s0.passages.first { before.sentences(for: $0.clipKey(0)).count == 1 }!
    let changed = Passage(key: "fixed1", phonemes: p.phonemes, speed: p.speed, seconds: p.seconds, sentences: p.sentences)
    _ = other.add(SpeechSection(from: s0.from, to: s0.to, pauses: s0.pauses, passages: s0.passages.map { $0 == p ? changed : $0 }))
    for k in 1..<c.sections.count { _ = other.add(SpeechSection.decode(c.sections[k])!) }
    let have = before.allKeys
    let audio = BookAudio(plan: other, headings: c.headings, guesses: [], pace: c.plan.pace, stored: have)
    var made: [String] = []
    while let j = audio.nextToSave(from: 0) {
        made.append(j.passage.key)
        audio.markStored(j.keys)
    }
    check("a pronunciation fix remakes only its passage", made == ["fixed1"], "\(made)")
    let names = have.flatMap { [$0 + ".m4a", $0 + ".json"] } + ["plan.json", "fixed1.0.m4a", "fixed1.0.json", "cbf29ce484222325-1a.m4a", "cbf29ce484222325-1a.json", "9f-3.skip", ".tmp-1.m4a"]
    let unused = Set(ClipFiles.unused(names, wanted: other.allKeys))
    check("…and the old clips of that passage are the only ones cleared out", unused == Set(have.subtracting(other.allKeys).flatMap { [$0 + ".m4a", $0 + ".json"] }) && !unused.isEmpty)
    check("audio from before passages is recognised", Set(ClipFiles.fromBeforePassages(names)) == ["cbf29ce484222325-1a.m4a", "cbf29ce484222325-1a.json", "9f-3.skip"])
    check("a clip without its timing isn't playable", ClipFiles.playable(["a1.0.m4a", "a1.0.json", "a1.1.m4a", "plan.json"]) == ["a1.0"])
}

// A short text outside a book.
do {
    let s = SpeechSection.decode(b.sections[0])!
    let two = SpeechSection(from: 0, to: 2, pauses: [500, 0], passages: [])
    let c0 = SentenceClip(index: 0, part: 0, parts: 1, samples: Array(repeating: 1, count: 2400), lead: 0, tail: 1200, sampleRate: 24_000, timingParts: [])
    var c1 = c0
    c1.index = 1
    c1.lead = 1200
    let out = two.assemble([c1, c0])
    check("a short text is put together with its pauses (500 ms, of which 100 ms is in the clips)", out.count == 2400 + 9600 + 2400 && out[2400] == 0 && s.isValid, "\(out.count)")
}
check("voices are mixed in the melody half only", VoiceBlend.mix([1, 1, 1, 1, 1, 1, 1, 1], with: [3, 3, 3, 3, 3, 3, 3, 3], share: 0.5, columns: 4) == [1, 1, 2, 2, 1, 1, 2, 2])
check("a delay between two recordings is found", {
    let a = (0..<4000).map { Float(sin(Double($0) * Double($0) * 0.0001)) }
    return Passages.shift(from: a, to: Array(repeating: 0, count: 1024) + a, within: 3000) == 1024 && Passages.shift(from: a, to: a + [0, 0], within: 3000) == 0
}())

// MARK: - Time and paragraphs

do {
    let audio = BookAudio(plan: makePlan(b), headings: b.headings, guesses: [], pace: b.plan.pace)
    let starts = audio.starts
    check("sentence times only go up", starts.count == b.count + 1 && zip(starts, starts.dropFirst()).allSatisfy { $0 <= $1 })
    audio.markStored(audio.plan.clips(0)[0].passage.sentences.indices.map { audio.plan.clips(0)[0].passage.clipKey($0) })
    let r = audio.buffered(from: 0, limit: 60, rate: 1)
    let r2 = audio.buffered(from: 0, limit: 60, rate: 2)
    check("listening time counts at the listener's speed", r.missing != nil && r.seconds > 3 && abs(r.seconds / 2 - r2.seconds) < 1e-9)

    let ends = [true, false, false, true, false, true, true]
    check(
        "lock-screen buttons go by paragraph, not by pause",
        (0..<7).map { TextTools.blockStart($0, ends: ends) } == [0, 1, 1, 1, 4, 4, 6] && (0..<7).map { TextTools.nextBlockStart($0, ends: ends) } == [1, 4, 4, 4, 6, 6, 6]
            && (0..<7).map { TextTools.prevBlockStart($0, ends: ends) } == [0, 0, 1, 1, 1, 4, 4] && TextTools.nextBlockStart(3, ends: []) == 0)
}

print("\n\(checks) checks, \(failures) failed")
exit(failures == 0 ? 0 : 1)
