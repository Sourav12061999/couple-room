// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "RoomCore",
    platforms: [.macOS(.v14), .iOS(.v17)],
    products: [.library(name: "RoomCore", targets: ["RoomCore"])],
    targets: [
        .target(name: "RoomCore", path: "Core"),
        .testTarget(name: "RoomCoreTests", dependencies: ["RoomCore"], path: "Tests"),
        .target(name: "CoupleRoom", path: "Sources/Media",
                exclude: ["RoomMedia.swift", "RoomMediaViews.swift", "RoomPeer.swift", "RoomVisualCapture.swift"],
                sources: ["RoomScreenShare.swift"]),
        .testTarget(name: "RoomMediaTests", dependencies: ["CoupleRoom"], path: "MediaTests")
    ]
)
