import Foundation
import XCTest
@testable import DuetSubOverlayCore

let generation = CompanionGeneration(contentGeneration: 1, selectionGeneration: 0, clockGeneration: 0)
let fixtureLines = [
    PairedSubtitleLine(id: "line-0-1000-3500", startMs: 1000, endMs: 3500,
                       topText: "Hello world", bottomText: "你好世界", machineTranslated: false),
    PairedSubtitleLine(id: "line-1-4000-7000", startMs: 4000, endMs: 7000,
                       topText: "Second cue", bottomText: "第二句台词", machineTranslated: true)
]
let fixtureSnapshot = SessionSnapshot(tabId: 12, siteId: .youtube, title: "Show 12",
                                      episodeKey: "ep-12", generation: generation,
                                      topLang: "en", bottomLang: "zh-Hans", lines: fixtureLines)

func fixtureTick(time: Double = 1500, paused: Bool = false, rate: Double = 1,
                 generation: CompanionGeneration = generation, tabId: Int = 12,
                 pip: PipState? = nil) -> PlaybackTick {
    PlaybackTick(tabId: tabId, generation: generation, timeMs: time, paused: paused,
                 playbackRate: rate, sentAtEpochMs: 10000, pip: pip)
}

final class CompanionProtocolTests: XCTestCase {
    func testScopedDockProtocol() throws {
        let marker = "DuetSub-0123456789abcdef0123456789abcdef"
        for kind in ["request", "capture", "accepted", "commit", "renew", "release", "lost", "rejected", "arm", "restore"] {
            var message: [String: Any] = ["kind": kind, "marker": marker]
            if kind != "request" { message["claim"] = 1 }
            if kind == "capture" { message["host"] = "codex" }
            if kind == "rejected" || kind == "lost" { message["reason"] = "slot" }
            if kind == "arm" || kind == "restore" {
                message["browserPid"] = 12
                message["tabId"] = 4
            }
            let raw: [String: Any] = ["version": 1, "type": "overlay-control", "docking": message]
            let decoded = try JSONDecoder().decode(CompanionMessage.self, from: JSONSerialization.data(withJSONObject: raw))
            XCTAssertEqual(try JSONSerialization.jsonObject(with: JSONEncoder().encode(decoded)) as? NSDictionary,
                           raw as NSDictionary)
        }
        let invalid = #"{"version":1,"type":"overlay-control","docking":{"kind":"capture","claim":0,"marker":"forged"}}"#
        XCTAssertThrowsError(try JSONDecoder().decode(CompanionMessage.self, from: Data(invalid.utf8)))
    }

    func testTypeScriptSnapshotFixture() throws {
        let json = """
        {"version":1,"type":"session-snapshot","tabId":12,"siteId":"youtube","title":"Show 12",
        "episodeKey":"ep-12","generation":{"contentGeneration":1,"selectionGeneration":0,"clockGeneration":0},
        "topLang":"en","bottomLang":"zh-Hans","lines":[
        {"id":"line-0-1000-3500","startMs":1000,"endMs":3500,"topText":"Hello world","bottomText":"你好世界","machineTranslated":false},
        {"id":"line-1-4000-7000","startMs":4000,"endMs":7000,"topText":"Second cue","bottomText":"第二句台词","machineTranslated":true}],
        "futureField":"ignored"}
        """
        let decoded = try JSONDecoder().decode(CompanionMessage.self, from: Data(json.utf8))
        XCTAssertEqual(decoded, .sessionSnapshot(fixtureSnapshot))
        XCTAssertEqual(try JSONDecoder().decode(CompanionMessage.self, from: JSONEncoder().encode(decoded)), decoded)
    }

    func testWireRoundTripsPreserveRequiredNullsAndActions() throws {
        let fixtures = [
            #"{"version":1,"type":"playback-tick","tabId":12,"generation":{"contentGeneration":1,"selectionGeneration":0,"clockGeneration":0},"timeMs":1500.5,"paused":false,"playbackRate":1.25,"sentAtEpochMs":10000}"#,
            #"{"version":1,"type":"playback-tick","tabId":12,"generation":{"contentGeneration":1,"selectionGeneration":0,"clockGeneration":0},"timeMs":1500.5,"paused":false,"playbackRate":1.25,"sentAtEpochMs":10000,"pip":{"active":true,"aspectRatio":1.75}}"#,
            #"{"version":1,"type":"pane-layout","dockSlotVisible":true,"dockEnabled":true,"paneWidth":360,"slotTopOffset":48,"slotInsetX":12}"#,
            #"{"version":1,"type":"overlay-control","visible":false,"dockEnabled":true,"redock":true,"browserPid":4242}"#,
            #"{"version":1,"type":"overlay-control","dockStatus":"waiting-for-pip","overlayVisible":true}"#,
            #"{"version":1,"type":"overlay-control","dockStatus":"docked","overlayVisible":true,"displayMode":"bilingual","locked":false}"#,
            #"{"version":1,"type":"overlay-control","displayMode":"top-only","locked":true}"#,
            #"{"version":1,"type":"overlay-control","displayMode":"bottom-only","locked":false}"#,
            #"{"version":1,"type":"tab-list","tabs":[{"tabId":12,"siteId":"youtube","title":"Show 12","episodeKey":"ep-12","playing":true,"hasSubtitles":true}],"activeTabId":12,"pinnedTabId":null}"#,
            #"{"version":1,"type":"tab-closed","tabId":12}"#,
            #"{"version":1,"type":"command-ack","cmdId":"a","ok":false,"error":"stale-episode","handledAtEpochMs":10000}"#,
            #"{"version":1,"type":"command-ack","cmdId":"b","ok":true,"appliedTimeMs":2000,"paused":true,"browserHint":"Chrome","handledAtEpochMs":10000}"#,
            #"{"version":1,"type":"ping","sentAtEpochMs":10000}"#,
            #"{"version":1,"type":"pong","sentAtEpochMs":10000}"#,
            #"{"version":1,"type":"request-sync"}"#,
            #"{"version":1,"type":"companion-command","cmdId":"a","action":"toggle-play","targetTabId":12,"expectedEpisodeKey":"ep-12","expectedContentGeneration":1}"#,
            #"{"version":1,"type":"companion-command","cmdId":"b","action":"seek-relative","deltaMs":-5000}"#,
            #"{"version":1,"type":"companion-command","cmdId":"c","action":"seek-to","timeMs":42}"#,
            #"{"version":1,"type":"companion-command","cmdId":"d","action":"pin-tab","tabId":null}"#,
            #"{"version":1,"type":"companion-command","cmdId":"e","action":"focus-tab","tabId":12}"#,
            #"{"version":1,"type":"companion-command","cmdId":"f","action":"focus-tab"}"#,
            #"{"version":1,"type":"companion-command","cmdId":"g","action":"exit-pip","targetTabId":12}"#,
            #"{"version":1,"type":"companion-command","cmdId":"h","action":"prompt-pip","targetTabId":12}"#
        ]
        for fixture in fixtures {
            let data = Data(fixture.utf8)
            let message = try JSONDecoder().decode(CompanionMessage.self, from: data)
            let encoded = try JSONEncoder().encode(message)
            XCTAssertEqual(try JSONSerialization.jsonObject(with: encoded) as? NSDictionary,
                           try JSONSerialization.jsonObject(with: data) as? NSDictionary, fixture)
        }
        XCTAssertThrowsError(try JSONDecoder().decode(CompanionMessage.self, from: Data(#"{"version":2,"type":"request-sync"}"#.utf8)))
    }

    func testOverlayControlDisplayModeAndLockedBackwardCompatibility() throws {
        let legacyJSON = #"{"version":1,"type":"overlay-control","visible":true,"dockEnabled":false}"#
        let legacy = try JSONDecoder().decode(CompanionMessage.self, from: Data(legacyJSON.utf8))
        XCTAssertEqual(
            legacy,
            .overlayControl(OverlayControl(visible: true, dockEnabled: false, displayMode: nil, locked: nil))
        )

        let unknownModeJSON = #"{"version":1,"type":"overlay-control","visible":true,"displayMode":"future-mode","locked":true}"#
        let unknownMode = try JSONDecoder().decode(CompanionMessage.self, from: Data(unknownModeJSON.utf8))
        XCTAssertEqual(
            unknownMode,
            .overlayControl(OverlayControl(visible: true, displayMode: nil, locked: true))
        )

        let invalidModeTypeJSON = #"{"version":1,"type":"overlay-control","displayMode":123}"#
        XCTAssertThrowsError(try JSONDecoder().decode(CompanionMessage.self, from: Data(invalidModeTypeJSON.utf8)))
    }
}
