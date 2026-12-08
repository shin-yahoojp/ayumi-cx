// swift-tools-version:6.0
import PackageDescription

let package = Package(
    name: "Ayumi",
    platforms: [.iOS(.v15)],
    products: [
        .library(name: "Ayumi", targets: ["Ayumi"])
    ],
    targets: [
        .target(
            name: "Ayumi",
            path: ".",
            exclude: ["Tests", ".gitignore"],
            sources: ["Ayumi.swift"]
        ),
        .testTarget(
            name: "AyumiTests",
            dependencies: ["Ayumi"],
            path: "Tests/AyumiTests"
        ),
    ]
)
