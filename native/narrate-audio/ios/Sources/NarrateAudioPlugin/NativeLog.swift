import Foundation

/// The native half of Narrate's flight recorder: the last few hundred notable
/// events (model loading, stalls, interruptions, errors) and the timing of the
/// last generated passages. Kept in memory and in a small file, so it survives a
/// crash. Settings → Voice → "Copy diagnostics" includes it. Thread-safe.
final class NativeLog {
    static let shared = NativeLog()

    private struct Event: Codable {
        let t: Double
        let k: String
        let m: String?
        let d: [String: String]?
    }

    private struct Stored: Codable {
        var events: [Event]
        /// [epoch seconds, ms of work, ms of audio, sounds]
        var synth: [[Double]]
    }

    private let lock = NSLock()
    private var state = Stored(events: [], synth: [])
    private var dirty = false
    private var flushScheduled = false
    private let queue = DispatchQueue(label: "narrate.log", qos: .utility)
    private let fileURL: URL?
    private static let maxEvents = 300
    private static let maxSynth = 80
    private static let urgent: Set<String> = ["error", "crash-guard", "stall", "interruption", "engine-reset", "model-error"]

    private init() {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
        let dir = base?.appendingPathComponent("Narrate", isDirectory: true)
        if let dir {
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        }
        fileURL = dir?.appendingPathComponent("diagnostics.json")
        if let url = fileURL, let data = try? Data(contentsOf: url),
            let loaded = try? JSONDecoder().decode(Stored.self, from: data)
        {
            state = loaded
        }
    }

    /// Record one event. `data` values are turned into short strings.
    func log(_ kind: String, _ message: String? = nil, _ data: [String: Any] = [:]) {
        let d = data.isEmpty ? nil : data.mapValues { String(describing: $0).prefix(120).description }
        let ev = Event(t: Date().timeIntervalSince1970, k: kind, m: message.map { String($0.prefix(300)) }, d: d)
        lock.lock()
        state.events.append(ev)
        if state.events.count > Self.maxEvents { state.events.removeFirst(state.events.count - Self.maxEvents) }
        dirty = true
        lock.unlock()
        #if DEBUG
            print("[narrate] \(kind) \(message ?? "") \(data)")
        #endif
        scheduleFlush(urgent: Self.urgent.contains(kind))
    }

    /// Record how long one passage took to generate (`chars`: its sounds).
    func synth(ms: Double, audioMs: Double, chars: Int) {
        lock.lock()
        state.synth.append([Date().timeIntervalSince1970, ms.rounded(), audioMs.rounded(), Double(chars)])
        if state.synth.count > Self.maxSynth { state.synth.removeFirst(state.synth.count - Self.maxSynth) }
        dirty = true
        lock.unlock()
        scheduleFlush(urgent: false)
    }

    private func scheduleFlush(urgent: Bool) {
        lock.lock()
        let already = flushScheduled
        if !urgent { flushScheduled = true }
        lock.unlock()
        if urgent {
            queue.async { self.flush() }
        } else if !already {
            queue.asyncAfter(deadline: .now() + 3) { self.flush() }
        }
    }

    /// Write pending events to the file now.
    func flush() {
        lock.lock()
        flushScheduled = false
        guard dirty, let url = fileURL else {
            lock.unlock()
            return
        }
        dirty = false
        let snapshot = state
        lock.unlock()
        if let data = try? JSONEncoder().encode(snapshot) {
            try? data.write(to: url, options: .atomic)
        }
    }

    /// Plain-text report section for "Copy diagnostics".
    func report(context: [String: Any]) -> String {
        lock.lock()
        let snapshot = state
        lock.unlock()
        let fmt = ISO8601DateFormatter()
        var lines: [String] = []
        lines.append("Native app")
        let info = ProcessInfo.processInfo
        lines.append("  iOS \(info.operatingSystemVersionString), memory \(info.physicalMemory / 1_000_000_000) GB, thermal \(info.thermalState.rawValue), low power \(info.isLowPowerModeEnabled)")
        for key in context.keys.sorted() {
            lines.append("  \(key): \(context[key].map { String(describing: $0) } ?? "nil")")
        }
        if !snapshot.synth.isEmpty {
            let ms = snapshot.synth.map { $0[1] }.sorted()
            let speeds = snapshot.synth.map { $0[2] / max(1, $0[1]) }.sorted()
            lines.append(
                "  Generation (last \(snapshot.synth.count) passages): median \(Int(ms[ms.count / 2])) ms, slowest \(Int(ms.last ?? 0)) ms, median speed \(String(format: "%.1f", speeds[speeds.count / 2]))x real time"
            )
        }
        lines.append("")
        lines.append("Native events (last \(snapshot.events.count), oldest first)")
        for e in snapshot.events {
            let t = fmt.string(from: Date(timeIntervalSince1970: e.t))
            var line = "  \(t)  \(e.k)"
            if let m = e.m { line += "  \(m)" }
            if let d = e.d, !d.isEmpty {
                line += "  " + d.keys.sorted().map { "\($0)=\(d[$0] ?? "")" }.joined(separator: " ")
            }
            lines.append(line)
        }
        return lines.joined(separator: "\n")
    }
}
