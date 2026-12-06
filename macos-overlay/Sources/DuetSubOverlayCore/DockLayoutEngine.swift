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
    public static let defaultWindowChromeTop = 38.0
}

public struct DockInput: Equatable {
    public var dockEnabled: Bool
    public var accessibilityTrusted: Bool
    public var pipActive: Bool
    public var aspectRatio: Double?
    public var agyFrame: DockRect?
    public var agyVisible: Bool
    public var spaceTransitioning: Bool
    public var paneLayout: PaneLayout?
    public var screenVisible: DockScreenBounds?
    public var currentPipFrame: DockRect?

    public init(
        dockEnabled: Bool,
        accessibilityTrusted: Bool,
        pipActive: Bool,
        aspectRatio: Double? = nil,
        agyFrame: DockRect? = nil,
        agyVisible: Bool = true,
        spaceTransitioning: Bool = false,
        paneLayout: PaneLayout? = nil,
        screenVisible: DockScreenBounds? = nil,
        currentPipFrame: DockRect? = nil
    ) {
        self.dockEnabled = dockEnabled
        self.accessibilityTrusted = accessibilityTrusted
        self.pipActive = pipActive
        self.aspectRatio = aspectRatio
        self.agyFrame = agyFrame
        self.agyVisible = agyVisible
        self.spaceTransitioning = spaceTransitioning
        self.paneLayout = paneLayout
        self.screenVisible = screenVisible
        self.currentPipFrame = currentPipFrame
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
    public private(set) var lastAgyFrame: DockRect?
    public private(set) var positionOnlyMode = false
    public private(set) var undockedByUser = false

    public init() {}

    public mutating func resetSession() {
        lastWrittenFrame = nil
        lastAgyFrame = nil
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

    public mutating func evaluate(_ input: DockInput) -> DockAction {
        if !input.dockEnabled || input.paneLayout?.dockEnabled == false {
            if !input.pipActive { resetSession() }
            status = .disabled
            return .none
        }

        if !input.accessibilityTrusted {
            if !input.pipActive { resetSession() }
            status = .unavailable
            return .none
        }

        if !input.pipActive {
            resetSession()
            status = .waitingForPip
            return .none
        }

        if undockedByUser {
            status = .undocked
            return .none
        }

        guard input.agyVisible,
              !input.spaceTransitioning,
              let agyFrame = input.agyFrame,
              let paneLayout = input.paneLayout,
              paneLayout.dockSlotVisible,
              paneLayout.paneWidth >= DockConstants.minDockPaneWidth else {
            status = .suspended
            return .none
        }

        if let lastWritten = lastWrittenFrame,
           let lastAgy = lastAgyFrame,
           let currentPip = input.currentPipFrame {
            let agyUnchanged = lastAgy.isWithin(agyFrame, tolerance: DockConstants.deadbandPt)
            let dragDistance = hypot(currentPip.x - lastWritten.x, currentPip.y - lastWritten.y)
            if agyUnchanged && dragDistance > DockConstants.manualDragThresholdPt {
                undockedByUser = true
                status = .undocked
                return .none
            }
        }

        let target = computeTargetRect(
            agyFrame: agyFrame,
            paneLayout: paneLayout,
            aspectRatio: input.aspectRatio,
            screenVisible: input.screenVisible,
            currentPipFrame: input.currentPipFrame
        )

        if positionOnlyMode {
            if let current = input.currentPipFrame,
               abs(current.x - target.x) <= DockConstants.deadbandPt &&
                abs(current.y - target.y) <= DockConstants.deadbandPt {
                status = .docked
                lastAgyFrame = agyFrame
                return .none
            }
            status = .docked
            lastAgyFrame = agyFrame
            lastWrittenFrame = DockRect(
                x: target.x,
                y: target.y,
                width: input.currentPipFrame?.width ?? target.width,
                height: input.currentPipFrame?.height ?? target.height
            )
            return .moveOnly(x: target.x, y: target.y)
        }

        if let current = input.currentPipFrame,
           current.isWithin(target, tolerance: DockConstants.deadbandPt) {
            status = .docked
            lastAgyFrame = agyFrame
            if lastWrittenFrame == nil { lastWrittenFrame = current }
            return .none
        }

        status = .docked
        lastAgyFrame = agyFrame
        lastWrittenFrame = target
        return .moveAndResize(target)
    }

    private func computeTargetRect(
        agyFrame: DockRect,
        paneLayout: PaneLayout,
        aspectRatio: Double?,
        screenVisible: DockScreenBounds?,
        currentPipFrame: DockRect?
    ) -> DockRect {
        let inset = max(8.0, paneLayout.slotInsetX)
        let rawWidth = max(200.0, paneLayout.paneWidth - 2.0 * inset)
        let validRatio = aspectRatio.flatMap { $0.isFinite && $0 > 0 ? $0 : nil } ?? DockConstants.defaultAspectRatio
        let ratio = min(4.0, max(0.25, validRatio))

        var width = rawWidth
        var height = rawWidth / ratio
        if height < DockConstants.minPipHeight {
            height = DockConstants.minPipHeight
            width = min(paneLayout.paneWidth - 8.0, height * ratio)
        }

        var x = agyFrame.x + agyFrame.width - paneLayout.paneWidth + (paneLayout.paneWidth - width) / 2.0
        var y = agyFrame.y + DockConstants.defaultWindowChromeTop + max(0.0, paneLayout.slotTopOffset)

        if let screen = screenVisible, screen.width > 0, screen.height > 0 {
            let effectiveWidth = positionOnlyMode ? (currentPipFrame?.width ?? width) : width
            let effectiveHeight = positionOnlyMode ? (currentPipFrame?.height ?? height) : height
            let clampedWidth = min(effectiveWidth, screen.width)
            let clampedHeight = min(effectiveHeight, screen.height)
            if !positionOnlyMode {
                width = clampedWidth
                height = clampedHeight
            }
            let minX = screen.x
            let maxX = max(minX, screen.x + screen.width - clampedWidth)
            let minY = screen.y
            let maxY = max(minY, screen.y + screen.height - clampedHeight)
            x = min(max(x, minX), maxX)
            y = min(max(y, minY), maxY)
        }

        return DockRect(x: x, y: y, width: width, height: height)
    }
}
