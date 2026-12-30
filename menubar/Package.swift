// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "EckoMenu",
    platforms: [.macOS(.v14)],
    products: [
        .executable(name: "EckoDictation", targets: ["EckoDictation"]),
        .executable(name: "EckoMenu", targets: ["EckoMenu"]),
    ],
    targets: [
        .target(name: "EckoMenuCore"),
        .target(name: "DictationCore", dependencies: ["EckoMenuCore"]),
        .executableTarget(name: "EckoDictation", dependencies: ["DictationCore"]),
        .testTarget(name: "DictationTests", dependencies: ["DictationCore", "EckoDictation"]),
        .executableTarget(name: "EckoMenu", dependencies: ["EckoMenuCore"]),
        .testTarget(
            name: "EckoMenuCoreTests",
            dependencies: ["EckoMenuCore"],
            resources: [.copy("Fixtures")]
        ),
    ]
)
