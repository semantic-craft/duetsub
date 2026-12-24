import AppKit
import ApplicationServices
import DuetSubOverlayCore

// Hold the AX objects, not a title or a geometrically similar window.
struct WindowBinding {
    let marker: String
    let claim: Int
    let pid: pid_t
    let window: AXUIElement
    let slot: AXUIElement
    var expiresAt: TimeInterval

    var isFocused: Bool {
        guard let current = Self.element(AXUIElementCreateApplication(pid), kAXFocusedWindowAttribute)
        else { return false }
        return CFEqual(window, current)
    }

    private static func element(_ node: AXUIElement, _ attribute: String) -> AXUIElement? {
        var result: CFTypeRef?
        guard AXUIElementCopyAttributeValue(node, attribute as CFString, &result) == .success,
              let result, CFGetTypeID(result) == AXUIElementGetTypeID() else { return nil }
        return (result as! AXUIElement)
    }

    private static func matches(_ node: AXUIElement, _ marker: String) -> Bool {
        for attribute in [kAXDescriptionAttribute, kAXTitleAttribute, kAXIdentifierAttribute] {
            var label: CFTypeRef?
            if AXUIElementCopyAttributeValue(node, attribute as CFString, &label) == .success,
               label as? String == marker { return true }
        }
        return false
    }

    static func capture(_ request: DockMessage, fixturePID: pid_t?) -> WindowBinding? {
        guard let host = request.host, let claim = request.claim,
              let app = NSWorkspace.shared.frontmostApplication else { return nil }
        let expected = host == .codex ? "com.openai.codex" : "com.google.antigravity"
        let pid = app.processIdentifier
        guard fixturePID.map({ $0 == pid }) ?? (app.bundleIdentifier?.lowercased() == expected),
              let window = element(AXUIElementCreateApplication(pid), kAXFocusedWindowAttribute) else { return nil }

        // Breadth first. Do this only on explicit capture, never on playback ticks.
        var queue = [window]
        let deadline = ProcessInfo.processInfo.systemUptime + 1.8
        var index = 0
        while index < min(queue.count, 1400) && ProcessInfo.processInfo.systemUptime < deadline {
            let node = queue[index]
            index += 1
            if matches(node, request.marker) {
                let target = WindowBinding(marker: request.marker, claim: claim, pid: pid,
                                           window: window, slot: node, expiresAt: deadline)
                guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid,
                      target.isFocused else { return nil }
                return target
            }
            var children: CFArray?
            if AXUIElementCopyAttributeValues(node, kAXChildrenAttribute as CFString, 0, 128, &children) == .success,
               let children = children as? [AXUIElement] {
                queue.append(contentsOf: children)
            }
        }
        return nil
    }

    func hasMarker() -> Bool {
        guard let app = NSRunningApplication(processIdentifier: pid),
              !app.isTerminated, !app.isHidden, Self.matches(slot, marker),
              let currentWindow = Self.element(slot, kAXWindowAttribute) else { return false }
        return CFEqual(window, currentWindow)
    }

    func message(_ kind: DockMessage.Kind, reason: String? = nil) -> DockMessage {
        DockMessage(kind: kind, marker: marker, claim: claim, reason: reason)
    }

    func matches(_ message: DockMessage) -> Bool {
        message.claim == claim && message.marker == marker
    }
}
