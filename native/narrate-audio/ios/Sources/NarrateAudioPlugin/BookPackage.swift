import Foundation

/// A prepared book in one file, `<Title>.narratebook`, so a book made on the Mac (fast,
/// plugged in) can be sent to the iPhone (AirDrop, Files) and played there with no
/// generating at all.
///
/// The file is an ordinary ZIP archive with every entry *stored* (not compressed):
/// AAC audio doesn't get smaller when zipped, storing keeps writing and reading a
/// plain copy, and any Mac can still open it (rename to .zip) to look inside. Written
/// and read here, one entry at a time (no extra library, never the whole book in memory).
///
///   manifest.json        format, versions, book id, title, author, voice (see `Manifest`)
///   book.json            the book exactly as the app stores it (cleaned text, chapters…)
///   extras.json          optional: reading place, bookmarks, pronunciations (from the page)
///   plan.json            how the book is spoken (BookPlan): with it the iPhone plays the book at once,
///                        without working out its sounds again
///   clips/<key>.json     a sentence's word timings, as ClipStore stores them
///   clips/<key>.m4a      a sentence's audio (AAC, 24 kHz mono), as ClipStore stores it
///                        (.caf for the rare sentence the AAC encoder refused)
///
/// Format 1 (before passages) had one clip per sentence, spoken on its own and named after
/// its text. Nothing can play those any more, so such files are refused with an explanation.
///
/// Plain ZIP limits apply (no ZIP64): at most 65,535 files and 4 GB. A ten-hour book is
/// about 200 MB and 15,000 files.
enum BookPackage {
    static let fileExtension = "narratebook"
    static let format = "narratebook"
    /// Bump when the layout changes in a way an older app can't read.
    static let formatVersion = 2
    /// The oldest format whose audio can still be played.
    static let oldestVersion = 2

    struct Failure: LocalizedError {
        let message: String
        init(_ message: String) { self.message = message }
        var errorDescription: String? { message }
    }

    struct ExportRequest {
        let bookId: String
        let voice: String
        let title: String
        let author: String?
        /// The book as the page stores it (JSON text).
        let bookJSON: String
        /// Reading place, bookmarks, pronunciations (JSON text, may be empty).
        let extrasJSON: String
    }

    struct ExportResult {
        let url: URL
        let bytes: Int64
        let clips: Int
        /// Sentences in the book, and how many of them can be heard (when its plan is known).
        let sentences: Int?
        let prepared: Int?
    }

    struct Imported {
        let bookId: String
        let title: String
        let voice: String
        let clips: Int
        let bytes: Int64
        let manifestJSON: String
        let bookJSON: String
        let extrasJSON: String
    }

    static var appVersion: String {
        let info = Bundle.main.infoDictionary
        let short = info?["CFBundleShortVersionString"] as? String ?? "?"
        let build = info?["CFBundleVersion"] as? String ?? "?"
        return "\(short) (\(build))"
    }

    // MARK: - Export

    /// Where finished packages wait to be shared (emptied before each export).
    static var exportFolder: URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("Narrate exports", isDirectory: true)
    }

    /// A file name from the book title ("<Title>.narratebook").
    static func fileName(for title: String) -> String {
        let bad = CharacterSet(charactersIn: "/\\:?%*|\"<>").union(.controlCharacters).union(.newlines)
        let cleaned = title.unicodeScalars.map { bad.contains($0) ? " " : String($0) }.joined()
            .split(separator: " ", omittingEmptySubsequences: true).joined(separator: " ")
        let base = String(cleaned.prefix(80)).trimmingCharacters(in: CharacterSet(charactersIn: " ."))
        return (base.isEmpty ? "Book" : base) + "." + fileExtension
    }

    /// Write the package. Runs off the main thread; `progress(done, total)` is called as clips are added.
    static func export(_ r: ExportRequest, store: ClipStore, progress: (Int, Int) -> Void) throws -> ExportResult {
        let fm = FileManager.default
        let folder = exportFolder
        try? fm.removeItem(at: folder)
        try fm.createDirectory(at: folder, withIntermediateDirectories: true)
        let url = folder.appendingPathComponent(fileName(for: r.title))

        // The clips: every stored sentence of this book and voice. When its whole plan is known,
        // only the ones the book uses now.
        let dir = store.folder(book: r.bookId, voice: r.voice)
        let names = store.files(book: r.bookId, voice: r.voice)
        let plan = store.readPlan(book: r.bookId, voice: r.voice)
        var keys = ClipFiles.playable(names)
        if let plan, plan.isComplete { keys.formIntersection(plan.allKeys) }
        let audio = names.filter { name in
            let (base, ext) = ClipFiles.split(name)
            return (ext == "m4a" || ext == "caf") && keys.contains(base)
        }.sorted()
        if audio.isEmpty, !ClipFiles.fromBeforePassages(names).isEmpty {
            throw Failure("Narrate's narration has improved, so this book's audio has to be made again. Open the book, prepare it, then send it.")
        }
        guard !audio.isEmpty else {
            throw Failure("Nothing has been prepared for this book yet in this voice. Prepare it first, then send it.")
        }
        let fileCount = 4 + audio.count * 2
        guard fileCount < Int(UInt16.max) else {
            throw Failure("This book is too long to send as one file (more than 30,000 sentences).")
        }

        var manifest: [String: Any] = [
            "format": format,
            "formatVersion": formatVersion,
            "appVersion": appVersion,
            "createdAt": ISO8601DateFormatter().string(from: Date()),
            "createdOnMac": ProcessInfo.processInfo.isiOSAppOnMac,
            "bookId": r.bookId,
            "title": r.title,
            "voice": r.voice,
            // Clips are made at 1× and played at any speed: nothing in the package depends on the speed.
            "rateIndependent": true,
            "sampleRate": Int(ClipStore.sampleRate),
            "clipFormat": "aac-m4a-48kbps",
            "clips": audio.count,
            "hasPlan": plan != nil,
            // Narrate makes its covers from the title; there is no cover image to send.
            "hasCover": false,
        ]
        if let a = r.author { manifest["author"] = a }
        var sentences: Int?
        var prepared: Int?
        if let plan {
            // (The guesses and the pace don't matter for counting.)
            let count = BookAudio(plan: plan, headings: [], guesses: [], pace: SpeechPace(fixed: 0, perToken: 0, first: 0), stored: keys).savedCount
            (sentences, prepared) = (plan.count, count)
            manifest["sentences"] = plan.count
            manifest["prepared"] = count
        }

        let writer = try StoredZipWriter(url: url)
        var finished = false
        defer { if !finished { writer.abandon(); try? fm.removeItem(at: url) } }
        try writer.add(name: "manifest.json", data: try JSONSerialization.data(withJSONObject: manifest, options: [.prettyPrinted, .sortedKeys]))
        try writer.add(name: "book.json", data: Data(r.bookJSON.utf8))
        if !r.extrasJSON.isEmpty { try writer.add(name: "extras.json", data: Data(r.extrasJSON.utf8)) }
        if let data = plan?.forStoring.encoded() { try writer.add(name: ClipFiles.plan, data: data) }
        progress(0, audio.count)
        for (k, name) in audio.enumerated() {
            // Timings first, as ClipStore writes them (once the audio is there, the clip is complete).
            let timing = ClipFiles.split(name).base + ".json"
            try writer.add(name: "clips/\(timing)", data: try Data(contentsOf: dir.appendingPathComponent(timing)))
            try writer.add(name: "clips/\(name)", data: try Data(contentsOf: dir.appendingPathComponent(name)))
            if k % 25 == 0 || k == audio.count - 1 { progress(k + 1, audio.count) }
        }
        try writer.finish()
        finished = true
        let bytes = (try? fm.attributesOfItem(atPath: url.path)[.size] as? NSNumber)?.int64Value ?? 0
        NativeLog.shared.log("export", nil, ["clips": audio.count, "bytes": bytes, "sentences": sentences ?? -1, "prepared": prepared ?? -1])
        return ExportResult(url: url, bytes: bytes, clips: audio.count, sentences: sentences, prepared: prepared)
    }

    // MARK: - Import

    /// Unpack a package into the clip store and return the book for the page to add to the
    /// library. Runs off the main thread. Refuses (with a plain message) anything it can't use.
    static func importPackage(at url: URL, store: ClipStore, progress: (Int, Int) -> Void) throws -> Imported {
        let reader: StoredZipReader
        do {
            reader = try StoredZipReader(url: url)
        } catch let f as Failure {
            throw f
        } catch {
            throw Failure("This file couldn't be opened as a Narrate book. It may be damaged or still downloading; send it again.")
        }
        defer { reader.close() }

        guard let manifestEntry = reader.entry("manifest.json"),
            let manifestData = try? reader.read(manifestEntry),
            let manifest = (try? JSONSerialization.jsonObject(with: manifestData)) as? [String: Any],
            manifest["format"] as? String == format
        else { throw Failure("This file isn't a Narrate book.") }
        let version = (manifest["formatVersion"] as? NSNumber)?.intValue ?? 0
        guard version >= 1 else { throw Failure("This file isn't a Narrate book.") }
        guard version <= formatVersion else {
            throw Failure("This book was made by a newer version of Narrate. Update Narrate on this iPhone (run it from Xcode again), then import it.")
        }
        guard version >= oldestVersion else {
            throw Failure(
                "This book was prepared before Narrate's narration improved, and its audio can't be used any more. Open the book in Narrate on your Mac, prepare it again, then send it.")
        }
        guard let bookId = manifest["bookId"] as? String, isSafeId(bookId) else {
            throw Failure("This Narrate book is missing its details and can't be imported.")
        }
        guard let voice = manifest["voice"] as? String, VoiceModel.isKnown(voice) else {
            throw Failure("This book was prepared with a voice this version of Narrate doesn't have. Update Narrate on this iPhone, then import it.")
        }
        let title = manifest["title"] as? String ?? "Book"
        guard let bookEntry = reader.entry("book.json") else { throw Failure("This Narrate book has no text in it and can't be imported.") }
        let bookData = try reader.read(bookEntry)
        guard let book = (try? JSONSerialization.jsonObject(with: bookData)) as? [String: Any], book["id"] as? String == bookId,
            book["chapters"] is [Any], let bookJSON = String(data: bookData, encoding: .utf8)
        else { throw Failure("The text in this Narrate book is damaged. Send it again.") }
        var extrasJSON = ""
        if let e = reader.entry("extras.json"), let d = try? reader.read(e), (try? JSONSerialization.jsonObject(with: d)) is [String: Any] {
            extrasJSON = String(data: d, encoding: .utf8) ?? ""
        }

        // Room for the audio (with some to spare)?
        let clipEntries = reader.entries.filter { $0.name.hasPrefix("clips/") }
        let needed = clipEntries.reduce(Int64(0)) { $0 + Int64($1.size) } + 50_000_000
        if let free = freeSpace(at: store.root), free < needed {
            let mb = ByteCountFormatter.string(fromByteCount: needed, countStyle: .file)
            throw Failure("There isn't enough free space on this iPhone for this book (it needs about \(mb)). Free some space, then import it again.")
        }

        // The plan: how this voice speaks the book. Without it (or if it's damaged) the page works it out again.
        var planData: Data?
        if let e = reader.entry(ClipFiles.plan), let d = try? reader.read(e), BookPlan.decode(d) != nil { planData = d }

        // Clips go straight into the clip store, keyed exactly as on the Mac. Timings before audio.
        let dir = store.folder(book: bookId, voice: voice)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let ordered = clipEntries.sorted { a, b in
            let ja = a.name.hasSuffix(".json"), jb = b.name.hasSuffix(".json")
            return ja != jb ? ja : a.name < b.name
        }
        var clips = 0
        progress(0, ordered.count)
        for (k, entry) in ordered.enumerated() {
            let name = String(entry.name.dropFirst("clips/".count))
            guard isSafeClipName(name) else { continue }
            let data = try reader.read(entry)
            try data.write(to: dir.appendingPathComponent(name), options: .atomic)
            if name.hasSuffix(".m4a") || name.hasSuffix(".caf") { clips += 1 }
            if k % 50 == 0 || k == ordered.count - 1 { progress(k + 1, ordered.count) }
        }
        if let planData { store.writePlan(planData, book: bookId, voice: voice) }
        guard clips > 0 else { throw Failure("This Narrate book has no narration in it. Prepare it on the Mac first, then send it again.") }
        let bytes = (try? FileManager.default.attributesOfItem(atPath: url.path)[.size] as? NSNumber)?.int64Value ?? 0
        let manifestJSON = String(data: manifestData, encoding: .utf8) ?? "{}"
        NativeLog.shared.log("import", nil, ["clips": clips, "bytes": bytes, "voice": voice, "version": version])
        return Imported(
            bookId: bookId, title: title, voice: voice, clips: clips, bytes: bytes, manifestJSON: manifestJSON, bookJSON: bookJSON,
            extrasJSON: extrasJSON)
    }

    /// Book ids are UUIDs (letters, digits, hyphens): the page's routes only take those.
    static func isSafeId(_ s: String) -> Bool {
        guard !s.isEmpty, s.count <= 80 else { return false }
        return s.unicodeScalars.allSatisfy { CharacterSet.alphanumerics.contains($0) || $0 == "-" } && s.allSatisfy { $0.isASCII }
    }

    /// Clip files are named `<passage>.<n>.<ext>`; anything else in the package is ignored
    /// (never written outside the book's clip folder).
    static func isSafeClipName(_ name: String) -> Bool {
        let (base, ext) = ClipFiles.split(name)
        return ["m4a", "caf", "json"].contains(ext) && ClipFiles.isKey(base)
    }

    static func freeSpace(at url: URL) -> Int64? {
        let values = try? url.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])
        return values?.volumeAvailableCapacityForImportantUsage
    }
}

// MARK: - Pending imports

/// Books unpacked natively but not yet added to the page's library (the page may be asleep,
/// or not loaded yet after AirDrop launched the app). Kept as files until the page confirms.
enum PendingImports {
    static var folder: URL {
        let base =
            FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        return base.appendingPathComponent("Narrate/Imports", isDirectory: true)
    }

    static func save(_ i: BookPackage.Imported) throws {
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let d: [String: Any] = [
            "bookId": i.bookId, "title": i.title, "voice": i.voice, "clips": i.clips, "bytes": i.bytes,
            "manifest": i.manifestJSON, "book": i.bookJSON, "extras": i.extrasJSON,
        ]
        let data = try JSONSerialization.data(withJSONObject: d)
        try data.write(to: folder.appendingPathComponent(i.bookId + ".json"), options: .atomic)
    }

    static func all() -> [[String: Any]] {
        let names = (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []
        return names.filter { $0.hasSuffix(".json") }.sorted().compactMap { name in
            guard let data = try? Data(contentsOf: folder.appendingPathComponent(name)) else { return nil }
            return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        }
    }

    static func remove(_ bookId: String) {
        guard BookPackage.isSafeId(bookId) else { return }
        try? FileManager.default.removeItem(at: folder.appendingPathComponent(bookId + ".json"))
    }
}

// MARK: - ZIP (stored entries only)

/// CRC-32 (IEEE, as ZIP uses), table-driven.
enum CRC32 {
    private static let table: [UInt32] = (0..<256).map { i -> UInt32 in
        var c = UInt32(i)
        for _ in 0..<8 { c = (c & 1) != 0 ? (0xEDB8_8320 ^ (c >> 1)) : (c >> 1) }
        return c
    }

    static func checksum(_ data: Data) -> UInt32 {
        var crc: UInt32 = 0xFFFF_FFFF
        table.withUnsafeBufferPointer { t in
            data.withUnsafeBytes { (raw: UnsafeRawBufferPointer) in
                for byte in raw {
                    crc = t[Int((crc ^ UInt32(byte)) & 0xFF)] ^ (crc >> 8)
                }
            }
        }
        return crc ^ 0xFFFF_FFFF
    }
}

private extension Data {
    mutating func le16(_ v: UInt16) {
        append(UInt8(v & 0xFF))
        append(UInt8(v >> 8))
    }

    mutating func le32(_ v: UInt32) {
        le16(UInt16(v & 0xFFFF))
        le16(UInt16(v >> 16))
    }
}

/// Writes a ZIP archive entry by entry to disk (stored, UTF-8 names, no ZIP64).
final class StoredZipWriter {
    private struct Entry {
        let name: Data
        let crc: UInt32
        let size: UInt32
        let offset: UInt32
    }

    private let handle: FileHandle
    private var entries: [Entry] = []
    private var offset: UInt64 = 0
    private let dosTime: UInt16
    private let dosDate: UInt16
    private var closed = false

    init(url: URL) throws {
        guard FileManager.default.createFile(atPath: url.path, contents: nil) else {
            throw BookPackage.Failure("Couldn't create the book file.")
        }
        handle = try FileHandle(forWritingTo: url)
        let c = Calendar(identifier: .gregorian).dateComponents([.year, .month, .day, .hour, .minute, .second], from: Date())
        dosTime = UInt16(((c.hour ?? 0) << 11) | ((c.minute ?? 0) << 5) | ((c.second ?? 0) / 2))
        dosDate = UInt16((max(0, (c.year ?? 1980) - 1980) << 9) | ((c.month ?? 1) << 5) | (c.day ?? 1))
    }

    func add(name: String, data: Data) throws {
        let nameData = Data(name.utf8)
        guard entries.count < Int(UInt16.max) - 1 else { throw BookPackage.Failure("Too many files for one book file.") }
        guard offset + UInt64(30 + nameData.count + data.count) < UInt64(UInt32.max) else {
            throw BookPackage.Failure("This book is too large to send as one file (over 4 GB).")
        }
        let crc = CRC32.checksum(data)
        var header = Data()
        header.le32(0x0403_4B50)  // local file header
        header.le16(20)  // version needed
        header.le16(0x0800)  // flags: UTF-8 name
        header.le16(0)  // stored
        header.le16(dosTime)
        header.le16(dosDate)
        header.le32(crc)
        header.le32(UInt32(data.count))
        header.le32(UInt32(data.count))
        header.le16(UInt16(nameData.count))
        header.le16(0)  // extra
        header.append(nameData)
        try handle.write(contentsOf: header)
        try handle.write(contentsOf: data)
        entries.append(Entry(name: nameData, crc: crc, size: UInt32(data.count), offset: UInt32(offset)))
        offset += UInt64(header.count + data.count)
    }

    func finish() throws {
        var dir = Data()
        for e in entries {
            dir.le32(0x0201_4B50)  // central directory header
            dir.le16(0x031E)  // made by: Unix, 3.0
            dir.le16(20)
            dir.le16(0x0800)
            dir.le16(0)
            dir.le16(dosTime)
            dir.le16(dosDate)
            dir.le32(e.crc)
            dir.le32(e.size)
            dir.le32(e.size)
            dir.le16(UInt16(e.name.count))
            dir.le16(0)  // extra
            dir.le16(0)  // comment
            dir.le16(0)  // disk
            dir.le16(0)  // internal attributes
            dir.le32(0o100644 << 16)  // external attributes: regular file, rw-r--r--
            dir.le32(e.offset)
            dir.append(e.name)
        }
        guard offset + UInt64(dir.count) < UInt64(UInt32.max) else {
            throw BookPackage.Failure("This book is too large to send as one file (over 4 GB).")
        }
        var end = Data()
        end.le32(0x0605_4B50)  // end of central directory
        end.le16(0)
        end.le16(0)
        end.le16(UInt16(entries.count))
        end.le16(UInt16(entries.count))
        end.le32(UInt32(dir.count))
        end.le32(UInt32(offset))
        end.le16(0)
        try handle.write(contentsOf: dir)
        try handle.write(contentsOf: end)
        try handle.synchronize()
        try handle.close()
        closed = true
    }

    func abandon() {
        if !closed { try? handle.close() }
        closed = true
    }
}

/// Reads entries of a ZIP archive written by `StoredZipWriter` (stored entries; others are refused).
final class StoredZipReader {
    struct Entry {
        let name: String
        let size: Int
        let crc: UInt32
        let headerOffset: UInt64
    }

    private let handle: FileHandle
    private(set) var entries: [Entry] = []
    private var byName: [String: Int] = [:]

    init(url: URL) throws {
        handle = try FileHandle(forReadingFrom: url)
        do {
            try readDirectory()
        } catch {
            try? handle.close()
            throw error
        }
    }

    func close() {
        try? handle.close()
    }

    func entry(_ name: String) -> Entry? {
        byName[name].map { entries[$0] }
    }

    private static func u16(_ b: [UInt8], _ i: Int) -> Int { Int(b[i]) | Int(b[i + 1]) << 8 }
    private static func u32(_ b: [UInt8], _ i: Int) -> UInt32 {
        UInt32(b[i]) | UInt32(b[i + 1]) << 8 | UInt32(b[i + 2]) << 16 | UInt32(b[i + 3]) << 24
    }

    private func bytes(at offset: UInt64, count: Int) throws -> [UInt8] {
        try handle.seek(toOffset: offset)
        let data = try handle.read(upToCount: count) ?? Data()
        guard data.count == count else { throw BookPackage.Failure("This file is incomplete. Send it again.") }
        return [UInt8](data)
    }

    private func readDirectory() throws {
        let size = try handle.seekToEnd()
        guard size >= 22 else { throw BookPackage.Failure("This file isn't a Narrate book.") }
        // The end record is in the last 22 bytes (plus a comment of up to 64 KB).
        let tailLength = Int(min(size, 22 + 65_535))
        let tail = try bytes(at: size - UInt64(tailLength), count: tailLength)
        var e = -1
        var i = tail.count - 22
        while i >= 0 {
            if tail[i] == 0x50 && tail[i + 1] == 0x4B && tail[i + 2] == 0x05 && tail[i + 3] == 0x06 {
                e = i
                break
            }
            i -= 1
        }
        guard e >= 0 else { throw BookPackage.Failure("This file isn't a Narrate book, or it is incomplete. Send it again.") }
        let count = Self.u16(tail, e + 10)
        let dirSize = Int(Self.u32(tail, e + 12))
        let dirOffset = UInt64(Self.u32(tail, e + 16))
        guard dirOffset + UInt64(dirSize) <= size else { throw BookPackage.Failure("This file is incomplete. Send it again.") }
        let dir = try bytes(at: dirOffset, count: dirSize)
        var p = 0
        for _ in 0..<count {
            guard p + 46 <= dir.count, Self.u32(dir, p) == 0x0201_4B50 else { throw BookPackage.Failure("This file is damaged. Send it again.") }
            let flags = Self.u16(dir, p + 8)
            let method = Self.u16(dir, p + 10)
            let crc = Self.u32(dir, p + 16)
            let packed = Int(Self.u32(dir, p + 20))
            let plain = Int(Self.u32(dir, p + 24))
            let nameLength = Self.u16(dir, p + 28)
            let extraLength = Self.u16(dir, p + 30)
            let commentLength = Self.u16(dir, p + 32)
            let local = UInt64(Self.u32(dir, p + 42))
            guard p + 46 + nameLength <= dir.count else { throw BookPackage.Failure("This file is damaged. Send it again.") }
            let name = String(decoding: dir[(p + 46)..<(p + 46 + nameLength)], as: UTF8.self)
            p += 46 + nameLength + extraLength + commentLength
            if name.hasSuffix("/") { continue }  // a folder
            guard method == 0, flags & 1 == 0, packed == plain else {
                throw BookPackage.Failure("This file was changed after Narrate made it (it was re-compressed). Send the original file again.")
            }
            byName[name] = entries.count
            entries.append(Entry(name: name, size: plain, crc: crc, headerOffset: local))
        }
    }

    /// One entry's contents, checked against its CRC.
    func read(_ entry: Entry) throws -> Data {
        let header = try bytes(at: entry.headerOffset, count: 30)
        guard Self.u32(header, 0) == 0x0403_4B50 else { throw BookPackage.Failure("This file is damaged. Send it again.") }
        let start = entry.headerOffset + 30 + UInt64(Self.u16(header, 26)) + UInt64(Self.u16(header, 28))
        try handle.seek(toOffset: start)
        let data = try handle.read(upToCount: entry.size) ?? Data()
        guard data.count == entry.size, CRC32.checksum(data) == entry.crc else {
            throw BookPackage.Failure("This file is damaged or incomplete. Send it again.")
        }
        return data
    }
}
