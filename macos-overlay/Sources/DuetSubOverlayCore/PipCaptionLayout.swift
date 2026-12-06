import Foundation

public struct PipCaptionStyle: Equatable {
    public let maxTextWidth: Double
    public let maxContainerHeight: Double
    public let insetX: Double
    public let bottomMargin: Double
    public let topFontSize: Double
    public let bottomFontSize: Double
    public let promotedFontSize: Double
    public let lineSpacing: Double
    public let padX: Double
    public let padY: Double
    public let cornerRadius: Double

    public init(
        maxTextWidth: Double,
        maxContainerHeight: Double,
        insetX: Double,
        bottomMargin: Double,
        topFontSize: Double,
        bottomFontSize: Double,
        promotedFontSize: Double,
        lineSpacing: Double,
        padX: Double,
        padY: Double,
        cornerRadius: Double
    ) {
        self.maxTextWidth = maxTextWidth
        self.maxContainerHeight = maxContainerHeight
        self.insetX = insetX
        self.bottomMargin = bottomMargin
        self.topFontSize = topFontSize
        self.bottomFontSize = bottomFontSize
        self.promotedFontSize = promotedFontSize
        self.lineSpacing = lineSpacing
        self.padX = padX
        self.padY = padY
        self.cornerRadius = cornerRadius
    }
}

public enum ControlStripPlacement: String, Equatable {
    case above
    case below
}

public struct ControlStripLayoutResult: Equatable {
    public let frameAppKit: DockRect
    public let placement: ControlStripPlacement
    public let compact: Bool

    public init(frameAppKit: DockRect, placement: ControlStripPlacement, compact: Bool) {
        self.frameAppKit = frameAppKit
        self.placement = placement
        self.compact = compact
    }
}

public enum PipCaptionLayout {
    public static let controlStripGap: Double = 6
    public static let compactControlWidthThreshold: Double = 460
    public static let screenEdgeMargin: Double = 8

    public static func style(for pipFrame: DockRect) -> PipCaptionStyle {
        let width = max(200, pipFrame.width)
        let height = max(110, pipFrame.height)

        let insetX = clamp(round(width * 0.032), min: 10, max: 24)
        let bottomMargin = clamp(round(height * 0.055), min: 10, max: 26)
        let padX = clamp(round(width * 0.018), min: 8, max: 14)
        let padY = clamp(round(height * 0.015), min: 4, max: 8)
        let cornerRadius = clamp(round(width * 0.013), min: 6, max: 10)

        let topFontSize = clamp(round(width * 0.036 * 2) / 2, min: 13, max: 21)
        let bottomFontSize = clamp(round(width * 0.030 * 2) / 2, min: 11.5, max: 18)
        let promotedFontSize = clamp(round(width * 0.035 * 2) / 2, min: 13, max: 20)
        let lineSpacing = topFontSize >= 18 ? 4.0 : 2.5

        let maxOuterWidth = max(120, width - 2 * insetX)
        let maxTextWidth = max(80, maxOuterWidth - 2 * padX)
        let maxContainerHeight = max(44, floor(height * 0.44))

        return PipCaptionStyle(
            maxTextWidth: maxTextWidth,
            maxContainerHeight: maxContainerHeight,
            insetX: insetX,
            bottomMargin: bottomMargin,
            topFontSize: topFontSize,
            bottomFontSize: bottomFontSize,
            promotedFontSize: promotedFontSize,
            lineSpacing: lineSpacing,
            padX: padX,
            padY: padY,
            cornerRadius: cornerRadius
        )
    }

    public static func panelFrameInAppKit(
        pipFrameAX: DockRect,
        contentWidth: Double,
        contentHeight: Double,
        primaryScreenHeight: Double
    ) -> DockRect {
        let style = style(for: pipFrameAX)
        let maxOuterWidth = max(120, pipFrameAX.width - 2 * style.insetX)
        let clampedWidth = min(maxOuterWidth, max(1, ceil(contentWidth)))
        let clampedHeight = min(style.maxContainerHeight, max(1, ceil(contentHeight)))

        let x = round(pipFrameAX.x + (pipFrameAX.width - clampedWidth) / 2.0)
        let pipBottomAppKit = primaryScreenHeight - (pipFrameAX.y + pipFrameAX.height)
        let y = round(pipBottomAppKit + style.bottomMargin)

        return DockRect(x: x, y: y, width: clampedWidth, height: clampedHeight)
    }

    public static func isCompactControlStrip(for pipFrameAX: DockRect) -> Bool {
        pipFrameAX.width < compactControlWidthThreshold
    }

    public static func controlStripFrameInAppKit(
        pipFrameAX: DockRect,
        stripWidth: Double,
        stripHeight: Double,
        dockStatus: DockStatus,
        screenVisibleAX: DockScreenBounds?,
        primaryScreenHeight: Double
    ) -> ControlStripLayoutResult {
        let gap = controlStripGap
        let width = max(1, ceil(stripWidth))
        let height = max(1, ceil(stripHeight))
        let compact = isCompactControlStrip(for: pipFrameAX)

        let aboveYAX = pipFrameAX.y - gap - height
        let belowYAX = pipFrameAX.y + pipFrameAX.height + gap

        var placement: ControlStripPlacement = dockStatus == .docked ? .below : .above
        var axY = placement == .above ? aboveYAX : belowYAX

        if let bounds = screenVisibleAX {
            let minY = bounds.y + 4
            let maxBottom = bounds.y + bounds.height - 4
            let aboveFits = aboveYAX >= minY
            let belowFits = belowYAX + height <= maxBottom

            if placement == .above && !aboveFits && belowFits {
                placement = .below
                axY = belowYAX
            } else if placement == .below && !belowFits && aboveFits {
                placement = .above
                axY = aboveYAX
            } else {
                axY = clamp(axY, min: minY, max: Swift.max(minY, maxBottom - height))
            }
        }

        var axX = round(pipFrameAX.x + (pipFrameAX.width - width) / 2.0)
        if let bounds = screenVisibleAX {
            let minX = bounds.x + screenEdgeMargin
            let maxX = Swift.max(minX, bounds.x + bounds.width - width - screenEdgeMargin)
            axX = clamp(axX, min: minX, max: maxX)
        }

        let appKitY = round(primaryScreenHeight - (axY + height))
        return ControlStripLayoutResult(
            frameAppKit: DockRect(x: axX, y: appKitY, width: width, height: height),
            placement: placement,
            compact: compact
        )
    }

    private static func clamp(_ value: Double, min lower: Double, max upper: Double) -> Double {
        Swift.max(lower, Swift.min(upper, value))
    }
}
