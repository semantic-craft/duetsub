import Foundation
import XCTest
@testable import DuetSubOverlayCore

final class DockingAccessTests: XCTestCase {
    func testScopedPairsAndExistingGrants() {
        var allowed: Set<String> = ["com.google.Chrome", "com.openai.codex"]
        let access = DockingAccess { ids, prompt in
            XCTAssertFalse(prompt)
            return Set(ids).isSubset(of: allowed)
        }
        XCTAssertTrue(access.allowed(for: nil))
        XCTAssertTrue(access.allowed(for: .codex))
        XCTAssertFalse(access.allowed(for: .antigravity))
        allowed.insert("com.google.antigravity")
        XCTAssertTrue(access.allowed(for: .antigravity))
        allowed.remove("com.google.Chrome")
        XCTAssertFalse(access.allowed(for: .codex))
        XCTAssertFalse(access.allowed(for: .antigravity))
    }

    func testPromptOnlyOnExplicitForegroundAttemptAndNeverReplay() {
        var requests = [[String]]()
        var granted = false
        var access = DockingAccess { ids, prompt in
            if prompt { requests.append(ids) }
            return granted || prompt
        }
        XCTAssertFalse(access.capture(for: .codex, foreground: "com.google.antigravity"))
        XCTAssertTrue(requests.isEmpty)
        for _ in 0..<3 {
            XCTAssertFalse(access.capture(for: .codex, foreground: "com.openai.codex"))
        }
        XCTAssertEqual(requests, [["com.google.Chrome", "com.openai.codex"]])
        granted = true
        XCTAssertTrue(access.capture(for: .codex, foreground: "com.openai.codex"))
        XCTAssertTrue(access.capture(for: .antigravity, foreground: "com.google.antigravity"))
        XCTAssertEqual(requests.count, 1)
        granted = false
        XCTAssertFalse(access.capture(for: .antigravity, foreground: "com.google.antigravity"))
        XCTAssertEqual(requests.last, ["com.google.Chrome", "com.google.antigravity"])
    }

    func testRuntimeDlsymResolutionAndFallback() {
        XCTAssertEqual(DockingAccess.promptOptionKey, "AXTrustedCheckOptionPrompt")
        XCTAssertEqual(
            DockingAccess.targetBundleIdentifierOptionKey,
            "AXTrustedCheckOptionTargetBundleIdentifier"
        )
        XCTAssertEqual(DockingAccess.targetAllApplicationsValue, "*")
        XCTAssertEqual(
            DockingAccess.resolveCFStringSymbol(
                "kNonExistentDuetSubSymbolForUnitTest",
                fallback: "FallbackKey"
            ),
            "FallbackKey"
        )
    }

    func testOSVersionBoundariesAndSettingsDeepLinks() {
        let macOS264 = OperatingSystemVersion(majorVersion: 26, minorVersion: 4, patchVersion: 0)
        let macOS270 = OperatingSystemVersion(majorVersion: 27, minorVersion: 0, patchVersion: 0)
        let macOS272 = OperatingSystemVersion(majorVersion: 27, minorVersion: 2, patchVersion: 9)
        let macOS273 = OperatingSystemVersion(majorVersion: 27, minorVersion: 3, patchVersion: 0)
        let macOS2731 = OperatingSystemVersion(majorVersion: 27, minorVersion: 3, patchVersion: 1)
        let macOS280 = OperatingSystemVersion(majorVersion: 28, minorVersion: 0, patchVersion: 0)

        XCTAssertFalse(DockingAccess.isMacOS273OrLater(macOS264))
        XCTAssertFalse(DockingAccess.isMacOS273OrLater(macOS270))
        XCTAssertFalse(DockingAccess.isMacOS273OrLater(macOS272))
        XCTAssertTrue(DockingAccess.isMacOS273OrLater(macOS273))
        XCTAssertTrue(DockingAccess.isMacOS273OrLater(macOS2731))
        XCTAssertTrue(DockingAccess.isMacOS273OrLater(macOS280))

        let parsed2642 = DockingAccess.currentOSVersion(environment: ["MACOS_PERM_OS_VERSION": "26.4.2"])
        XCTAssertEqual(DockingAccess.formatOSVersion(parsed2642), "26.4.2")
        XCTAssertEqual(
            DockingAccess.primarySettingsURL.absoluteString,
            "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_Accessibility"
        )
        XCTAssertEqual(
            DockingAccess.fallbackSettingsURL.absoluteString,
            "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
        )
    }

    func testBuildCheckOptionsAcrossMacOS26And273() {
        let targets = ["com.google.Chrome", "com.google.antigravity"]
        let macOS26 = OperatingSystemVersion(majorVersion: 26, minorVersion: 5, patchVersion: 0)
        let macOS272 = OperatingSystemVersion(majorVersion: 27, minorVersion: 2, patchVersion: 0)
        let macOS273 = OperatingSystemVersion(majorVersion: 27, minorVersion: 3, patchVersion: 0)
        let macOS2731 = OperatingSystemVersion(majorVersion: 27, minorVersion: 3, patchVersion: 1)

        let opts26 = DockingAccess.buildCheckOptions(targets: targets, prompt: false, osVersion: macOS26)
        XCTAssertEqual(opts26.count, 1)
        XCTAssertEqual(opts26["AXTrustedCheckOptionPrompt"] as? Bool, false)
        XCTAssertNil(opts26["AXTrustedCheckOptionTargetBundleIdentifier"])

        let opts272 = DockingAccess.buildCheckOptions(targets: targets, prompt: true, osVersion: macOS272)
        XCTAssertEqual(opts272.count, 1)
        XCTAssertEqual(opts272["AXTrustedCheckOptionPrompt"] as? Bool, true)
        XCTAssertNil(opts272["AXTrustedCheckOptionTargetBundleIdentifier"])

        let opts273 = DockingAccess.buildCheckOptions(targets: targets, prompt: false, osVersion: macOS273)
        XCTAssertEqual(opts273.count, 2)
        XCTAssertEqual(opts273["AXTrustedCheckOptionPrompt"] as? Bool, false)
        XCTAssertEqual(
            opts273["AXTrustedCheckOptionTargetBundleIdentifier"] as? [String],
            ["com.google.Chrome", "com.google.antigravity"]
        )

        let opts2731Prompt = DockingAccess.buildCheckOptions(
            targets: ["com.google.Chrome", "com.openai.codex"],
            prompt: true,
            osVersion: macOS2731
        )
        XCTAssertEqual(opts2731Prompt.count, 2)
        XCTAssertEqual(opts2731Prompt["AXTrustedCheckOptionPrompt"] as? Bool, true)
        XCTAssertEqual(
            opts2731Prompt["AXTrustedCheckOptionTargetBundleIdentifier"] as? [String],
            ["com.google.Chrome", "com.openai.codex"]
        )

        let allApps273 = DockingAccess.buildAllApplicationsCheckOptions(prompt: false, osVersion: macOS273)
        XCTAssertEqual(allApps273["AXTrustedCheckOptionPrompt"] as? Bool, false)
        XCTAssertEqual(allApps273["AXTrustedCheckOptionTargetBundleIdentifier"] as? String, "*")
    }

    func testPreferredTargetsFiltersInstalledHostsWithFallback() {
        XCTAssertEqual(
            DockingAccess.preferredTargets(installedHostBundleIDs: ["com.google.antigravity"]),
            ["com.google.Chrome", "com.google.antigravity"]
        )
        XCTAssertEqual(
            DockingAccess.preferredTargets(installedHostBundleIDs: ["com.openai.codex"]),
            ["com.google.Chrome", "com.openai.codex"]
        )
        XCTAssertEqual(
            DockingAccess.preferredTargets(installedHostBundleIDs: []),
            ["com.google.Chrome", "com.google.antigravity", "com.openai.codex"]
        )
    }

    func testMacOSPermProbeArgumentParsing() throws {
        XCTAssertEqual(
            MacOSPermProbeRequest.parse(arguments: ["--session-file", "/var/tmp/s.json"]),
            .success(nil)
        )
        XCTAssertEqual(
            MacOSPermProbeRequest.parse(arguments: [
                "-psn_0_12345",
                "--macos-perm-probe",
                "~/Library/Caches/probe.json",
                "--prompt",
                "--service",
                "ax-target",
                "--target-bundle",
                "com.google.Chrome",
                "--target-bundle",
                "com.google.antigravity",
                "--target-bundle",
                "com.google.Chrome"
            ]),
            .success(
                MacOSPermProbeRequest(
                    outputPath: "~/Library/Caches/probe.json",
                    prompt: true,
                    service: "ax-target",
                    targetBundles: ["com.google.Chrome", "com.google.antigravity"]
                )
            )
        )
        XCTAssertEqual(
            MacOSPermProbeRequest.parse(arguments: ["--macos-perm-probe"]),
            .failure(.missingOutputPath)
        )
        XCTAssertEqual(
            MacOSPermProbeRequest.parse(arguments: ["--macos-perm-probe", "--prompt"]),
            .failure(.missingOutputPath)
        )
        XCTAssertEqual(
            MacOSPermProbeRequest.parse(arguments: ["--macos-perm-probe", "out.json", "--unknown"]),
            .failure(.unexpectedArgument("--unknown"))
        )
    }

    func testProbeEvaluationAndAtomicJSONGeneration() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }

        let probeFile = dir.appendingPathComponent("nested/probe.json")
        let macOS2731 = OperatingSystemVersion(majorVersion: 27, minorVersion: 3, patchVersion: 1)

        var promptedTargets: [[String]] = []
        let grantedTargets: Set<String> = ["com.google.Chrome", "com.google.antigravity"]

        let envGrantedAntigravity = MacOSPermProbeSystemEnvironment(
            osVersion: macOS2731,
            processTrusted: { true },
            checkAllApps: { _ in false },
            checkTargets: { ids, prompt in
                if prompt { promptedTargets.append(ids) }
                return Set(ids).isSubset(of: grantedTargets)
            },
            postEventTrusted: { false },
            screenRecordingTrusted: { false },
            inputMonitoringTrusted: { false }
        )

        let request = MacOSPermProbeRequest(
            outputPath: probeFile.path,
            prompt: true
        )
        let payload = DockingAccess.evaluateProbe(
            request: request,
            bundleID: "com.duetsub.overlay",
            registrationTargets: ["com.google.Chrome", "com.google.antigravity"],
            environment: envGrantedAntigravity
        )
        XCTAssertEqual(promptedTargets, [["com.google.Chrome", "com.google.antigravity"]])
        XCTAssertEqual(payload.schema, "macos-perm-probe-v1")
        XCTAssertEqual(payload.bundle_id, "com.duetsub.overlay")
        XCTAssertEqual(payload.ax_state, "granted")
        XCTAssertTrue(payload.process_trusted)
        XCTAssertFalse(payload.all_apps_trusted)
        XCTAssertTrue(payload.target_trusted)
        XCTAssertEqual(payload.hosts, ["antigravity": true, "codex": false])
        XCTAssertFalse(payload.post_event_trusted)
        XCTAssertFalse(payload.screen_recording)
        XCTAssertFalse(payload.input_monitoring)
        XCTAssertEqual(payload.os_version, "27.3.1")

        try DockingAccess.writeProbeJSON(payload, to: probeFile.path)
        let rawData = try Data(contentsOf: probeFile)
        let decoded = try JSONDecoder().decode(MacOSPermProbePayload.self, from: rawData)
        XCTAssertEqual(decoded, payload)

        let rawJSON = try XCTUnwrap(JSONSerialization.jsonObject(with: rawData) as? [String: Any])
        XCTAssertEqual(rawJSON["schema"] as? String, "macos-perm-probe-v1")
        XCTAssertEqual(rawJSON["bundle_id"] as? String, "com.duetsub.overlay")
        XCTAssertEqual(rawJSON["ax_state"] as? String, "granted")
        XCTAssertEqual(rawJSON["process_trusted"] as? Bool, true)
        XCTAssertEqual(rawJSON["all_apps_trusted"] as? Bool, false)
        XCTAssertEqual(rawJSON["post_event_trusted"] as? Bool, false)
        XCTAssertEqual(rawJSON["screen_recording"] as? Bool, false)
        XCTAssertEqual(rawJSON["input_monitoring"] as? Bool, false)

        // When user allowed an unrelated app under Choose Apps, processTrusted is true but targetTrusted is false -> limited.
        let codexOnlyRequest = MacOSPermProbeRequest(
            outputPath: probeFile.path,
            prompt: false,
            service: "ax-target",
            targetBundles: ["com.google.Chrome", "com.openai.codex"]
        )
        let limitedPayload = DockingAccess.evaluateProbe(
            request: codexOnlyRequest,
            bundleID: "com.duetsub.overlay",
            environment: envGrantedAntigravity
        )
        XCTAssertEqual(limitedPayload.ax_state, "limited")
        XCTAssertFalse(limitedPayload.target_trusted)

        // When nothing is granted -> denied.
        let envDenied = MacOSPermProbeSystemEnvironment(
            osVersion: macOS2731,
            processTrusted: { false },
            checkAllApps: { _ in false },
            checkTargets: { _, _ in false },
            postEventTrusted: { false },
            screenRecordingTrusted: { false },
            inputMonitoringTrusted: { false }
        )
        let deniedPayload = DockingAccess.evaluateProbe(
            request: MacOSPermProbeRequest(outputPath: probeFile.path),
            bundleID: "com.duetsub.overlay",
            environment: envDenied
        )
        XCTAssertEqual(deniedPayload.ax_state, "denied")
        XCTAssertFalse(deniedPayload.target_trusted)

        // Explicit ax-all service evaluates 4-state including needs_restart.
        let envNeedsRestart = MacOSPermProbeSystemEnvironment(
            osVersion: macOS2731,
            processTrusted: { true },
            checkAllApps: { _ in true },
            checkTargets: { _, _ in true },
            postEventTrusted: { false },
            screenRecordingTrusted: { true },
            inputMonitoringTrusted: { true }
        )
        let needsRestartPayload = DockingAccess.evaluateProbe(
            request: MacOSPermProbeRequest(outputPath: probeFile.path, service: "ax-all"),
            bundleID: "com.duetsub.overlay",
            environment: envNeedsRestart
        )
        XCTAssertEqual(needsRestartPayload.ax_state, "needs_restart")
        XCTAssertTrue(needsRestartPayload.all_apps_trusted)
        XCTAssertTrue(needsRestartPayload.screen_recording)
        XCTAssertTrue(needsRestartPayload.input_monitoring)
    }

    func testCompiledCLIProbeWritesValidJSONAndRejectsMalformedArgs() throws {
        let productsDir = Bundle(for: Self.self).bundleURL.deletingLastPathComponent()
        let executableURL = productsDir.appendingPathComponent("DuetSubOverlay")
        XCTAssertTrue(
            FileManager.default.isExecutableFile(atPath: executableURL.path),
            "Expected built DuetSubOverlay binary at \(executableURL.path)"
        )

        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }

        let outFile = dir.appendingPathComponent("cli-probe.json")
        let okProcess = Process()
        okProcess.executableURL = executableURL
        okProcess.arguments = ["--macos-perm-probe", outFile.path]
        try okProcess.run()
        okProcess.waitUntilExit()
        XCTAssertEqual(okProcess.terminationStatus, 0)

        let data = try Data(contentsOf: outFile)
        let decoded = try JSONDecoder().decode(MacOSPermProbePayload.self, from: data)
        XCTAssertEqual(decoded.schema, "macos-perm-probe-v1")
        XCTAssertFalse(decoded.bundle_id.isEmpty)
        XCTAssertTrue(["granted", "needs_restart", "limited", "denied"].contains(decoded.ax_state))
        XCTAssertNotNil(decoded.hosts["antigravity"])
        XCTAssertNotNil(decoded.hosts["codex"])

        let badProcess = Process()
        badProcess.executableURL = executableURL
        badProcess.arguments = ["--macos-perm-probe"]
        badProcess.standardError = Pipe()
        try badProcess.run()
        badProcess.waitUntilExit()
        XCTAssertEqual(badProcess.terminationStatus, 2)
    }
}
