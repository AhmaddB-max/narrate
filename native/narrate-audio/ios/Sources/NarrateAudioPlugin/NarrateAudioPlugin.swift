import Capacitor
import Foundation

/// The bridge between the Narrate web page and the native narrator
/// (lib/tts/native/bridge.ts is the other side). Calls arrive on Capacitor's
/// bridge queue and are handed to the engine on the main thread.
///
/// Events: "state", "progress", "model", "offline" (see NarrationEngine).
@objc(NarrateAudioPlugin)
public class NarrateAudioPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "NarrateAudioPlugin"
    public let jsName = "NarrateAudio"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "loadBook", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "unloadBook", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "play", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pause", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "seek", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setRate", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setVolume", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setVoice", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setRouting", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "prepareModel", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "modelStatus", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "saveBookOffline", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stopSaving", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "offlineProgress", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "deleteBook", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "speak", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stopSpeaking", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "getState", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "diagnostics", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setLexicon", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "wordTimings", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setPowerPolicy", returnType: CAPPluginReturnPromise),
    ]

    private var engine: NarrationEngine { NarrationEngine.shared }

    override public func load() {
        DispatchQueue.main.async { [weak self] in
            let engine = NarrationEngine.shared
            engine.emit = { [weak self] name, data in
                self?.notifyListeners(name, data: data)
            }
            engine.start()
        }
    }

    // MARK: Helpers

    private static func number(_ value: JSValue?) -> Double? {
        if let n = value as? NSNumber { return n.doubleValue }
        if let d = value as? Double { return d }
        if let i = value as? Int { return Double(i) }
        if let s = value as? String { return Double(s) }
        return nil
    }

    private static func numbers(_ values: JSArray?) -> [Int] {
        (values ?? []).map { Int((number($0) ?? 0).rounded()) }
    }

    private func onMain(_ call: CAPPluginCall, _ work: @escaping () -> [String: Any]?) {
        DispatchQueue.main.async {
            if let result = work() { call.resolve(result) } else { call.resolve() }
        }
    }

    // MARK: Book

    @objc func loadBook(_ call: CAPPluginCall) {
        guard let bookId = call.getString("bookId"), let texts = call.getArray("texts", String.self) else {
            call.reject("loadBook needs bookId and texts")
            return
        }
        let request = NarrationEngine.LoadRequest(
            bookId: bookId,
            texts: texts,
            cacheKeys: call.getArray("cacheKeys", String.self) ?? [],
            pauses: Self.numbers(call.getArray("pausesMs")),
            chapters: Self.numbers(call.getArray("chapters")),
            chapterTitles: call.getArray("chapterTitles", String.self) ?? [],
            title: call.getString("title") ?? "Narrate",
            author: call.getString("author"),
            startIndex: Int(Self.number(call.getValue("startIndex")) ?? 0),
            startUpdatedAt: Self.number(call.getValue("startUpdatedAt")) ?? 0,
            voice: call.getString("voice") ?? VoiceModel.defaultVoice,
            rate: Float(Self.number(call.getValue("rate")) ?? 1),
            volume: Float(Self.number(call.getValue("volume")) ?? 1)
        )
        onMain(call) { self.engine.load(request) }
    }

    @objc func unloadBook(_ call: CAPPluginCall) {
        onMain(call) {
            self.engine.unload()
            return nil
        }
    }

    // MARK: Transport

    @objc func play(_ call: CAPPluginCall) {
        let index = Self.number(call.getValue("index")).map { Int($0) }
        onMain(call) {
            self.engine.play(at: index)
            return self.engine.snapshot()
        }
    }

    @objc func pause(_ call: CAPPluginCall) {
        onMain(call) {
            self.engine.pause()
            return self.engine.snapshot()
        }
    }

    @objc func seek(_ call: CAPPluginCall) {
        guard let index = Self.number(call.getValue("index")) else {
            call.reject("seek needs index")
            return
        }
        let play = call.getBool("play")
        onMain(call) {
            self.engine.seek(to: Int(index), play: play)
            return self.engine.snapshot()
        }
    }

    @objc func setRate(_ call: CAPPluginCall) {
        let rate = Float(Self.number(call.getValue("rate")) ?? 1)
        onMain(call) {
            self.engine.setRate(rate)
            return nil
        }
    }

    @objc func setVolume(_ call: CAPPluginCall) {
        let volume = Float(Self.number(call.getValue("volume")) ?? 1)
        onMain(call) {
            self.engine.setVolume(volume)
            return nil
        }
    }

    @objc func setVoice(_ call: CAPPluginCall) {
        let voice = call.getString("voice") ?? VoiceModel.defaultVoice
        onMain(call) {
            self.engine.setVoice(voice)
            return nil
        }
    }

    @objc func setRouting(_ call: CAPPluginCall) {
        let mode: VoiceModel.Routing = call.getString("mode") == "cpu" ? .processor : .automatic
        onMain(call) {
            self.engine.setRouting(mode)
            return nil
        }
    }

    // MARK: Model

    @objc func prepareModel(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            self.engine.prepareModel()
            Task {
                let info = await self.engine.modelSnapshot()
                call.resolve(info)
            }
        }
    }

    @objc func modelStatus(_ call: CAPPluginCall) {
        Task {
            let info = await self.engine.modelSnapshot()
            call.resolve(info)
        }
    }

    // MARK: Offline

    @objc func saveBookOffline(_ call: CAPPluginCall) {
        guard let id = call.getString("bookId") else {
            call.reject("saveBookOffline needs bookId")
            return
        }
        let force = call.getBool("force") ?? false
        onMain(call) {
            self.engine.saveOffline(id, force: force)
            return self.engine.offlineInfo(id)
        }
    }

    @objc func stopSaving(_ call: CAPPluginCall) {
        guard let id = call.getString("bookId") else {
            call.reject("stopSaving needs bookId")
            return
        }
        onMain(call) {
            self.engine.stopSaving(id)
            return self.engine.offlineInfo(id)
        }
    }

    @objc func offlineProgress(_ call: CAPPluginCall) {
        guard let id = call.getString("bookId") else {
            call.reject("offlineProgress needs bookId")
            return
        }
        onMain(call) { self.engine.offlineInfo(id) }
    }

    @objc func deleteBook(_ call: CAPPluginCall) {
        guard let id = call.getString("bookId") else {
            call.reject("deleteBook needs bookId")
            return
        }
        onMain(call) {
            self.engine.deleteBook(id)
            return nil
        }
    }

    // MARK: One-off texts

    @objc func speak(_ call: CAPPluginCall) {
        guard let text = call.getString("text"), !text.isEmpty else {
            call.resolve(["completed": true])
            return
        }
        let voice = call.getString("voice") ?? VoiceModel.defaultVoice
        let rate = Self.number(call.getValue("rate")).map { Float($0) }
        let volume = Self.number(call.getValue("volume")).map { Float($0) }
        DispatchQueue.main.async {
            if let rate { self.engine.setRate(rate) }
            if let volume { self.engine.setVolume(volume) }
            self.engine.speak(text: text, voice: voice) { done, error in
                if let error {
                    call.reject(error)
                } else {
                    call.resolve(["completed": done])
                }
            }
        }
    }

    @objc func stopSpeaking(_ call: CAPPluginCall) {
        onMain(call) {
            self.engine.stopSpeaking()
            return nil
        }
    }

    // MARK: State and diagnostics

    @objc func getState(_ call: CAPPluginCall) {
        onMain(call) { self.engine.snapshot() }
    }

    @objc func diagnostics(_ call: CAPPluginCall) {
        onMain(call) {
            ["text": NativeLog.shared.report(context: self.engine.diagnosticsContext())]
        }
    }

    // MARK: Pronunciation and word timing

    /// Narrate's pronunciation dictionary: word (or reading token) → Misaki phonemes.
    @objc func setLexicon(_ call: CAPPluginCall) {
        var entries: [String: String] = [:]
        for (word, value) in call.getObject("entries") ?? [:] {
            if let ipa = value as? String, !word.isEmpty, !ipa.isEmpty { entries[word] = ipa }
        }
        DispatchQueue.main.async {
            let model = NarrationEngine.shared.model
            Task {
                await model.setLexicon(entries)
                call.resolve()
            }
        }
    }

    // MARK: Energy

    /// Settings → Voice → "Save the whole book in the background": "charging" | "always" | "never".
    @objc func setPowerPolicy(_ call: CAPPluginCall) {
        let mode = call.getString("backgroundSave") ?? "charging"
        onMain(call) {
            self.engine.setBackgroundSave(mode)
            return nil
        }
    }

    @objc func wordTimings(_ call: CAPPluginCall) {
        let bookId = call.getString("bookId") ?? ""
        let index = Int(Self.number(call.getValue("index")) ?? -1)
        onMain(call) { self.engine.wordTimings(bookId: bookId, index: index) }
    }
}
