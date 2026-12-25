import ApplicationServices
import CoreGraphics
import Darwin
import Foundation

extension DockMessage.Host: CaseIterable {
    public static var allCases: [DockMessage.Host] { [.antigravity, .codex] }

    public var bundleID: String {
        switch self {
        case .antigravity: return "com.google.antigravity"
        case .codex: return "com.openai.codex"
        }
    }
}

public enum MacOSPermProbeParseError: Error, Equatable, Sendable {
    case missingOutputPath
    case missingOptionValue(String)
    case unexpectedArgument(String)
}

public struct MacOSPermProbeRequest: Equatable, Sendable {
    public let outputPath: String
    public let prompt: Bool
    public let service: String
    public let targetBundles: [String]

    public init(
        outputPath: String,
        prompt: Bool = false,
        service: String = "ax-target",
        targetBundles: [String] = []
    ) {
        self.outputPath = outputPath
        self.prompt = prompt
        self.service = service
        self.targetBundles = targetBundles
    }

    public static func parse(arguments: [String]) -> Result<MacOSPermProbeRequest?, MacOSPermProbeParseError> {
        let filtered = arguments.filter { !$0.hasPrefix("-psn_") }
        guard filtered.contains("--macos-perm-probe") else {
            return .success(nil)
        }

        var outputPath: String?
        var prompt = false
        var service = "ax-target"
        var targetBundles: [String] = []
        var iterator = filtered.makeIterator()

        while let arg = iterator.next() {
            switch arg {
            case "--macos-perm-probe":
                guard let value = iterator.next(), !value.isEmpty, !value.hasPrefix("--") else {
                    return .failure(.missingOutputPath)
                }
                outputPath = value
            case "--prompt":
                prompt = true
            case "--service":
                guard let value = iterator.next(), !value.isEmpty, !value.hasPrefix("--") else {
                    return .failure(.missingOptionValue("--service"))
                }
                service = value
            case "--target-bundle":
                guard let value = iterator.next(), !value.isEmpty, !value.hasPrefix("--") else {
                    return .failure(.missingOptionValue("--target-bundle"))
                }
                if !targetBundles.contains(value) {
                    targetBundles.append(value)
                }
            default:
                return .failure(.unexpectedArgument(arg))
            }
        }

        guard let outputPath else {
            return .failure(.missingOutputPath)
        }
        return .success(
            MacOSPermProbeRequest(
                outputPath: outputPath,
                prompt: prompt,
                service: service,
                targetBundles: targetBundles
            )
        )
    }
}

public struct MacOSPermProbePayload: Codable, Equatable, Sendable {
    public static let schemaVersion = "macos-perm-probe-v1"

    public let schema: String
    public let bundle_id: String
    public let ax_state: String
    public let process_trusted: Bool
    public let all_apps_trusted: Bool
    public let target_trusted: Bool
    public let target_bundles: [String]
    public let hosts: [String: Bool]
    public let post_event_trusted: Bool
    public let screen_recording: Bool
    public let input_monitoring: Bool
    public let os_version: String

    public init(
        schema: String = Self.schemaVersion,
        bundle_id: String,
        ax_state: String,
        process_trusted: Bool,
        all_apps_trusted: Bool,
        target_trusted: Bool,
        target_bundles: [String],
        hosts: [String: Bool],
        post_event_trusted: Bool,
        screen_recording: Bool,
        input_monitoring: Bool,
        os_version: String
    ) {
        self.schema = schema
        self.bundle_id = bundle_id
        self.ax_state = ax_state
        self.process_trusted = process_trusted
        self.all_apps_trusted = all_apps_trusted
        self.target_trusted = target_trusted
        self.target_bundles = target_bundles
        self.hosts = hosts
        self.post_event_trusted = post_event_trusted
        self.screen_recording = screen_recording
        self.input_monitoring = input_monitoring
        self.os_version = os_version
    }
}

public struct MacOSPermProbeSystemEnvironment {
    public var osVersion: OperatingSystemVersion
    public var processTrusted: () -> Bool
    public var checkAllApps: (Bool) -> Bool
    public var checkTargets: ([String], Bool) -> Bool
    public var postEventTrusted: () -> Bool
    public var screenRecordingTrusted: () -> Bool
    public var inputMonitoringTrusted: () -> Bool

    public init(
        osVersion: OperatingSystemVersion = DockingAccess.currentOSVersion(),
        processTrusted: @escaping () -> Bool = { AXIsProcessTrusted() },
        checkAllApps: ((Bool) -> Bool)? = nil,
        checkTargets: (([String], Bool) -> Bool)? = nil,
        postEventTrusted: @escaping () -> Bool = { CGPreflightPostEventAccess() },
        screenRecordingTrusted: @escaping () -> Bool = { CGPreflightScreenCaptureAccess() },
        inputMonitoringTrusted: @escaping () -> Bool = { CGPreflightListenEventAccess() }
    ) {
        self.osVersion = osVersion
        self.processTrusted = processTrusted
        self.checkAllApps = checkAllApps ?? { prompt in
            let options = DockingAccess.buildAllApplicationsCheckOptions(prompt: prompt, osVersion: osVersion)
            return AXIsProcessTrustedWithOptions(options as CFDictionary)
        }
        self.checkTargets = checkTargets ?? { targets, prompt in
            let options = DockingAccess.buildCheckOptions(targets: targets, prompt: prompt, osVersion: osVersion)
            return AXIsProcessTrustedWithOptions(options as CFDictionary)
        }
        self.postEventTrusted = postEventTrusted
        self.screenRecordingTrusted = screenRecordingTrusted
        self.inputMonitoringTrusted = inputMonitoringTrusted
    }
}

/// A positive global AX check may mean only one unrelated app was allowed.
/// Only prompt in response to a foreground dock gesture or explicit settings pre-registration, never on refresh.
public struct DockingAccess {
    public static let defaultBundleID = "com.duetsub.overlay"
    public static let chrome = "com.google.Chrome"
    public static let allTargetBundleIDs: [String] = [chrome] + DockMessage.Host.allCases.map(\.bundleID)

    public static let primarySettingsURL = URL(
        string: "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_Accessibility"
    )!
    public static let fallbackSettingsURL = URL(
        string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
    )!

    public static let promptOptionKey = resolveCFStringSymbol(
        "kAXTrustedCheckOptionPrompt",
        fallback: "AXTrustedCheckOptionPrompt"
    )
    public static let targetBundleIdentifierOptionKey = resolveCFStringSymbol(
        "kAXTrustedCheckOptionTargetBundleIdentifier",
        fallback: "AXTrustedCheckOptionTargetBundleIdentifier"
    )
    public static let targetAllApplicationsValue = resolveCFStringSymbol(
        "kAXTrustedCheckTargetAllApplications",
        fallback: "*"
    )

    private var prompted = Set<DockMessage.Host>()
    private let check: ([String], Bool) -> Bool

    public init() { self.init(check: Self.systemCheck) }

    init(check: @escaping ([String], Bool) -> Bool) {
        self.check = check
    }

    public func allowed(for host: DockMessage.Host?) -> Bool {
        check([Self.chrome] + (host.map { [$0.bundleID] } ?? []), false)
    }

    public mutating func capture(for host: DockMessage.Host, foreground: String?) -> Bool {
        if allowed(for: host) {
            prompted.remove(host)
            return true
        }
        guard foreground == host.bundleID, prompted.insert(host).inserted else { return false }
        // The async system sheet can change focus. Never resume an old claim.
        _ = check([Self.chrome, host.bundleID], true)
        return false
    }

    public static func resolveCFStringSymbol(_ symbol: String, fallback: String) -> String {
        let rtldDefault = UnsafeMutableRawPointer(bitPattern: -2)
        guard let sym = dlsym(rtldDefault, symbol),
              let cfPtr = sym.assumingMemoryBound(to: UnsafeRawPointer?.self).pointee else {
            return fallback
        }
        return Unmanaged<CFString>.fromOpaque(cfPtr).takeUnretainedValue() as String
    }

    public static func parseOSVersion(_ raw: String) -> OperatingSystemVersion? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        let parts = trimmed.split(separator: ".").prefix(3).map { segment -> Int in
            let digits = segment.prefix { $0.isNumber }
            return Int(digits) ?? 0
        }
        guard let major = parts.first, major > 0 else { return nil }
        let minor = parts.count > 1 ? parts[1] : 0
        let patch = parts.count > 2 ? parts[2] : 0
        return OperatingSystemVersion(majorVersion: major, minorVersion: minor, patchVersion: patch)
    }

    public static func currentOSVersion(
        environment: [String: String] = ProcessInfo.processInfo.environment
    ) -> OperatingSystemVersion {
        if let raw = environment["MACOS_PERM_OS_VERSION"],
           let parsed = parseOSVersion(raw) {
            return parsed
        }
        return ProcessInfo.processInfo.operatingSystemVersion
    }

    public static func isMacOS273OrLater(
        _ osVersion: OperatingSystemVersion = currentOSVersion()
    ) -> Bool {
        if osVersion.majorVersion != 27 {
            return osVersion.majorVersion > 27
        }
        return osVersion.minorVersion >= 3
    }

    public static func formatOSVersion(_ osVersion: OperatingSystemVersion) -> String {
        "\(osVersion.majorVersion).\(osVersion.minorVersion).\(osVersion.patchVersion)"
    }

    public static func buildCheckOptions(
        targets: [String],
        prompt: Bool,
        osVersion: OperatingSystemVersion = currentOSVersion()
    ) -> [String: Any] {
        var options: [String: Any] = [
            promptOptionKey: prompt
        ]
        if isMacOS273OrLater(osVersion), !targets.isEmpty {
            options[targetBundleIdentifierOptionKey] = targets
        }
        return options
    }

    public static func buildAllApplicationsCheckOptions(
        prompt: Bool,
        osVersion: OperatingSystemVersion = currentOSVersion()
    ) -> [String: Any] {
        var options: [String: Any] = [
            promptOptionKey: prompt
        ]
        if isMacOS273OrLater(osVersion) {
            options[targetBundleIdentifierOptionKey] = targetAllApplicationsValue
        }
        return options
    }

    public static func preferredTargets(installedHostBundleIDs: [String]) -> [String] {
        let validHosts = DockMessage.Host.allCases
            .map(\.bundleID)
            .filter { installedHostBundleIDs.contains($0) }
        let hosts = validHosts.isEmpty ? DockMessage.Host.allCases.map(\.bundleID) : validHosts
        return [chrome] + hosts
    }

    @discardableResult
    public static func registerRecentlyRequested(
        targets: [String] = allTargetBundleIDs
    ) -> Bool {
        systemCheck(targets, true)
    }

    public static func evaluateProbe(
        request: MacOSPermProbeRequest,
        bundleID: String = defaultBundleID,
        registrationTargets: [String] = allTargetBundleIDs,
        environment: MacOSPermProbeSystemEnvironment = MacOSPermProbeSystemEnvironment()
    ) -> MacOSPermProbePayload {
        let osVersion = environment.osVersion
        let is273 = isMacOS273OrLater(osVersion)

        if request.prompt {
            if request.service == "ax-all" {
                _ = environment.checkAllApps(true)
            } else {
                let promptTargets = request.targetBundles.isEmpty ? registrationTargets : request.targetBundles
                _ = environment.checkTargets(promptTargets, true)
            }
        }

        let access = DockingAccess(check: environment.checkTargets)
        let antigravityTrusted = access.allowed(for: .antigravity)
        let codexTrusted = access.allowed(for: .codex)
        let procTrusted = environment.processTrusted()
        let allAppsTrusted = is273 ? environment.checkAllApps(false) : procTrusted
        let postEventTrusted = environment.postEventTrusted()
        let screenRecording = environment.screenRecordingTrusted()
        let inputMonitoring = environment.inputMonitoringTrusted()

        let effectiveTargetBundles: [String]
        let targetTrusted: Bool
        if !request.targetBundles.isEmpty {
            effectiveTargetBundles = request.targetBundles
            targetTrusted = is273 ? environment.checkTargets(request.targetBundles, false) : procTrusted
        } else {
            effectiveTargetBundles = allTargetBundleIDs
            targetTrusted = is273 ? (antigravityTrusted || codexTrusted || allAppsTrusted) : procTrusted
        }

        let axState: String
        if request.service == "ax-all" {
            if !procTrusted {
                axState = "denied"
            } else if is273 {
                if !allAppsTrusted {
                    axState = "limited"
                } else if !postEventTrusted {
                    axState = "needs_restart"
                } else {
                    axState = "granted"
                }
            } else {
                axState = "granted"
            }
        } else {
            if is273 {
                if targetTrusted {
                    axState = "granted"
                } else if procTrusted {
                    axState = "limited"
                } else {
                    axState = "denied"
                }
            } else {
                axState = procTrusted ? "granted" : "denied"
            }
        }

        return MacOSPermProbePayload(
            bundle_id: bundleID,
            ax_state: axState,
            process_trusted: procTrusted,
            all_apps_trusted: allAppsTrusted,
            target_trusted: targetTrusted,
            target_bundles: effectiveTargetBundles,
            hosts: [
                DockMessage.Host.antigravity.rawValue: antigravityTrusted,
                DockMessage.Host.codex.rawValue: codexTrusted
            ],
            post_event_trusted: postEventTrusted,
            screen_recording: screenRecording,
            input_monitoring: inputMonitoring,
            os_version: formatOSVersion(osVersion)
        )
    }

    public static func encodeProbeJSON(_ payload: MacOSPermProbePayload) throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        return try encoder.encode(payload)
    }

    public static func writeProbeJSON(_ payload: MacOSPermProbePayload, to outputPath: String) throws {
        let expanded = (outputPath as NSString).expandingTildeInPath
        let url = URL(fileURLWithPath: expanded)
        let parent = url.deletingLastPathComponent()
        try FileManager.default.createDirectory(at: parent, withIntermediateDirectories: true)
        let data = try encodeProbeJSON(payload)
        try data.write(to: url, options: .atomic)
    }

    private static func systemCheck(_ targets: [String], _ prompt: Bool) -> Bool {
        let options = buildCheckOptions(targets: targets, prompt: prompt)
        return AXIsProcessTrustedWithOptions(options as CFDictionary)
    }
}
