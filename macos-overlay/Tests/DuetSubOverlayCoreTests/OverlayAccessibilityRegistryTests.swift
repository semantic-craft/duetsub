import Foundation
import XCTest
@testable import DuetSubOverlayCore

final class OverlayAccessibilityRegistryTests: XCTestCase {
    func testAllIDsAreUniqueAndMatchNamespacePattern() throws {
        let cases = OverlayAccessibilityID.allCases
        XCTAssertEqual(cases.count, 23)
        XCTAssertEqual(String(describing: OverlayAccessibilityID.statusItem), "statusItem")

        let rawValues = cases.map(\.rawValue)
        XCTAssertEqual(Set(rawValues).count, rawValues.count, "Duplicate OverlayAccessibilityID raw values detected")

        let regex = try NSRegularExpression(pattern: #"^duetsub\.[a-z0-9.-]+$"#)
        for id in cases {
            let value = id.rawValue
            let range = NSRange(value.startIndex..<value.endIndex, in: value)
            XCTAssertNotNil(
                regex.firstMatch(in: value, range: range),
                "ID \(id) rawValue '\(value)' does not match ^duetsub\\.[a-z0-9.-]+$"
            )
            XCTAssertFalse(value.contains(".."), "ID \(id) rawValue '\(value)' contains consecutive dots")
            XCTAssertFalse(value.hasSuffix("."), "ID \(id) rawValue '\(value)' ends with dot")
            XCTAssertFalse(value.hasSuffix("-"), "ID \(id) rawValue '\(value)' ends with hyphen")
        }
    }

    func testAppSourcesReferenceEveryAccessibilityIDAndAvoidRawLiterals() throws {
        let appSourcesDir = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .appendingPathComponent("Sources")
            .appendingPathComponent("DuetSubOverlay")

        let fileURLs = try FileManager.default.contentsOfDirectory(
            at: appSourcesDir,
            includingPropertiesForKeys: nil
        )
            .filter { $0.pathExtension == "swift" }
            .sorted { $0.lastPathComponent < $1.lastPathComponent }

        XCTAssertFalse(fileURLs.isEmpty, "Expected Swift source files in \(appSourcesDir.path)")

        let rawLiteralRegex = try NSRegularExpression(pattern: #"setAccessibilityIdentifier\s*\(\s*"duetsub\."#)
        let anyStringLiteralRegex = try NSRegularExpression(pattern: #"setAccessibilityIdentifier\s*\(\s*""#)

        var combinedCode = ""
        for fileURL in fileURLs {
            let source = try String(contentsOf: fileURL, encoding: .utf8)
            let stripped = Self.stripCommentsPreservingStrings(source)
            let range = NSRange(stripped.startIndex..<stripped.endIndex, in: stripped)

            XCTAssertNil(
                rawLiteralRegex.firstMatch(in: stripped, range: range),
                "Raw \"duetsub.\" literal passed to setAccessibilityIdentifier in \(fileURL.lastPathComponent)"
            )
            XCTAssertNil(
                anyStringLiteralRegex.firstMatch(in: stripped, range: range),
                "Raw string literal passed to setAccessibilityIdentifier in \(fileURL.lastPathComponent)"
            )
            combinedCode.append("\n")
            combinedCode.append(stripped)
        }

        for id in OverlayAccessibilityID.allCases {
            let caseName = String(describing: id)
            let pattern = #"\."# + NSRegularExpression.escapedPattern(for: caseName) + #"\b"#
            let regex = try NSRegularExpression(pattern: pattern)
            let range = NSRange(combinedCode.startIndex..<combinedCode.endIndex, in: combinedCode)
            XCTAssertNotNil(
                regex.firstMatch(in: combinedCode, range: range),
                "OverlayAccessibilityID.\(caseName) is not referenced in Sources/DuetSubOverlay/*.swift"
            )
        }
    }

    func testAccessibilityValueFormattersAreDeterministic() {
        XCTAssertEqual(OverlayAccessibilityValue.playPause(isPaused: true), "paused")
        XCTAssertEqual(OverlayAccessibilityValue.playPause(isPaused: false), "playing")

        XCTAssertEqual(OverlayAccessibilityValue.displayMode(.bilingual), "bilingual")
        XCTAssertEqual(OverlayAccessibilityValue.displayMode(.originalOnly), "top-only")
        XCTAssertEqual(OverlayAccessibilityValue.displayMode(.translationOnly), "bottom-only")

        XCTAssertEqual(
            OverlayAccessibilityValue.pipDockToggle(dockEnabled: true, dockStatus: .docked),
            "enabled=true,status=docked"
        )
        XCTAssertEqual(
            OverlayAccessibilityValue.pipDockToggle(dockEnabled: false, dockStatus: .disabled),
            "enabled=false,status=disabled"
        )
        XCTAssertEqual(
            OverlayAccessibilityValue.pipDockToggle(dockEnabled: true, dockStatus: .waitingForPip),
            "enabled=true,status=waiting-for-pip"
        )
        XCTAssertEqual(
            OverlayAccessibilityValue.pipDockToggle(dockEnabled: true, dockStatus: .undocked),
            "enabled=true,status=undocked"
        )

        XCTAssertEqual(OverlayAccessibilityValue.desktopLockToggle(locked: true), "locked")
        XCTAssertEqual(OverlayAccessibilityValue.desktopLockToggle(locked: false), "unlocked")

        XCTAssertEqual(
            OverlayAccessibilityValue.panelSummary(
                kind: .desktop,
                visible: true,
                displayMode: .bilingual,
                locked: false,
                dockStatus: .waitingForPip
            ),
            "kind=desktop,visible=true,displayMode=bilingual,locked=false,dockStatus=waiting-for-pip"
        )
        XCTAssertEqual(
            OverlayAccessibilityValue.panelSummary(
                kind: .pipCaption,
                visible: true,
                displayMode: .originalOnly,
                locked: false,
                dockStatus: .docked
            ),
            "kind=pip-caption,visible=true,displayMode=top-only,locked=false,dockStatus=docked"
        )
        XCTAssertEqual(
            OverlayAccessibilityValue.panelSummary(
                kind: .pipControl,
                visible: false,
                displayMode: .translationOnly,
                locked: true,
                dockStatus: .suspended
            ),
            "kind=pip-control,visible=false,displayMode=bottom-only,locked=true,dockStatus=suspended"
        )

        XCTAssertEqual(
            OverlayAccessibilityValue.tally(siteLabel: "YouTube", isPlaying: true),
            "site=YouTube,playback=playing"
        )
        XCTAssertEqual(
            OverlayAccessibilityValue.tally(siteLabel: "Netflix", isPlaying: false),
            "site=Netflix,playback=paused"
        )
        XCTAssertEqual(
            OverlayAccessibilityValue.tally(siteLabel: nil, isPlaying: false),
            "site=idle,playback=paused"
        )
        XCTAssertEqual(
            OverlayAccessibilityValue.tally(siteLabel: "   ", isPlaying: true),
            "site=idle,playback=playing"
        )

        XCTAssertEqual(
            OverlayAccessibilityValue.statusItemSummary(
                state: .active,
                visible: true,
                displayMode: .originalOnly,
                locked: true,
                dockStatus: .docked
            ),
            "state=active,visible=true,displayMode=top-only,locked=true,dockStatus=docked"
        )
    }

    private static func stripCommentsPreservingStrings(_ source: String) -> String {
        let chars = Array(source)
        var out: [Character] = []
        out.reserveCapacity(chars.count)
        var i = 0
        var inString = false
        while i < chars.count {
            let c = chars[i]
            if inString {
                out.append(c)
                if c == "\\" && i + 1 < chars.count {
                    i += 1
                    out.append(chars[i])
                } else if c == "\"" {
                    inString = false
                }
                i += 1
                continue
            }
            if c == "\"" {
                inString = true
                out.append(c)
                i += 1
            } else if c == "/" && i + 1 < chars.count && chars[i + 1] == "/" {
                i += 2
                while i < chars.count && chars[i] != "\n" { i += 1 }
            } else if c == "/" && i + 1 < chars.count && chars[i + 1] == "*" {
                i += 2
                var depth = 1
                while i + 1 < chars.count && depth > 0 {
                    if chars[i] == "/" && chars[i + 1] == "*" {
                        depth += 1
                        i += 2
                    } else if chars[i] == "*" && chars[i + 1] == "/" {
                        depth -= 1
                        i += 2
                    } else {
                        i += 1
                    }
                }
            } else {
                out.append(c)
                i += 1
            }
        }
        return String(out)
    }
}
