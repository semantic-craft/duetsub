import ApplicationServices
import Foundation

extension DockMessage.Host {
    public var bundleID: String {
        switch self {
        case .antigravity: return "com.google.antigravity"
        case .codex: return "com.openai.codex"
        }
    }
}

/// A positive global AX check may mean only one unrelated app was allowed.
/// Only prompt in response to a foreground dock gesture, never on refresh.
public struct DockingAccess {
    public static let chrome = "com.google.Chrome"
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

    private static func systemCheck(_ targets: [String], _ prompt: Bool) -> Bool {
        var options: [String: Any] = [
            kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: prompt
        ]
        #if compiler(>=6.4.4)
        if #available(macOS 27.3, *) {
            options[kAXTrustedCheckOptionTargetBundleIdentifier as String] = targets
        }
        #endif
        return AXIsProcessTrustedWithOptions(options as CFDictionary)
    }
}
