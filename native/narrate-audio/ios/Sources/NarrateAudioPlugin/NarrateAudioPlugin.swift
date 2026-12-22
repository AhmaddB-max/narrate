import Capacitor
import Foundation
import UIKit
import UniformTypeIdentifiers

/// The bridge between the Narrate web page and the native narrator
/// (lib/tts/native/bridge.ts is the other side). Calls arrive on Capacitor's
/// bridge queue and are handed to the engine on the main thread.
///
/// Events: "state", "progress", "model", "offline", "needSections" (part of the book's plan is
/// missing), "improved" (old audio was cleared out) (see NarrationEngine); "export",
/// "import", "imported", "importFailed" (a .narratebook being written or read, see BookPackage).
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
        CAPPluginMethod(name: "setPlan", returnType: CAPPluginReturnPromise),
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
        CAPPluginMethod(name: "sendSections", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "wordTimings", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setPowerPolicy", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "platformInfo", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "prepareBook", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stopPreparing", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "exportBook", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "shareExport", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "importBook", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "takeImportedBooks", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "finishImport", returnType: CAPPluginReturnPromise),
    ]

    /// Kept alive while the system's document picker / save panel is showing.
    private var pickerDelegate: PickerDelegate?
    private var importing = false
    private var openURLObserver: NSObjectProtocol?

    private var engine: NarrationEngine { NarrationEngine.shared }

    override public func load() {
        // A .narratebook opened from AirDrop, Files or "Open in Narrate". Capacitor's scene
        // proxy posts this (on a cold start, once the web view has appeared). Registered now,
        // not later on the main queue, so the first one isn't missed.
        openURLObserver = NotificationCenter.default.addObserver(forName: .capacitorOpenURL, object: nil, queue: .main) { [weak self] n in
            guard let info = n.object as? [String: Any], let url = info["url"] as? URL else { return }
            self?.openedFile(url)
        }
        DispatchQueue.main.async { [weak self] in
            // In case the file arrived before this plugin was listening (it's deleted once imported).
            if let url = SceneDelegateProxy.shared.lastURL ?? ApplicationDelegateProxy.shared.lastURL {
                self?.openedFile(url)
            }
        }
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

    /// How the book will be spoken: `plan` of loadBook and setPlan.
    private static func plan(_ o: JSObject?) -> NarrationEngine.PlanRequest? {
        guard let o, let key = o["key"] as? String, let voice = o["voice"] as? String, let pace = o["pace"] as? JSObject,
            let fixed = number(pace["fixed"]), let perToken = number(pace["perToken"]), let first = number(pace["first"])
        else { return nil }
        return NarrationEngine.PlanRequest(
            key: key, voice: voice, sectionStarts: numbers(o["sectionStarts"] as? JSArray),
            pace: SpeechPace(fixed: fixed, perToken: perToken, first: first),
            sections: (o["sections"] as? JSArray ?? []).compactMap { $0 as? String })
    }

    private static func flags(_ values: JSArray?) -> [Bool] {
        numbers(values).map { $0 != 0 }
    }

    @objc func loadBook(_ call: CAPPluginCall) {
        guard let bookId = call.getString("bookId"), let texts = call.getArray("texts", String.self), !texts.isEmpty,
            let plan = Self.plan(call.getObject("plan"))
        else {
            call.reject("loadBook needs bookId, texts and plan")
            return
        }
        let request = NarrationEngine.LoadRequest(
            bookId: bookId,
            texts: texts,
            ends: Self.flags(call.getArray("blockEnds")),
            headings: Self.flags(call.getArray("headings")),
            chapters: Self.numbers(call.getArray("chapters")),
            chapterTitles: call.getArray("chapterTitles", String.self) ?? [],
            title: call.getString("title") ?? "Narrate",
            author: call.getString("author"),
            startIndex: Int(Self.number(call.getValue("startIndex")) ?? 0),
            startUpdatedAt: Self.number(call.getValue("startUpdatedAt")) ?? 0,
            rate: Float(Self.number(call.getValue("rate")) ?? 1),
            volume: Float(Self.number(call.getValue("volume")) ?? 1),
            plan: plan
        )
        onMain(call) { self.engine.load(request) }
    }

    /// Another voice, or other pronunciations, for the open book. Answers like loadBook.
    @objc func setPlan(_ call: CAPPluginCall) {
        guard let bookId = call.getString("bookId"), let plan = Self.plan(call.getObject("plan")) else {
            call.reject("setPlan needs bookId and plan")
            return
        }
        onMain(call) {
            if self.engine.book?.id == bookId { self.engine.setPlan(plan) }
            return self.engine.planReply()
        }
    }

    /// More of the open book's plan. Answers with the sections still missing.
    @objc func sendSections(_ call: CAPPluginCall) {
        guard let bookId = call.getString("bookId"), let key = call.getString("planKey"), let sections = call.getArray("sections", String.self) else {
            call.reject("sendSections needs bookId, planKey and sections")
            return
        }
        onMain(call) { self.engine.receive(bookId: bookId, planKey: key, sections: sections) }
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
        // One section of phonemes (JSON), like a book's; none: there is nothing to say.
        guard let json = call.getString("section"), !json.isEmpty else {
            call.resolve(["completed": true])
            return
        }
        guard let section = SpeechSection.decode(json) else {
            call.reject("speak needs a section")
            return
        }
        let voice = call.getString("voice") ?? VoiceModel.defaultVoice
        let rate = Self.number(call.getValue("rate")).map { Float($0) }
        let volume = Self.number(call.getValue("volume")).map { Float($0) }
        DispatchQueue.main.async {
            if let rate { self.engine.setRate(rate) }
            if let volume { self.engine.setVolume(volume) }
            self.engine.speak(section, voice: voice) { done, error in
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
    // MARK: Mac: prepare a whole book, send it to the iPhone

    /// Where this copy of the app runs, so the page can offer the Mac-only actions.
    @objc func platformInfo(_ call: CAPPluginCall) {
        call.resolve([
            "onMac": ProcessInfo.processInfo.isiOSAppOnMac,
            "appVersion": BookPackage.appVersion,
            "packageFormat": BookPackage.formatVersion,
        ])
    }

    @objc func prepareBook(_ call: CAPPluginCall) {
        guard let id = call.getString("bookId") else {
            call.reject("prepareBook needs bookId")
            return
        }
        onMain(call) {
            self.engine.prepareBook(id)
            return self.engine.offlineInfo(id)
        }
    }

    @objc func stopPreparing(_ call: CAPPluginCall) {
        guard let id = call.getString("bookId") else {
            call.reject("stopPreparing needs bookId")
            return
        }
        onMain(call) {
            self.engine.stopPreparing(id)
            return self.engine.offlineInfo(id)
        }
    }

    /// Write `<Title>.narratebook` (book text from the page + every stored clip). Resolves with
    /// its path and size; "export" events report progress.
    @objc func exportBook(_ call: CAPPluginCall) {
        guard let id = call.getString("bookId"), BookPackage.isSafeId(id), let bookJSON = call.getString("book"), !bookJSON.isEmpty else {
            call.reject("exportBook needs bookId and book")
            return
        }
        let title = call.getString("title") ?? "Book"
        let author = call.getString("author")
        let extras = call.getString("extras") ?? ""
        let requestedVoice = call.getString("voice")
        DispatchQueue.main.async {
            let engine = self.engine
            let voice = requestedVoice.flatMap { VoiceModel.isKnown($0) ? $0 : nil } ?? engine.currentVoice
            let request = BookPackage.ExportRequest(
                bookId: id, voice: voice, title: title, author: author, bookJSON: bookJSON, extrasJSON: extras)
            let store = engine.store
            // Once the open book's plan is on disk.
            engine.finishWriting {
                Task.detached(priority: .userInitiated) {
                    do {
                        let result = try BookPackage.export(request, store: store) { done, total in
                            DispatchQueue.main.async { self.notifyListeners("export", data: ["bookId": id, "done": done, "total": total]) }
                        }
                        var d: [String: Any] = [
                            "path": result.url.path, "name": result.url.lastPathComponent, "bytes": result.bytes, "clips": result.clips,
                            "voice": voice,
                        ]
                        if let s = result.sentences { d["sentences"] = s }
                        if let p = result.prepared { d["prepared"] = p }
                        call.resolve(d)
                    } catch {
                        NativeLog.shared.log("error", "Export failed: \(error.localizedDescription)")
                        call.reject(error.localizedDescription)
                    }
                }
            }
        }
    }

    /// Show the share sheet (AirDrop, Save to Files…) or, with mode "save", the save panel,
    /// for a package made by `exportBook`.
    @objc func shareExport(_ call: CAPPluginCall) {
        guard let path = call.getString("path") else {
            call.reject("shareExport needs path")
            return
        }
        let url = URL(fileURLWithPath: path)
        // Only packages this app just wrote.
        guard url.standardizedFileURL.path.hasPrefix(BookPackage.exportFolder.standardizedFileURL.path),
            FileManager.default.fileExists(atPath: url.path)
        else {
            call.reject("That book file is gone. Make it again.")
            return
        }
        let mode = call.getString("mode") ?? "share"
        let anchor = call.getObject("anchor")
        DispatchQueue.main.async { [weak self] in
            guard let self, let host = self.bridge?.viewController else {
                call.reject("Narrate can't show the share sheet right now.")
                return
            }
            if mode == "save" {
                let picker = UIDocumentPickerViewController(forExporting: [url], asCopy: true)
                let delegate = PickerDelegate { [weak self] urls in
                    self?.pickerDelegate = nil
                    call.resolve(["completed": !urls.isEmpty, "activity": "save"])
                }
                self.pickerDelegate = delegate
                picker.delegate = delegate
                host.present(picker, animated: true)
                return
            }
            let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
            sheet.completionWithItemsHandler = { activity, completed, _, error in
                if let error { NativeLog.shared.log("error", "Share: \(error.localizedDescription)") }
                var d: [String: Any] = ["completed": completed]
                if let activity { d["activity"] = activity.rawValue }
                call.resolve(d)
            }
            // On the Mac (and iPad) the sheet is a popover: point it at the button that was pressed.
            if let pop = sheet.popoverPresentationController {
                let view: UIView = self.bridge?.webView ?? host.view
                pop.sourceView = view
                if let a = anchor, let x = Self.number(a["x"]), let y = Self.number(a["y"]), let w = Self.number(a["width"]),
                    let h = Self.number(a["height"])
                {
                    let top = (self.bridge?.webView?.scrollView.adjustedContentInset.top) ?? 0
                    pop.sourceRect = CGRect(x: x, y: y + top, width: max(1, w), height: max(1, h))
                } else {
                    pop.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1)
                    pop.permittedArrowDirections = []
                }
            }
            host.present(sheet, animated: true)
        }
    }

    /// "Import book": pick a .narratebook with the system's file picker and unpack it.
    /// Resolves with the book's summary (the page then calls takeImportedBooks) or `cancelled`.
    @objc func importBook(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let self, let host = self.bridge?.viewController else {
                call.reject("Narrate can't show the file picker right now.")
                return
            }
            let type = UTType(filenameExtension: BookPackage.fileExtension) ?? .data
            let picker = UIDocumentPickerViewController(forOpeningContentTypes: [type], asCopy: true)
            picker.allowsMultipleSelection = false
            let delegate = PickerDelegate { [weak self] urls in
                guard let self else { return }
                self.pickerDelegate = nil
                guard let url = urls.first else {
                    call.resolve(["cancelled": true])
                    return
                }
                self.runImport(url) { result in
                    switch result {
                    case .success(let summary): call.resolve(summary)
                    case .failure(let error): call.reject(error.localizedDescription)
                    }
                }
            }
            self.pickerDelegate = delegate
            picker.delegate = delegate
            host.present(picker, animated: true)
        }
    }

    /// Books unpacked natively that the page hasn't added to its library yet.
    @objc func takeImportedBooks(_ call: CAPPluginCall) {
        DispatchQueue.global(qos: .userInitiated).async {
            call.resolve(["books": PendingImports.all()])
        }
    }

    /// The page has the book in its library: forget the pending copy.
    @objc func finishImport(_ call: CAPPluginCall) {
        guard let id = call.getString("bookId") else {
            call.reject("finishImport needs bookId")
            return
        }
        PendingImports.remove(id)
        call.resolve()
    }

    private func openedFile(_ url: URL) {
        guard url.isFileURL, url.pathExtension.lowercased() == BookPackage.fileExtension,
            FileManager.default.fileExists(atPath: url.path)
        else { return }
        runImport(url) { _ in }
    }

    /// Unpack a package off the main thread. The book waits in PendingImports until the page
    /// has added it (an "imported" event says so, kept until the page listens).
    private func runImport(_ url: URL, completion: @escaping (Result<[String: Any], Error>) -> Void) {
        guard !importing else {
            completion(.failure(BookPackage.Failure("Another book is being imported. Try again when it's done.")))
            return
        }
        importing = true
        let store = engine.store
        let name = url.lastPathComponent
        notifyListeners("import", data: ["name": name, "done": 0, "total": 0])
        Task.detached(priority: .userInitiated) { [weak self] in
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            let result: Result<[String: Any], Error>
            do {
                let imported = try BookPackage.importPackage(at: url, store: store) { done, total in
                    DispatchQueue.main.async { [weak self] in self?.notifyListeners("import", data: ["name": name, "done": done, "total": total]) }
                }
                try PendingImports.save(imported)
                result = .success([
                    "bookId": imported.bookId, "title": imported.title, "voice": imported.voice, "clips": imported.clips,
                    "bytes": imported.bytes,
                ])
                DispatchQueue.main.async { NarrationEngine.shared.clipsImported(bookId: imported.bookId, voice: imported.voice) }
            } catch {
                NativeLog.shared.log("error", "Import failed: \(error.localizedDescription)", ["file": name])
                result = .failure(error)
            }
            // The copy iOS made for us (Inbox, picker copy) isn't needed any more.
            if NarrateAudioPlugin.isOwnCopy(url) { try? FileManager.default.removeItem(at: url) }
            DispatchQueue.main.async {
                guard let self else { return }
                self.importing = false
                switch result {
                case .success(let summary): self.notifyListeners("imported", data: summary, retainUntilConsumed: true)
                case .failure(let error):
                    self.notifyListeners("importFailed", data: ["name": name, "message": error.localizedDescription], retainUntilConsumed: true)
                }
                completion(result)
            }
        }
    }

    /// A file inside this app's own container (a copy made for us), not the person's original.
    private static func isOwnCopy(_ url: URL) -> Bool {
        let home = URL(fileURLWithPath: NSHomeDirectory()).standardizedFileURL.resolvingSymlinksInPath().path
        let path = url.standardizedFileURL.resolvingSymlinksInPath().path
        return path.hasPrefix(home + "/")
    }
}

/// Forwards the document picker's answer (picked URLs, or none when cancelled) once.
private final class PickerDelegate: NSObject, UIDocumentPickerDelegate {
    private var done: (([URL]) -> Void)?

    init(_ done: @escaping ([URL]) -> Void) {
        self.done = done
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        finish(urls)
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        finish([])
    }

    private func finish(_ urls: [URL]) {
        let d = done
        done = nil
        d?(urls)
    }
}
