import XCTest
@testable import DuetSubOverlayCore

final class OverlayViewModelTests: XCTestCase {
    func testDiagnosticsCueProgressFollowsPlaybackAndClearsInGaps() {
        let model = OverlayViewModel()
        model.setConnectionState(.waitingForTab)
        model.receive(.sessionSnapshot(fixtureSnapshot), nowPerfMs: 0, nowEpochMs: 10000)
        XCTAssertNil(model.diagnostics(at: 0).cueProgress)

        model.receive(.playbackTick(fixtureTick(time: 1000)), nowPerfMs: 0, nowEpochMs: 10000)
        XCTAssertEqual(model.diagnostics(at: 0).cueProgress, 0.0)
        XCTAssertEqual(model.diagnostics(at: 1250).cueProgress, 0.5)
        XCTAssertNil(model.diagnostics(at: 2500).cueProgress)
    }

    func testCueProgressClampsAndRejectsInvalidIntervals() {
        let line = fixtureLines[0]
        XCTAssertEqual(OverlayViewModel.cueProgress(for: line, at: 500), 0.0)
        XCTAssertEqual(OverlayViewModel.cueProgress(for: line, at: 3600), 1.0)
        let empty = PairedSubtitleLine(id: "empty", startMs: 1000, endMs: 1000,
                                       topText: "", bottomText: "", machineTranslated: false)
        XCTAssertNil(OverlayViewModel.cueProgress(for: empty, at: 1000))
    }

    func testDiagnosticsSiteLabelFollowsTheActiveSnapshot() {
        let model = OverlayViewModel()
        XCTAssertNil(model.diagnostics(at: 0).siteLabel)
        model.setConnectionState(.waitingForTab)
        let labels: [(SiteID, String)] = [
            (.youtube, "YouTube"), (.netflix, "Netflix"), (.max, "Max"),
            (.disneyplus, "Disney+"), (.primevideo, "Prime Video")
        ]
        for (site, label) in labels {
            let snapshot = SessionSnapshot(tabId: 12, siteId: site, title: "Show 12", episodeKey: "ep-12",
                                           generation: generation, topLang: "en", bottomLang: "zh-Hans",
                                           lines: fixtureLines)
            model.receive(.sessionSnapshot(snapshot), nowPerfMs: 0, nowEpochMs: 10000)
            XCTAssertEqual(model.diagnostics(at: 0).siteLabel, label)
        }
        model.receive(.tabClosed(12), nowPerfMs: 0, nowEpochMs: 10000)
        XCTAssertNil(model.diagnostics(at: 0).siteLabel)
    }

    func testStateSyncAndStaleMessages() throws {
        let model = OverlayViewModel()
        XCTAssertEqual(model.state, .waitingForServer)
        model.setConnectionState(.connecting)
        XCTAssertEqual(model.state, .connecting)
        model.setConnectionState(.waitingForTab)
        XCTAssertEqual(model.state, .waitingForTab)
        model.receive(.sessionSnapshot(fixtureSnapshot), nowPerfMs: 0, nowEpochMs: 10000)
        XCTAssertEqual(model.state, .active)
        model.receive(.playbackTick(fixtureTick()), nowPerfMs: 0, nowEpochMs: 10000)
        XCTAssertEqual(model.diagnostics(at: 0).activeLine?.topText, "Hello world")
        let advanced = CompanionGeneration(contentGeneration: 1, selectionGeneration: 0, clockGeneration: 1)
        model.receive(.playbackTick(fixtureTick(time: 3500, paused: true, generation: advanced)), nowPerfMs: 1, nowEpochMs: 10000)
        model.receive(.playbackTick(fixtureTick()), nowPerfMs: 2, nowEpochMs: 10000)
        XCTAssertNil(model.diagnostics(at: 2).activeLine)
        XCTAssertEqual(model.diagnostics(at: 2).nextLine?.topText, "Second cue")
        model.receive(.tabList(TabList(tabs: [], activeTabId: nil, pinnedTabId: nil)), nowPerfMs: 3, nowEpochMs: 10000)
        XCTAssertEqual(model.state, .waitingForTab)
        XCTAssertNil(model.makeCommand(.togglePlay))
        model.setConnectionState(.waitingForServer)
        XCTAssertNil(model.diagnostics(at: 4).activeLine)
    }

    func testDisplayModesAndGuardedCommands() throws {
        let model = OverlayViewModel()
        model.setConnectionState(.waitingForTab)
        model.receive(.sessionSnapshot(fixtureSnapshot), nowPerfMs: 0, nowEpochMs: 10000)
        XCTAssertEqual(model.displayMode.label, "双语")
        model.cycleDisplayMode()
        XCTAssertEqual(model.displayMode, .originalOnly)
        model.cycleDisplayMode()
        XCTAssertEqual(model.displayMode.label, "仅译文")
        model.cycleDisplayMode()
        XCTAssertEqual(model.displayMode, .bilingual)
        model.isLocked = true
        XCTAssertTrue(model.diagnostics(at: 0).isLocked)
        let command = try XCTUnwrap(model.makeCommand(.seekRelative(-5000)))
        XCTAssertEqual(command.action, .seekRelative(-5000))
        XCTAssertEqual(command.targetTabId, 12)
        XCTAssertEqual(command.expectedEpisodeKey, "ep-12")
        XCTAssertEqual(command.expectedContentGeneration, 1)
        XCTAssertEqual(model.makeCommand(.togglePlay)?.expectedEpisodeKey, "ep-12")
        let focus = try XCTUnwrap(model.makeCommand(.focusTab(nil)))
        XCTAssertEqual(focus.targetTabId, 12)
        XCTAssertNil(focus.expectedEpisodeKey)
        XCTAssertNotEqual(command.cmdId, focus.cmdId)
    }

    func testNewEpisodeTickWaitsForMatchingSnapshotAndRetainsItsClock() {
        let model = OverlayViewModel()
        model.setConnectionState(.waitingForTab)
        model.receive(.sessionSnapshot(fixtureSnapshot), nowPerfMs: 0, nowEpochMs: 10000)
        model.receive(.playbackTick(fixtureTick()), nowPerfMs: 0, nowEpochMs: 10000)
        let newGeneration = CompanionGeneration(contentGeneration: 2, selectionGeneration: 0, clockGeneration: 0)
        let earlyClock = CompanionGeneration(contentGeneration: 2, selectionGeneration: 0, clockGeneration: 1)
        model.receive(.playbackTick(fixtureTick(time: 4200, paused: true, generation: earlyClock)),
                      nowPerfMs: 100, nowEpochMs: 10000)
        XCTAssertNil(model.diagnostics(at: 100).activeLine)
        XCTAssertNil(model.makeCommand(.togglePlay))
        let next = SessionSnapshot(tabId: 12, siteId: .youtube, title: "Next episode", episodeKey: "ep-13",
                                   generation: newGeneration, topLang: "en", bottomLang: "zh-Hans", lines: fixtureLines)
        model.receive(.sessionSnapshot(next), nowPerfMs: 200, nowEpochMs: 10000)
        XCTAssertEqual(model.diagnostics(at: 300).activeLine?.topText, "Second cue")
        XCTAssertEqual(model.diagnostics(at: 300).timeMs, 4200)
        XCTAssertEqual(model.makeCommand(.togglePlay)?.expectedContentGeneration, 2)
    }

    func testSnapshotWithNewClockGenerationWaitsForSeekTick() {
        let model = OverlayViewModel()
        model.setConnectionState(.waitingForTab)
        model.receive(.sessionSnapshot(fixtureSnapshot), nowPerfMs: 0, nowEpochMs: 10000)
        model.receive(.playbackTick(fixtureTick()), nowPerfMs: 0, nowEpochMs: 10000)
        let seek = CompanionGeneration(contentGeneration: 1, selectionGeneration: 0, clockGeneration: 1)
        let next = SessionSnapshot(tabId: 12, siteId: .youtube, title: "Show 12", episodeKey: "ep-12",
                                   generation: seek, topLang: "en", bottomLang: "zh-Hans", lines: fixtureLines)
        model.receive(.sessionSnapshot(next), nowPerfMs: 100, nowEpochMs: 10000)
        XCTAssertNil(model.diagnostics(at: 150).activeLine)
        XCTAssertEqual(model.diagnostics(at: 150).generation, seek)
        model.receive(.playbackTick(fixtureTick(time: 4000, generation: seek)), nowPerfMs: 200, nowEpochMs: 10000)
        XCTAssertEqual(model.diagnostics(at: 200).activeLine?.topText, "Second cue")
    }
}
