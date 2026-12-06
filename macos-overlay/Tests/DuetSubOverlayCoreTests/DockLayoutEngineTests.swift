import XCTest
@testable import DuetSubOverlayCore

final class DockLayoutEngineTests: XCTestCase {
    private let defaultAgy = DockRect(x: 100, y: 50, width: 1200, height: 800)
    private let defaultScreen = DockScreenBounds(x: 0, y: 25, width: 1512, height: 900)
    private let defaultPane = PaneLayout(
        dockSlotVisible: true,
        dockEnabled: true,
        paneWidth: 360,
        slotTopOffset: 48,
        slotInsetX: 12
    )

    func testComputesTargetRectAnchoredToRightSidePane() {
        var engine = DockLayoutEngine()
        let action = engine.evaluate(DockInput(
            dockEnabled: true,
            accessibilityTrusted: true,
            pipActive: true,
            aspectRatio: 16.0 / 9.0,
            agyFrame: defaultAgy,
            agyVisible: true,
            spaceTransitioning: false,
            paneLayout: defaultPane,
            screenVisible: defaultScreen,
            currentPipFrame: nil
        ))

        guard case .moveAndResize(let rect) = action else {
            return XCTFail("Expected moveAndResize, got \(action)")
        }
        // rawWidth = 360 - 2*12 = 336, height = 336 / (16/9) = 189 >= 160
        XCTAssertEqual(rect.width, 336, accuracy: 0.01)
        XCTAssertEqual(rect.height, 189, accuracy: 0.01)
        // x = 100 + 1200 - 360 + (360 - 336)/2 = 952
        XCTAssertEqual(rect.x, 952, accuracy: 0.01)
        // y = 50 + 38 + 48 = 136
        XCTAssertEqual(rect.y, 136, accuracy: 0.01)
        XCTAssertEqual(engine.status, .docked)
    }

    func testEnforcesChromeMinPipHeight160() {
        var engine = DockLayoutEngine()
        let narrowPane = PaneLayout(
            dockSlotVisible: true,
            dockEnabled: true,
            paneWidth: 280,
            slotTopOffset: 20,
            slotInsetX: 12
        )
        let action = engine.evaluate(DockInput(
            dockEnabled: true,
            accessibilityTrusted: true,
            pipActive: true,
            aspectRatio: 16.0 / 9.0,
            agyFrame: defaultAgy,
            paneLayout: narrowPane,
            screenVisible: defaultScreen
        ))

        guard case .moveAndResize(let rect) = action else {
            return XCTFail("Expected moveAndResize, got \(action)")
        }
        // rawWidth = 256 -> rawHeight = 144 < 160 -> clamped height = 160, width = min(272, 284.44) = 272
        XCTAssertEqual(rect.height, 160, accuracy: 0.01)
        XCTAssertEqual(rect.width, 272, accuracy: 0.01)
        XCTAssertEqual(rect.x, 100 + 1200 - 280 + 4, accuracy: 0.01)
        XCTAssertEqual(engine.status, .docked)

        // Ultra-wide aspect ratio also respects paneWidth - 8 ceiling
        var wideEngine = DockLayoutEngine()
        let wideAction = wideEngine.evaluate(DockInput(
            dockEnabled: true,
            accessibilityTrusted: true,
            pipActive: true,
            aspectRatio: 2.39,
            agyFrame: defaultAgy,
            paneLayout: defaultPane,
            screenVisible: defaultScreen
        ))
        guard case .moveAndResize(let wideRect) = wideAction else {
            return XCTFail("Expected moveAndResize, got \(wideAction)")
        }
        XCTAssertEqual(wideRect.height, 160, accuracy: 0.01)
        XCTAssertEqual(wideRect.width, 352, accuracy: 0.01)
    }

    func testSuspendsWhenPaneNarrowerThan280() {
        var engine = DockLayoutEngine()
        let tooNarrow = PaneLayout(
            dockSlotVisible: true,
            dockEnabled: true,
            paneWidth: 279,
            slotTopOffset: 40,
            slotInsetX: 8
        )
        let action = engine.evaluate(DockInput(
            dockEnabled: true,
            accessibilityTrusted: true,
            pipActive: true,
            agyFrame: defaultAgy,
            paneLayout: tooNarrow,
            screenVisible: defaultScreen
        ))
        XCTAssertEqual(action, .none)
        XCTAssertEqual(engine.status, .suspended)
    }

    func testSuspendsWhenAgyHiddenMissingSlotHiddenOrSpaceTransitioning() {
        var engine = DockLayoutEngine()

        XCTAssertEqual(engine.evaluate(DockInput(
            dockEnabled: true, accessibilityTrusted: true, pipActive: true,
            agyFrame: defaultAgy, agyVisible: false, paneLayout: defaultPane
        )), .none)
        XCTAssertEqual(engine.status, .suspended)

        XCTAssertEqual(engine.evaluate(DockInput(
            dockEnabled: true, accessibilityTrusted: true, pipActive: true,
            agyFrame: nil, agyVisible: true, paneLayout: defaultPane
        )), .none)
        XCTAssertEqual(engine.status, .suspended)

        XCTAssertEqual(engine.evaluate(DockInput(
            dockEnabled: true, accessibilityTrusted: true, pipActive: true,
            agyFrame: defaultAgy, agyVisible: true, spaceTransitioning: true, paneLayout: defaultPane
        )), .none)
        XCTAssertEqual(engine.status, .suspended)

        let hiddenSlot = PaneLayout(dockSlotVisible: false, dockEnabled: true, paneWidth: 360, slotTopOffset: 40, slotInsetX: 12)
        XCTAssertEqual(engine.evaluate(DockInput(
            dockEnabled: true, accessibilityTrusted: true, pipActive: true,
            agyFrame: defaultAgy, agyVisible: true, paneLayout: hiddenSlot
        )), .none)
        XCTAssertEqual(engine.status, .suspended)
    }

    func testDisabledUnavailableAndWaitingForPipStates() {
        var engine = DockLayoutEngine()

        XCTAssertEqual(engine.evaluate(DockInput(
            dockEnabled: false, accessibilityTrusted: true, pipActive: true,
            agyFrame: defaultAgy, paneLayout: defaultPane
        )), .none)
        XCTAssertEqual(engine.status, .disabled)

        let paneDisabled = PaneLayout(dockSlotVisible: true, dockEnabled: false, paneWidth: 360, slotTopOffset: 40, slotInsetX: 12)
        XCTAssertEqual(engine.evaluate(DockInput(
            dockEnabled: true, accessibilityTrusted: true, pipActive: true,
            agyFrame: defaultAgy, paneLayout: paneDisabled
        )), .none)
        XCTAssertEqual(engine.status, .disabled)

        XCTAssertEqual(engine.evaluate(DockInput(
            dockEnabled: true, accessibilityTrusted: false, pipActive: true,
            agyFrame: defaultAgy, paneLayout: defaultPane
        )), .none)
        XCTAssertEqual(engine.status, .unavailable)

        XCTAssertEqual(engine.evaluate(DockInput(
            dockEnabled: true, accessibilityTrusted: true, pipActive: false,
            agyFrame: defaultAgy, paneLayout: defaultPane
        )), .none)
        XCTAssertEqual(engine.status, .waitingForPip)
    }

    func testDeadbandSuppressesRedundantWritesWithin4Pt() {
        var engine = DockLayoutEngine()
        let nearTarget = DockRect(x: 955, y: 139, width: 334, height: 187)
        let suppressed = engine.evaluate(DockInput(
            dockEnabled: true,
            accessibilityTrusted: true,
            pipActive: true,
            aspectRatio: 16.0 / 9.0,
            agyFrame: defaultAgy,
            paneLayout: defaultPane,
            screenVisible: defaultScreen,
            currentPipFrame: nearTarget
        ))
        XCTAssertEqual(suppressed, .none)
        XCTAssertEqual(engine.status, .docked)

        let outsideDeadband = DockRect(x: 957, y: 136, width: 336, height: 189)
        let moved = engine.evaluate(DockInput(
            dockEnabled: true,
            accessibilityTrusted: true,
            pipActive: true,
            aspectRatio: 16.0 / 9.0,
            agyFrame: defaultAgy,
            paneLayout: defaultPane,
            screenVisible: defaultScreen,
            currentPipFrame: outsideDeadband
        ))
        if case .moveAndResize = moved {
            XCTAssertEqual(engine.status, .docked)
        } else {
            XCTFail("Expected moveAndResize outside 4pt deadband, got \(moved)")
        }
    }

    func testManualDragOver24PtAutoUndocksAndRedockRecovers() {
        var engine = DockLayoutEngine()
        let first = engine.evaluate(DockInput(
            dockEnabled: true,
            accessibilityTrusted: true,
            pipActive: true,
            aspectRatio: 16.0 / 9.0,
            agyFrame: defaultAgy,
            paneLayout: defaultPane,
            screenVisible: defaultScreen
        ))
        guard case .moveAndResize(let dockedRect) = first else {
            return XCTFail("Expected initial dock")
        }
        engine.recordAppliedFrame(dockedRect)

        // User drags PiP 30pt left while AGY frame is unchanged
        let dragged = DockRect(x: dockedRect.x - 30, y: dockedRect.y, width: dockedRect.width, height: dockedRect.height)
        let afterDrag = engine.evaluate(DockInput(
            dockEnabled: true,
            accessibilityTrusted: true,
            pipActive: true,
            aspectRatio: 16.0 / 9.0,
            agyFrame: defaultAgy,
            paneLayout: defaultPane,
            screenVisible: defaultScreen,
            currentPipFrame: dragged
        ))
        XCTAssertEqual(afterDrag, .none)
        XCTAssertEqual(engine.status, .undocked)
        XCTAssertTrue(engine.undockedByUser)

        // Moving AGY while undocked must not fight the user
        let movedAgy = DockRect(x: 180, y: 50, width: 1200, height: 800)
        XCTAssertEqual(engine.evaluate(DockInput(
            dockEnabled: true,
            accessibilityTrusted: true,
            pipActive: true,
            aspectRatio: 16.0 / 9.0,
            agyFrame: movedAgy,
            paneLayout: defaultPane,
            screenVisible: defaultScreen,
            currentPipFrame: dragged
        )), .none)
        XCTAssertEqual(engine.status, .undocked)

        // Explicit redock recovers docking
        engine.resetSession()
        XCTAssertFalse(engine.undockedByUser)
        let redocked = engine.evaluate(DockInput(
            dockEnabled: true,
            accessibilityTrusted: true,
            pipActive: true,
            aspectRatio: 16.0 / 9.0,
            agyFrame: movedAgy,
            paneLayout: defaultPane,
            screenVisible: defaultScreen,
            currentPipFrame: dragged
        ))
        if case .moveAndResize(let rect) = redocked {
            XCTAssertEqual(rect.x, 1032, accuracy: 0.01)
            XCTAssertEqual(engine.status, .docked)
        } else {
            XCTFail("Expected redock moveAndResize, got \(redocked)")
        }

        // Exiting PiP also resets undocked state for next session
        let draggedAgain = DockRect(x: 200, y: 200, width: 336, height: 189)
        _ = engine.evaluate(DockInput(
            dockEnabled: true, accessibilityTrusted: true, pipActive: true,
            agyFrame: movedAgy, paneLayout: defaultPane, screenVisible: defaultScreen,
            currentPipFrame: draggedAgain
        ))
        XCTAssertEqual(engine.status, .undocked)

        _ = engine.evaluate(DockInput(
            dockEnabled: true, accessibilityTrusted: true, pipActive: false,
            agyFrame: movedAgy, paneLayout: defaultPane, screenVisible: defaultScreen
        ))
        XCTAssertEqual(engine.status, .waitingForPip)
        XCTAssertFalse(engine.undockedByUser)
    }

    func testSizeSnapBackOver8PtSwitchesToPositionOnlyWithoutOscillation() {
        var engine = DockLayoutEngine()
        let first = engine.evaluate(DockInput(
            dockEnabled: true,
            accessibilityTrusted: true,
            pipActive: true,
            aspectRatio: 16.0 / 9.0,
            agyFrame: defaultAgy,
            paneLayout: defaultPane,
            screenVisible: defaultScreen
        ))
        guard case .moveAndResize(let target) = first else {
            return XCTFail("Expected moveAndResize")
        }

        // Chrome snaps PiP larger by 24pt in width
        let snapped = DockRect(x: target.x, y: target.y, width: target.width + 24, height: target.height + 13.5)
        engine.recordAppliedFrame(snapped)
        XCTAssertTrue(engine.positionOnlyMode)

        // Next evaluation at same AGY frame must NOT oscillate
        let settled = engine.evaluate(DockInput(
            dockEnabled: true,
            accessibilityTrusted: true,
            pipActive: true,
            aspectRatio: 16.0 / 9.0,
            agyFrame: defaultAgy,
            paneLayout: defaultPane,
            screenVisible: defaultScreen,
            currentPipFrame: snapped
        ))
        XCTAssertEqual(settled, .none)
        XCTAssertEqual(engine.status, .docked)

        // When AGY moves, engine emits moveOnly (never moveAndResize)
        let shiftedAgy = DockRect(x: 150, y: 70, width: 1200, height: 800)
        let follow = engine.evaluate(DockInput(
            dockEnabled: true,
            accessibilityTrusted: true,
            pipActive: true,
            aspectRatio: 16.0 / 9.0,
            agyFrame: shiftedAgy,
            paneLayout: defaultPane,
            screenVisible: defaultScreen,
            currentPipFrame: snapped
        ))
        guard case .moveOnly(let x, let y) = follow else {
            return XCTFail("Expected moveOnly after snap-back, got \(follow)")
        }
        XCTAssertEqual(x, target.x + 50, accuracy: 0.01)
        XCTAssertEqual(y, target.y + 20, accuracy: 0.01)
    }

    func testClampsTargetRectInsideScreenVisibleBounds() {
        var engine = DockLayoutEngine()
        let offscreenAgy = DockRect(x: 600, y: 820, width: 1200, height: 800)
        let action = engine.evaluate(DockInput(
            dockEnabled: true,
            accessibilityTrusted: true,
            pipActive: true,
            aspectRatio: 16.0 / 9.0,
            agyFrame: offscreenAgy,
            paneLayout: defaultPane,
            screenVisible: defaultScreen
        ))

        guard case .moveAndResize(let rect) = action else {
            return XCTFail("Expected moveAndResize")
        }
        XCTAssertLessThanOrEqual(rect.x + rect.width, defaultScreen.x + defaultScreen.width + 0.01)
        XCTAssertGreaterThanOrEqual(rect.x, defaultScreen.x - 0.01)
        XCTAssertLessThanOrEqual(rect.y + rect.height, defaultScreen.y + defaultScreen.height + 0.01)
        XCTAssertGreaterThanOrEqual(rect.y, defaultScreen.y - 0.01)
    }
}
