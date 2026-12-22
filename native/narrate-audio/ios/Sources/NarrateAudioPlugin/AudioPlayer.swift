import AVFoundation
import Foundation

/// Gapless sentence-by-sentence playback with AVAudioEngine:
///   player node → time-pitch (speed with the pitch kept) → main mixer → output.
/// Every sentence is one buffer (speech followed by its pause as real silence),
/// scheduled back to back, so playback carries on by itself with the screen
/// locked. The position (which sentence, how far into it) comes from the player
/// node's own clock. Use from the main thread only.
final class AudioPlayer {
    struct Item {
        let index: Int
        /// Where this buffer starts on the player's timeline (frames since the last reset).
        let start: AVAudioFramePosition
        /// Frames of speech (the rest of the buffer is the pause).
        let speechFrames: AVAudioFramePosition
        let totalFrames: AVAudioFramePosition
        /// Frames of the sentence skipped at the start (resuming mid-sentence).
        let offset: AVAudioFramePosition
    }

    let format: AVAudioFormat
    private var engine = AVAudioEngine()
    private var player = AVAudioPlayerNode()
    private var pitch = AVAudioUnitTimePitch()
    /// Separate voice for one-off texts (voice samples, explanations read aloud).
    private var asidePlayer = AVAudioPlayerNode()
    private var asidePitch = AVAudioUnitTimePitch()

    private(set) var items: [Item] = []
    private var scheduledEnd: AVAudioFramePosition = 0
    /// Bumped on every reset, so completions from buffers that were cleared are ignored.
    private var epoch = 0
    private var asideEpoch = 0
    private var rate: Float = 1
    private var volume: Float = 1
    /// Last known position, kept while paused (the node's clock stops then).
    private var lastPosition: (index: Int, frames: AVAudioFramePosition)?

    /// A sentence finished playing (its pause included).
    var onItemFinished: ((Int) -> Void)?
    /// The engine stopped on its own (route or format change); the owner should reschedule.
    var onEngineReset: ((String) -> Void)?

    private var configObserver: NSObjectProtocol?

    init(format: AVAudioFormat) {
        self.format = format
        build()
    }

    private func build() {
        engine.attach(player)
        engine.attach(pitch)
        engine.attach(asidePlayer)
        engine.attach(asidePitch)
        engine.connect(player, to: pitch, format: format)
        engine.connect(pitch, to: engine.mainMixerNode, format: format)
        engine.connect(asidePlayer, to: asidePitch, format: format)
        engine.connect(asidePitch, to: engine.mainMixerNode, format: format)
        pitch.rate = rate
        asidePitch.rate = rate
        player.volume = volume
        asidePlayer.volume = volume
        engine.prepare()
        if let o = configObserver { NotificationCenter.default.removeObserver(o) }
        configObserver = NotificationCenter.default.addObserver(
            forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main
        ) { [weak self] _ in
            self?.handleConfigurationChange()
        }
    }

    /// Throw the whole graph away and make a new one (after "media services were reset").
    func rebuild() {
        epoch += 1
        asideEpoch += 1
        engine.stop()
        engine = AVAudioEngine()
        player = AVAudioPlayerNode()
        pitch = AVAudioUnitTimePitch()
        asidePlayer = AVAudioPlayerNode()
        asidePitch = AVAudioUnitTimePitch()
        items.removeAll()
        scheduledEnd = 0
        build()
    }

    private func handleConfigurationChange() {
        // The engine has stopped and dropped its schedule. The owner restarts from the
        // current sentence.
        epoch += 1
        items.removeAll()
        scheduledEnd = 0
        onEngineReset?("configuration change")
    }

    func startEngine() throws {
        if !engine.isRunning {
            engine.prepare()
            try engine.start()
        }
    }

    var isEngineRunning: Bool { engine.isRunning }
    var isPlaying: Bool { player.isPlaying }

    func setRate(_ r: Float) {
        rate = min(32, max(1.0 / 32, r))
        pitch.rate = rate
        asidePitch.rate = rate
    }

    func setVolume(_ v: Float) {
        volume = min(1, max(0, v))
        player.volume = volume
        asidePlayer.volume = volume
    }

    // MARK: Book playback

    /// Clear everything scheduled and rewind the clock.
    func reset() {
        epoch += 1
        player.stop()
        items.removeAll()
        scheduledEnd = 0
        lastPosition = nil
    }

    /// Queue one sentence after the ones already queued. `samples` is the speech;
    /// `pauseFrames` of silence follow it. `offset` skips the start (mid-sentence resume).
    func schedule(index: Int, samples: [Float], pauseFrames: Int, offset: Int = 0, store: ClipStore) throws {
        let skip = min(max(0, offset), samples.count)
        let speech = skip > 0 ? Array(samples[skip...]) : samples
        let buffer = try store.makeBuffer(speech, extraSilenceFrames: max(pauseFrames, speech.isEmpty ? 2400 : 0))
        let total = AVAudioFramePosition(buffer.frameLength)
        let item = Item(
            index: index, start: scheduledEnd, speechFrames: AVAudioFramePosition(speech.count), totalFrames: total,
            offset: AVAudioFramePosition(skip))
        items.append(item)
        scheduledEnd += total
        let myEpoch = epoch
        player.scheduleBuffer(buffer, at: nil, options: [], completionCallbackType: .dataPlayedBack) { [weak self] _ in
            DispatchQueue.main.async {
                guard let self, self.epoch == myEpoch else { return }
                self.items.removeAll { $0.index == index && $0.start == item.start }
                self.onItemFinished?(index)
            }
        }
    }

    func play() {
        player.play()
    }

    func pause() {
        if let p = position() { lastPosition = (p.index, p.frames) }
        player.pause()
    }

    /// Which sentence is being heard and how many frames into it (counted from the
    /// sentence's real start, so a mid-sentence resume reports the true place).
    func position() -> (index: Int, frames: AVAudioFramePosition, speechFrames: AVAudioFramePosition)? {
        guard player.isPlaying, let nodeTime = player.lastRenderTime, nodeTime.isSampleTimeValid,
            let playerTime = player.playerTime(forNodeTime: nodeTime)
        else {
            if let last = lastPosition, let item = items.first(where: { $0.index == last.index }) {
                return (last.index, last.frames, item.speechFrames + item.offset)
            }
            return nil
        }
        let t = playerTime.sampleTime
        for item in items where t < item.start + item.totalFrames {
            let into = max(0, t - item.start)
            return (item.index, min(into, item.speechFrames) + item.offset, item.speechFrames + item.offset)
        }
        if let last = items.last {
            return (last.index, last.speechFrames + last.offset, last.speechFrames + last.offset)
        }
        return nil
    }

    /// Seconds of audio queued but not yet heard (at 1×).
    func secondsQueuedAhead() -> Double {
        var frames: AVAudioFramePosition = scheduledEnd
        if player.isPlaying, let nodeTime = player.lastRenderTime, nodeTime.isSampleTimeValid,
            let playerTime = player.playerTime(forNodeTime: nodeTime)
        {
            frames -= playerTime.sampleTime
        } else if let first = items.first {
            frames -= first.start
        }
        return max(0, Double(frames) / format.sampleRate)
    }

    var lastScheduledIndex: Int? { items.last?.index }

    // MARK: One-off texts

    /// Clear the way for a new text.
    func beginAside() {
        asideEpoch += 1
        asidePlayer.stop()
    }

    /// Add a piece of it after the ones before; `whenHeard` is called once this piece has been played.
    func addAside(samples: [Float], pauseFrames: Int, store: ClipStore, whenHeard: (() -> Void)? = nil) throws {
        let myEpoch = asideEpoch
        let buffer = try store.makeBuffer(samples, extraSilenceFrames: pauseFrames)
        asidePlayer.scheduleBuffer(buffer, at: nil, options: [], completionCallbackType: .dataPlayedBack) { [weak self] _ in
            DispatchQueue.main.async {
                guard let self, self.asideEpoch == myEpoch else { return }
                whenHeard?()
            }
        }
        if !asidePlayer.isPlaying { asidePlayer.play() }
    }

    func stopAside() {
        asideEpoch += 1
        asidePlayer.stop()
    }
}
