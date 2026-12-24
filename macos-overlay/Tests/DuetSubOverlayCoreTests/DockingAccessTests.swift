import XCTest
@testable import DuetSubOverlayCore

final class DockingAccessTests: XCTestCase {
    func testScopedPairsAndExistingGrants() {
        var allowed: Set<String> = ["com.google.Chrome", "com.openai.codex"]
        let access = DockingAccess { ids, prompt in
            XCTAssertFalse(prompt)
            return Set(ids).isSubset(of: allowed)
        }
        XCTAssertTrue(access.allowed(for: nil))
        XCTAssertTrue(access.allowed(for: .codex))
        XCTAssertFalse(access.allowed(for: .antigravity))
        allowed.insert("com.google.antigravity")
        XCTAssertTrue(access.allowed(for: .antigravity))
        allowed.remove("com.google.Chrome")
        XCTAssertFalse(access.allowed(for: .codex))
        XCTAssertFalse(access.allowed(for: .antigravity))
    }

    func testPromptOnlyOnExplicitForegroundAttemptAndNeverReplay() {
        var requests = [[String]]()
        var granted = false
        var access = DockingAccess { ids, prompt in
            if prompt { requests.append(ids) }
            return granted || prompt
        }
        XCTAssertFalse(access.capture(for: .codex, foreground: "com.google.antigravity"))
        XCTAssertTrue(requests.isEmpty)
        for _ in 0..<3 {
            XCTAssertFalse(access.capture(for: .codex, foreground: "com.openai.codex"))
        }
        XCTAssertEqual(requests, [["com.google.Chrome", "com.openai.codex"]])
        granted = true
        XCTAssertTrue(access.capture(for: .codex, foreground: "com.openai.codex"))
        XCTAssertTrue(access.capture(for: .antigravity, foreground: "com.google.antigravity"))
        XCTAssertEqual(requests.count, 1)
        granted = false
        XCTAssertFalse(access.capture(for: .antigravity, foreground: "com.google.antigravity"))
        XCTAssertEqual(requests.last, ["com.google.Chrome", "com.google.antigravity"])
    }
}
