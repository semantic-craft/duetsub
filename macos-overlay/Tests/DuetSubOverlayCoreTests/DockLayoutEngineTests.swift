import XCTest
@testable import DuetSubOverlayCore

final class DockLayoutEngineTests: XCTestCase {
    private let screen = DockScreenBounds(x: 0, y: 25, width: 1512, height: 900)
    private let window = DockRect(x: 100, y: 50, width: 1200, height: 800)
    private let slot = DockRect(x: 160, y: 150, width: 336, height: 189)
    private var region: DockRegion { DockRegion(window: window, slot: slot, screen: screen)! }

    func testChromeLiveCaptionAndPiPOnDifferentDisplays() {
        let pip = ChromeFloat(frame: DockRect(x: 1525, y: 155, width: 373, height: 210),
                              title: "Picture in Picture")
        let caption = ChromeFloat(frame: DockRect(x: -1065, y: 736, width: 548, height: 252),
                                  title: "Live Caption")
        let unknown = ChromeFloat(frame: window, title: nil)
        XCTAssertEqual(ChromeFloat.video(in: [caption, pip])?.frame, pip.frame)
        XCTAssertEqual(ChromeFloat.video(in: [pip, caption])?.frame, pip.frame)
        XCTAssertNil(ChromeFloat.video(in: [caption]))
        XCTAssertNil(ChromeFloat.video(in: [unknown, unknown]))
        XCTAssertNil(ChromeFloat.video(in: [pip, pip]))
        XCTAssertEqual(ChromeFloat.video(in: [unknown, pip])?.frame, pip.frame)
        XCTAssertEqual(ChromeFloat.video(in: [unknown])?.frame, window)
    }

    func testLocalizedChromeCaptionCannotBecomeTheVideoTarget() {
        for (label, video) in [("自動字幕起こし", "ピクチャー イン ピクチャー"), ("실시간 자막", "화면 속 화면")] {
            let caption = ChromeFloat(frame: window, title: label)
            let pip = ChromeFloat(frame: slot, title: video)
            XCTAssertNil(ChromeFloat.video(in: [caption]))
            XCTAssertEqual(ChromeFloat.video(in: [caption, ChromeFloat(frame: slot, title: nil)])?.frame, slot)
            XCTAssertEqual(ChromeFloat.video(in: [ChromeFloat(frame: window, title: nil), pip])?.frame, slot)
        }
    }

    func testFitsActualSlotWithoutRightEdgeOrScaleAssumptions() throws {
        XCTAssertEqual(region.target(nil), slot)
        let secondary = DockScreenBounds(x: -1280, y: -245, width: 1280, height: 720)
        let left = DockRect(x: -1320, y: -260, width: 800, height: 700)
        let leftSlot = DockRect(x: -1310, y: -255, width: 350, height: 190)
        let moved = try XCTUnwrap(DockRegion(window: left, slot: leftSlot, screen: secondary))
        XCTAssertEqual(moved.target(nil), DockRect(x: -1280, y: -245, width: 320, height: 180))
        XCTAssertNil(DockRegion(window: window, slot: leftSlot, screen: screen))
        XCTAssertNil(DockRegion(window: window, slot: DockRect(x: 110, y: 720, width: 350, height: 180), screen: screen))
        XCTAssertNil(DockRegion(window: window, slot: DockRect(x: 100, y: 80, width: 263, height: 189), screen: screen))
        XCTAssertEqual(region.target(2.39)?.height, 160)
        XCTAssertNil(region.target(.nan))
    }

    func testMissingWindowPermissionsAndHiddenView() {
        var engine = DockLayoutEngine()
        XCTAssertEqual(engine.evaluate(enabled: true, trusted: false, pipActive: true, region: region,
                                       current: slot, aspectRatio: nil), .none)
        XCTAssertEqual(engine.status, .unavailable)
        XCTAssertEqual(engine.evaluate(enabled: true, trusted: true, pipActive: true, region: nil,
                                       current: slot, aspectRatio: nil), .none)
        XCTAssertEqual(engine.status, .suspended)
        XCTAssertEqual(engine.evaluate(enabled: false, trusted: true, pipActive: true, region: region,
                                       current: slot, aspectRatio: nil), .none)
        XCTAssertEqual(engine.status, .disabled)
    }

    func testManualDragSurvivesResizeUntilExplicitRedockOrExit() {
        var engine = DockLayoutEngine()
        var current = slot
        current.x += 3
        XCTAssertEqual(engine.evaluate(enabled: true, trusted: true, pipActive: true, region: region,
                                       current: current, aspectRatio: nil), .none)
        current.x += 30
        XCTAssertEqual(engine.evaluate(enabled: true, trusted: true, pipActive: true, region: region,
                                       current: current, aspectRatio: nil), .none)
        XCTAssertEqual(engine.status, .undocked)
        var shifted = slot
        shifted.x += 50
        let moved = DockRegion(window: window, slot: shifted, screen: screen)
        XCTAssertEqual(engine.evaluate(enabled: true, trusted: true, pipActive: true, region: moved,
                                       current: current, aspectRatio: nil), .none)
        engine.resetSession()
        XCTAssertEqual(engine.evaluate(enabled: true, trusted: true, pipActive: true, region: moved,
                                       current: current, aspectRatio: nil), .moveAndResize(shifted))
        _ = engine.evaluate(enabled: true, trusted: true, pipActive: false, region: moved,
                            current: nil, aspectRatio: nil)
        XCTAssertEqual(engine.status, .waitingForPip)
        XCTAssertNil(engine.lastWrittenFrame)
    }

    func testSizeSnapAvoidsOscillationAndRejectsOversizedFrame() {
        var engine = DockLayoutEngine()
        _ = engine.evaluate(enabled: true, trusted: true, pipActive: true, region: region,
                            current: window, aspectRatio: nil)
        let snapped = DockRect(x: slot.x, y: slot.y, width: 310, height: 175)
        engine.recordAppliedFrame(snapped)
        XCTAssertEqual(engine.evaluate(enabled: true, trusted: true, pipActive: true, region: region,
                                       current: snapped, aspectRatio: nil), .moveOnly(x: slot.x + 13, y: slot.y))
        engine.recordAppliedFrame(window)
        XCTAssertEqual(engine.evaluate(enabled: true, trusted: true, pipActive: true, region: region,
                                       current: window, aspectRatio: nil), .none)
        XCTAssertEqual(engine.status, .suspended)
    }

    func testFocusRequiresMatchingSwitchAndOnlyReturnsOnce() {
        for (claim, tab, pid, time, allowed) in [(1, 2, 3, 11, true), (2, 2, 3, 11, false),
                                                (1, 8, 3, 11, false), (1, 2, 4, 11, false),
                                                (1, 2, 3, 25, false)] {
            var focus = DockFocus(claim: 1, tab: 2, browser: 3, now: 10)
            focus.activate(pid: 3)
            XCTAssertEqual(focus.consume(claim: claim, tab: tab, frontmost: Int32(pid), now: Double(time)), allowed)
            XCTAssertFalse(focus.consume(claim: 1, tab: 2, frontmost: 3, now: 12))
        }
        var focus = DockFocus(claim: 1, tab: 2, browser: 3, now: 10)
        focus.activate(pid: 3)
        focus.activate(pid: 4)
        focus.activate(pid: 3)
        XCTAssertFalse(focus.consume(claim: 1, tab: 2, frontmost: 3, now: 12))
    }
}
