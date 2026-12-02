import XCTest
@testable import DuetSubOverlayCore

final class SubtitleClockTests: XCTestCase {
    func testDeadbandAndTransitCap() {
        var clock = SubtitleClock()
        clock.reconcile(fixtureTick(), nowPerfMs: 0, nowEpochMs: 11000)
        XCTAssertEqual(clock.estimate(at: 100), 2100)
        clock.reconcile(fixtureTick(time: 2130), nowPerfMs: 100)
        XCTAssertEqual(clock.estimate(at: 100), 2100)
    }

    func testNegativeDriftDoesNotReverseSlowPlayback() {
        var clock = SubtitleClock()
        clock.reconcile(fixtureTick(time: 2000, rate: 0.5), nowPerfMs: 0)
        clock.reconcile(fixtureTick(time: 1900, rate: 0.5), nowPerfMs: 100)
        XCTAssertEqual(clock.estimate(at: 100), 2050)
        XCTAssertEqual(clock.estimate(at: 400), 2125, accuracy: 0.001)
        XCTAssertEqual(clock.estimate(at: 700), 2200, accuracy: 0.001)
    }

    func testPauseAndSeekSnap() {
        var clock = SubtitleClock()
        clock.reconcile(fixtureTick(), nowPerfMs: 0)
        clock.reconcile(fixtureTick(time: 1650, paused: true), nowPerfMs: 100, nowEpochMs: 10400)
        XCTAssertEqual(clock.estimate(at: 2000), 1650)
        let seek = CompanionGeneration(contentGeneration: 1, selectionGeneration: 0, clockGeneration: 1)
        clock.reconcile(fixtureTick(time: 100, paused: true, generation: seek), nowPerfMs: 2000)
        XCTAssertEqual(clock.estimate(at: 5000), 100)
    }

    func testCursorGapsAndOverlaps() {
        XCTAssertEqual(locateLyricsCursor(lines: fixtureLines, atMs: 0).nextIndex, 0)
        XCTAssertEqual(locateLyricsCursor(lines: fixtureLines, atMs: 1000).activeIndex, 0)
        let gap = locateLyricsCursor(lines: fixtureLines, atMs: 3500)
        XCTAssertNil(gap.activeIndex)
        XCTAssertEqual(gap.nextIndex, 1)
        XCTAssertNil(locateLyricsCursor(lines: fixtureLines, atMs: 7000).nextIndex)
        let overlapping = [
            PairedSubtitleLine(id: "long", startMs: 0, endMs: 6000, topText: "a", bottomText: "", machineTranslated: false),
            fixtureLines[0]
        ]
        XCTAssertEqual(locateLyricsCursor(lines: overlapping, atMs: 4000).activeIndex, 0)
    }
}
