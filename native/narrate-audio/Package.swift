// swift-tools-version: 5.9
import PackageDescription

// Narrate's native side for the iPhone app: the Kokoro voice (FluidAudio, Core ML on the
// Neural Engine), the playback queue, the per-sentence audio cache, lock-screen controls.
// Capacitor's `cap sync ios` links this package into ios/App/CapApp-SPM automatically.
let package = Package(
    name: "NarrateAudio",
    platforms: [.iOS(.v17)],
    products: [
        .library(
            name: "NarrateAudio",
            targets: ["NarrateAudioPlugin"])
    ],
    dependencies: [
        // Same version as @capacitor/ios in the app's package.json.
        .package(url: "https://github.com/ionic-team/capacitor-swift-pm.git", exact: "8.6.3"),
        // Kokoro-82M on the Neural Engine, and its model downloader (the page works out the pronunciation).
        .package(url: "https://github.com/FluidInference/FluidAudio.git", exact: "0.18.5")
    ],
    targets: [
        .target(
            name: "NarrateAudioPlugin",
            dependencies: [
                .product(name: "Capacitor", package: "capacitor-swift-pm"),
                .product(name: "Cordova", package: "capacitor-swift-pm"),
                .product(name: "FluidAudio", package: "FluidAudio")
            ],
            path: "ios/Sources/NarrateAudioPlugin")
    ]
)
