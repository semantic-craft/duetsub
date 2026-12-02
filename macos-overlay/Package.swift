// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "DuetSubOverlay",
    platforms: [.macOS(.v13)],
    products: [
        .library(name: "DuetSubOverlayCore", targets: ["DuetSubOverlayCore"]),
        .executable(name: "DuetSubOverlay", targets: ["DuetSubOverlay"])
    ],
    targets: [
        .target(name: "DuetSubOverlayCore"),
        .executableTarget(name: "DuetSubOverlay", dependencies: ["DuetSubOverlayCore"]),
        .testTarget(name: "DuetSubOverlayCoreTests", dependencies: ["DuetSubOverlayCore"])
    ]
)
