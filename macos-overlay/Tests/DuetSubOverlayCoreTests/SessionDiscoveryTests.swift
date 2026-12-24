import Foundation
import XCTest
@testable import DuetSubOverlayCore

final class SessionDiscoveryTests: XCTestCase {
    private func record(port: Int = 47821, token: String = "test+token&value", host: String = "127.0.0.1", version: Int = 1) -> SessionRecord {
        SessionRecord(version: version, host: host, port: port, pid: 42, sessionToken: token, desktopTokens: nil,
                      wsUrl: "ws://ignored.invalid/ws", startedAtEpochMs: 10000)
    }

    func testValidationAndLoopbackURL() throws {
        let valid = record()
        let url = try XCTUnwrap(valid.webSocketURL)
        XCTAssertEqual(url.absoluteString, "ws://127.0.0.1:47821/ws?role=pane&token=test%2Btoken%26value")
        for invalid in [record(port: 0), record(port: 65536), record(token: "  "),
                        record(host: "localhost"), record(version: 2)] {
            XCTAssertNil(invalid.webSocketURL)
        }
        XCTAssertEqual(SessionDiscovery.defaultPath(env: ["DUETSUB_SESSION_FILE": " /tmp/a.json "], home: "/home/me"), "/tmp/a.json")
        XCTAssertEqual(SessionDiscovery.defaultPath(env: [:], home: "/home/me"), "/home/me/.cache/duetsub-companion/session.json")
    }

    func testAtomicReplacementMissingAndMalformedFile() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let file = dir.appendingPathComponent("session.json")
        XCTAssertNil(SessionDiscovery.read(file))
        let first = expectation(description: "first session")
        let second = expectation(description: "replacement session")
        let invalid = expectation(description: "invalid session")
        let restored = expectation(description: "restored session")
        let missing = expectation(description: "missing session")
        var observedFirst = false
        var observedSecond = false
        var observedInvalid = false
        let watcher = SessionFileWatcher(file: file) { session in
            if session?.sessionToken == "first" {
                if observedFirst { restored.fulfill() } else {
                    observedFirst = true
                    first.fulfill()
                }
            } else if session?.sessionToken == "second" {
                observedSecond = true
                second.fulfill()
            } else if session == nil, observedSecond, !observedInvalid {
                observedInvalid = true
                invalid.fulfill()
            } else if session == nil, observedInvalid, observedFirst {
                missing.fulfill()
            }
        }
        watcher.start()
        defer { watcher.stop() }
        try JSONEncoder().encode(record(token: "first")).write(to: file, options: .atomic)
        wait(for: [first], timeout: 3)
        try JSONEncoder().encode(record(port: 47822, token: "second")).write(to: file, options: .atomic)
        wait(for: [second], timeout: 3)
        try Data("bad json".utf8).write(to: file, options: .atomic)
        wait(for: [invalid], timeout: 3)
        XCTAssertNil(SessionDiscovery.read(file))
        try JSONEncoder().encode(record(token: "first")).write(to: file, options: .atomic)
        wait(for: [restored], timeout: 3)
        try FileManager.default.removeItem(at: file)
        XCTAssertNil(SessionDiscovery.read(file))
        wait(for: [missing], timeout: 3)
    }

    func testPollingFindsSessionWhenParentDidNotExistAtStartup() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: dir) }
        let file = dir.appendingPathComponent("session.json")
        let missing = expectation(description: "missing parent")
        let found = expectation(description: "found via polling")
        let watcher = SessionFileWatcher(file: file) { session in
            if session == nil { missing.fulfill() } else { found.fulfill() }
        }
        watcher.start()
        defer { watcher.stop() }
        wait(for: [missing], timeout: 1)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        try JSONEncoder().encode(record()).write(to: file, options: .atomic)
        wait(for: [found], timeout: 3)
    }
}
