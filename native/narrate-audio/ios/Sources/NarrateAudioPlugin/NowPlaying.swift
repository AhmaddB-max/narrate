import Foundation
import MediaPlayer
import UIKit

/// Lock screen, Control Center, headphones and car controls: the book and chapter
/// being heard, the time within the chapter, and play / pause / previous and next
/// paragraph. Use from the main thread only.
final class NowPlaying {
    struct Handlers {
        let play: () -> Void
        let pause: () -> Void
        let toggle: () -> Void
        let nextParagraph: () -> Void
        let previousParagraph: () -> Void
    }

    private var installed = false
    private var targets: [(MPRemoteCommand, Any)] = []

    func install(_ h: Handlers) {
        guard !installed else { return }
        installed = true
        let c = MPRemoteCommandCenter.shared()
        add(c.playCommand) { h.play() }
        add(c.pauseCommand) { h.pause() }
        add(c.togglePlayPauseCommand) { h.toggle() }
        add(c.nextTrackCommand) { h.nextParagraph() }
        add(c.previousTrackCommand) { h.previousParagraph() }
        // Only the buttons above; no scrubbing or 15-second skips.
        c.skipForwardCommand.isEnabled = false
        c.skipBackwardCommand.isEnabled = false
        c.seekForwardCommand.isEnabled = false
        c.seekBackwardCommand.isEnabled = false
        c.changePlaybackPositionCommand.isEnabled = false
        c.changePlaybackRateCommand.isEnabled = false
    }

    private func add(_ command: MPRemoteCommand, _ action: @escaping () -> Void) {
        command.isEnabled = true
        let token = command.addTarget { _ in
            // Remote commands arrive on the main thread.
            action()
            return .success
        }
        targets.append((command, token))
    }

    /// - Parameters:
    ///   - elapsed: seconds into the chapter (estimated), at 1×.
    ///   - duration: estimated chapter length at 1×.
    func update(bookTitle: String, chapterTitle: String?, author: String?, elapsed: Double, duration: Double, rate: Float, playing: Bool) {
        var info: [String: Any] = [:]
        info[MPMediaItemPropertyTitle] = chapterTitle?.isEmpty == false ? chapterTitle! : bookTitle
        info[MPMediaItemPropertyAlbumTitle] = bookTitle
        info[MPMediaItemPropertyArtist] = author?.isEmpty == false ? author! : "Narrate"
        info[MPMediaItemPropertyPlaybackDuration] = max(duration, elapsed + 1)
        info[MPNowPlayingInfoPropertyElapsedPlaybackTime] = max(0, elapsed)
        info[MPNowPlayingInfoPropertyPlaybackRate] = playing ? Double(rate) : 0.0
        info[MPNowPlayingInfoPropertyDefaultPlaybackRate] = 1.0
        info[MPNowPlayingInfoPropertyMediaType] = MPNowPlayingInfoMediaType.audio.rawValue
        if let artwork = Self.artwork { info[MPMediaItemPropertyArtwork] = artwork }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
    }

    func clear() {
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
    }

    /// The app's book mark on its blue square, drawn once.
    private static let artwork: MPMediaItemArtwork? = {
        let size = CGSize(width: 512, height: 512)
        let image = UIGraphicsImageRenderer(size: size).image { ctx in
            let g = ctx.cgContext
            UIColor(red: 0x24 / 255.0, green: 0x47 / 255.0, blue: 0x7a / 255.0, alpha: 1).setFill()
            g.fill(CGRect(origin: .zero, size: size))
            let s = size.width / 28
            let left = UIBezierPath()
            left.move(to: CGPoint(x: 5 * s, y: 9 * s))
            left.addCurve(to: CGPoint(x: 13.3 * s, y: 9.7 * s), controlPoint1: CGPoint(x: 8 * s, y: 7.9 * s), controlPoint2: CGPoint(x: 10.8 * s, y: 8 * s))
            left.addLine(to: CGPoint(x: 13.3 * s, y: 21.3 * s))
            left.addCurve(to: CGPoint(x: 5 * s, y: 20.6 * s), controlPoint1: CGPoint(x: 10.8 * s, y: 19.6 * s), controlPoint2: CGPoint(x: 8 * s, y: 19.5 * s))
            left.close()
            UIColor(red: 0xfa / 255.0, green: 0xfa / 255.0, blue: 0xf8 / 255.0, alpha: 1).setFill()
            left.fill()
            let right = UIBezierPath()
            right.move(to: CGPoint(x: 23 * s, y: 9 * s))
            right.addCurve(to: CGPoint(x: 14.7 * s, y: 9.7 * s), controlPoint1: CGPoint(x: 20 * s, y: 7.9 * s), controlPoint2: CGPoint(x: 17.2 * s, y: 8 * s))
            right.addLine(to: CGPoint(x: 14.7 * s, y: 21.3 * s))
            right.addCurve(to: CGPoint(x: 23 * s, y: 20.6 * s), controlPoint1: CGPoint(x: 17.2 * s, y: 19.6 * s), controlPoint2: CGPoint(x: 20 * s, y: 19.5 * s))
            right.close()
            UIColor(red: 0xfa / 255.0, green: 0xfa / 255.0, blue: 0xf8 / 255.0, alpha: 0.7).setFill()
            right.fill()
            let mark = UIBezierPath(roundedRect: CGRect(x: 13.4 * s, y: 4.5 * s, width: 1.2 * s, height: 3 * s), cornerRadius: 0.6 * s)
            UIColor(red: 0xf2 / 255.0, green: 0xc9 / 255.0, blue: 0x4c / 255.0, alpha: 1).setFill()
            mark.fill()
        }
        return MPMediaItemArtwork(boundsSize: size) { _ in image }
    }()
}
