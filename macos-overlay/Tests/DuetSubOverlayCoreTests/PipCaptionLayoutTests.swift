import XCTest
@testable import DuetSubOverlayCore

final class PipCaptionLayoutTests: XCTestCase {
    func testStyleScalesForCompactDockedPip() {
        let pip = DockRect(x: 1000, y: 80, width: 340, height: 191)
        let style = PipCaptionLayout.style(for: pip)

        XCTAssertEqual(style.insetX, 11)
        XCTAssertEqual(style.bottomMargin, 11)
        XCTAssertEqual(style.topFontSize, 13)
        XCTAssertEqual(style.bottomFontSize, 11.5)
        XCTAssertEqual(style.maxTextWidth, 340 - 2 * style.insetX - 2 * style.padX)
        XCTAssertLessThanOrEqual(style.maxContainerHeight, 191 * 0.44)
    }

    func testStyleCapsTypographyForLargeFloatingPip() {
        let pip = DockRect(x: 1550, y: 125, width: 915, height: 515)
        let style = PipCaptionLayout.style(for: pip)

        XCTAssertEqual(style.insetX, 24)
        XCTAssertEqual(style.bottomMargin, 26)
        XCTAssertEqual(style.topFontSize, 21)
        XCTAssertEqual(style.bottomFontSize, 18)
        XCTAssertEqual(style.padX, 14)
        XCTAssertEqual(style.padY, 8)
    }

    func testPanelFrameCentersHorizontallyAndAnchorsAbovePipBottomInAppKit() {
        // Screen height 1440; PiP in AX top-left coords at y=125, height=515 -> AX bottom = 640 -> AppKit bottom = 800.
        let pip = DockRect(x: 1550, y: 125, width: 915, height: 515)
        let style = PipCaptionLayout.style(for: pip)
        let frame = PipCaptionLayout.panelFrameInAppKit(
            pipFrameAX: pip,
            contentWidth: 420,
            contentHeight: 68,
            primaryScreenHeight: 1440
        )

        XCTAssertEqual(frame.width, 420)
        XCTAssertEqual(frame.height, 68)
        XCTAssertEqual(frame.x, round(1550 + (915 - 420) / 2.0))
        XCTAssertEqual(frame.y, round((1440 - 640) + style.bottomMargin))
    }

    func testPanelFrameClampsOversizedContentWithinPipBounds() {
        let pip = DockRect(x: 100, y: 200, width: 320, height: 180)
        let style = PipCaptionLayout.style(for: pip)
        let frame = PipCaptionLayout.panelFrameInAppKit(
            pipFrameAX: pip,
            contentWidth: 999,
            contentHeight: 400,
            primaryScreenHeight: 1000
        )

        XCTAssertEqual(frame.width, 320 - 2 * style.insetX)
        XCTAssertEqual(frame.height, style.maxContainerHeight)
        XCTAssertGreaterThanOrEqual(frame.x, pip.x + style.insetX - 1)
        XCTAssertLessThanOrEqual(frame.x + frame.width, pip.x + pip.width - style.insetX + 1)
    }

    func testControlStripDefaultsAboveFloatingPipAndFlipsBelowNearTopEdge() {
        let screen = DockScreenBounds(x: 0, y: 25, width: 1440, height: 875)
        let floatingPip = DockRect(x: 400, y: 200, width: 640, height: 360)
        let result = PipCaptionLayout.controlStripFrameInAppKit(
            pipFrameAX: floatingPip,
            stripWidth: 360,
            stripHeight: 32,
            dockStatus: .undocked,
            screenVisibleAX: screen,
            primaryScreenHeight: 900
        )
        XCTAssertEqual(result.placement, .above)
        XCTAssertFalse(result.compact)
        // axY = 200 - 6 - 32 = 162 -> appKitY = 900 - (162 + 32) = 706
        XCTAssertEqual(result.frameAppKit.y, 706)
        XCTAssertEqual(result.frameAppKit.x, 540)

        // Near top of screen -> flips below PiP
        let topEdgePip = DockRect(x: 400, y: 30, width: 640, height: 360)
        let flipped = PipCaptionLayout.controlStripFrameInAppKit(
            pipFrameAX: topEdgePip,
            stripWidth: 360,
            stripHeight: 32,
            dockStatus: .undocked,
            screenVisibleAX: screen,
            primaryScreenHeight: 900
        )
        XCTAssertEqual(flipped.placement, .below)
        // axY = 30 + 360 + 6 = 396 -> appKitY = 900 - (396 + 32) = 472
        XCTAssertEqual(flipped.frameAppKit.y, 472)
    }

    func testControlStripPrefersBelowWhenDockedAndClampsToScreenEdges() {
        let screen = DockScreenBounds(x: 0, y: 25, width: 1440, height: 875)
        let dockedPip = DockRect(x: 1090, y: 90, width: 340, height: 191)
        let result = PipCaptionLayout.controlStripFrameInAppKit(
            pipFrameAX: dockedPip,
            stripWidth: 320,
            stripHeight: 32,
            dockStatus: .docked,
            screenVisibleAX: screen,
            primaryScreenHeight: 900
        )
        XCTAssertEqual(result.placement, .below)
        XCTAssertTrue(result.compact)
        // Center would be 1090 + 10 = 1100; maxX = 1440 - 320 - 8 = 1112 -> fits at 1100
        XCTAssertEqual(result.frameAppKit.x, 1100)
        XCTAssertLessThanOrEqual(result.frameAppKit.x + result.frameAppKit.width, 1440 - 8)
    }
}
