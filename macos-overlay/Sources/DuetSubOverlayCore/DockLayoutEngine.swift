import Foundation

public struct DockRect: Codable, Equatable {
    public var x: Double
    public var y: Double
    public var width: Double
    public var height: Double

    public init(x: Double, y: Double, width: Double, height: Double) {
        self.x = x
        self.y = y
        self.width = width
        self.height = height
    }

    public func isWithin(_ other: DockRect, tolerance: Double) -> Bool {
        abs(x - other.x) <= tolerance &&
            abs(y - other.y) <= tolerance &&
            abs(width - other.width) <= tolerance &&
            abs(height - other.height) <= tolerance
    }
}

/// Chrome can show Live Caption and the video PiP at the same window level.
/// A second unknown candidate must never be resolved by z-order.
public struct ChromeFloat {
    public let frame: DockRect
    public let title: String

    public init(frame: DockRect, title: String?) {
        self.frame = frame
        self.title = title?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
    }

    public var isCaption: Bool {
        ["live caption", "live captions", "实时字幕", "即時字幕", "自動字幕起こし", "실시간 자막"].contains(title)
    }

    public static func video(in windows: [ChromeFloat]) -> ChromeFloat? {
        let candidates = windows.filter { !$0.isCaption }
        if candidates.count == 1 { return candidates.first }
        let named = candidates.filter {
            ["picture in picture", "picture-in-picture", "画中画", "子母畫面", "畫中畫",
             "ピクチャー イン ピクチャー", "ピクチャーインピクチャー", "화면 속 화면"].contains($0.title)
        }
        return named.count == 1 ? named.first : nil
    }
}

public struct DockScreenBounds: Codable, Equatable {
    public var x: Double
    public var y: Double
    public var width: Double
    public var height: Double

    public init(x: Double, y: Double, width: Double, height: Double) {
        self.x = x
        self.y = y
        self.width = width
        self.height = height
    }
}

public struct DockConstants {
    public static let minPipHeight = 160.0
    public static let minDockPaneWidth = 280.0
    public static let deadbandPt = 4.0
    public static let manualDragThresholdPt = 24.0
    public static let sizeSnapTolerancePt = 8.0
    public static let defaultAspectRatio = 16.0 / 9.0

}

// AX and NSScreen visible frames are already expressed in screen points.
// A slot may straddle a display edge. Never shift the video outside it.
public struct DockRegion: Equatable {
    public let bounds: DockRect

    public init?(window: DockRect, slot: DockRect, screen: DockScreenBounds) {
        let x = max(window.x, slot.x, screen.x)
        let y = max(window.y, slot.y, screen.y)
        let width = min(window.x + window.width, slot.x + slot.width, screen.x + screen.width) - x
        let height = min(window.y + window.height, slot.y + slot.height, screen.y + screen.height) - y
        guard [x, y, width, height].allSatisfy({ $0.isFinite }),
              width >= DockConstants.minDockPaneWidth - 16,
              height >= DockConstants.minPipHeight else { return nil }
        bounds = DockRect(x: x, y: y, width: width, height: height)
    }

    public func target(_ aspectRatio: Double?, fixed: DockRect? = nil) -> DockRect? {
        let ratio = aspectRatio ?? DockConstants.defaultAspectRatio
        guard ratio.isFinite, (0.25...4).contains(ratio) else { return nil }
        let width = fixed?.width ?? min(bounds.width, bounds.height * ratio)
        let height = fixed?.height ?? max(DockConstants.minPipHeight, width / ratio)
        guard width >= 200, width <= bounds.width, height <= bounds.height + 0.01 else { return nil }
        return DockRect(x: bounds.x + (bounds.width - width) / 2, y: bounds.y,
                        width: width, height: height)
    }
}

public enum DockAction: Equatable {
    case none
    case moveAndResize(DockRect)
    case moveOnly(x: Double, y: Double)
}

public struct DockLayoutEngine {
    public private(set) var status: DockStatus = .waitingForPip
    public private(set) var lastWrittenFrame: DockRect?
    public private(set) var lastRegion: DockRect?
    public private(set) var positionOnlyMode = false
    public private(set) var undockedByUser = false

    public init() {}

    public mutating func resetSession() {
        lastWrittenFrame = nil
        lastRegion = nil
        positionOnlyMode = false
        undockedByUser = false
    }

    public mutating func recordAppliedFrame(_ actualFrame: DockRect) {
        guard let expected = lastWrittenFrame else { return }
        if abs(actualFrame.width - expected.width) > DockConstants.sizeSnapTolerancePt ||
            abs(actualFrame.height - expected.height) > DockConstants.sizeSnapTolerancePt {
            positionOnlyMode = true
        }
        lastWrittenFrame = actualFrame
    }

    public mutating func evaluate(enabled: Bool, trusted: Bool, pipActive: Bool,
                                  region: DockRegion?, current: DockRect?, aspectRatio: Double?) -> DockAction {
        if !pipActive { resetSession() }
        if !enabled { status = .disabled; return .none }
        if !trusted { status = .unavailable; return .none }
        if !pipActive { status = .waitingForPip; return .none }
        if undockedByUser { status = .undocked; return .none }
        guard let region, let current,
              let target = region.target(aspectRatio, fixed: positionOnlyMode ? current : nil) else {
            status = .suspended
            return .none
        }

        if let written = lastWrittenFrame,
           hypot(current.x - written.x, current.y - written.y) > DockConstants.manualDragThresholdPt {
            undockedByUser = true
            status = .undocked
            return .none
        }

        status = .docked
        lastRegion = region.bounds
        if current.isWithin(target, tolerance: DockConstants.deadbandPt) {
            if lastWrittenFrame == nil { lastWrittenFrame = current }
            return .none
        }

        lastWrittenFrame = target
        if positionOnlyMode { return .moveOnly(x: target.x, y: target.y) }
        return .moveAndResize(target)
    }
}

// One short handoff. A switch to another app or window is terminal even
// when the user subsequently comes back to Chrome.
public struct DockFocus {
    private let claim: Int
    private let tab: Int
    private let browser: Int32
    private let deadline: TimeInterval
    private var valid = true
    private var inBrowser = false

    public init(claim: Int, tab: Int, browser: Int32, now: TimeInterval) {
        self.claim = claim
        self.tab = tab
        self.browser = browser
        self.deadline = now + 15
    }

    public mutating func activate(pid: Int32) {
        if inBrowser || pid != browser { valid = false }
        inBrowser = true
    }

    public mutating func consume(claim: Int, tab: Int, frontmost: Int32, now: TimeInterval) -> Bool {
        defer { valid = false }
        return valid && inBrowser && self.claim == claim && self.tab == tab &&
            frontmost == browser && now < deadline
    }
}
