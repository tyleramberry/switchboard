// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "Switchboard",
    platforms: [.macOS(.v14)],
    products: [
        .executable(name: "Switchboard", targets: ["Switchboard"]),
    ],
    targets: [
        .target(
            name: "SwitchboardCore",
            path: "Sources/SwitchboardCore",
            swiftSettings: [.swiftLanguageMode(.v5)]
        ),
        .executableTarget(
            name: "Switchboard",
            dependencies: ["SwitchboardCore"],
            path: "Sources/Switchboard",
            resources: [.copy("Resources")],
            swiftSettings: [.swiftLanguageMode(.v5)]
        ),
        .testTarget(
            name: "SwitchboardCoreTests",
            dependencies: ["SwitchboardCore"],
            path: "Tests/SwitchboardCoreTests",
            swiftSettings: [.swiftLanguageMode(.v5)]
        ),
    ]
)
