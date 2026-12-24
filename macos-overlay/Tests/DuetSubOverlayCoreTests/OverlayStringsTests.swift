import XCTest
@testable import DuetSubOverlayCore

final class OverlayStringsTests: XCTestCase {
    func testOnlyTheFirstPreferredLanguageSelectsTheOverlay() {
        XCTAssertEqual(OverlayStrings(preferredLanguages: ["ja-JP", "ko"]), .japanese)
        XCTAssertEqual(OverlayStrings(preferredLanguages: ["ko_KR", "ja"]), .korean)
        XCTAssertEqual(OverlayStrings(preferredLanguages: ["ja"]), .japanese)
        XCTAssertEqual(OverlayStrings(preferredLanguages: ["ko"]), .korean)
        XCTAssertEqual(OverlayStrings(preferredLanguages: ["en-US", "ja"]), .chinese)
        XCTAssertEqual(OverlayStrings(preferredLanguages: ["zh-Hant", "ko"]), .chinese)
        XCTAssertEqual(OverlayStrings(preferredLanguages: []), .chinese)
    }

    func testDockPermissionMenuAndStatusLabels() {
        let japanese = OverlayStrings.japanese
        let korean = OverlayStrings.korean
        XCTAssertEqual(japanese.dockSettings, "吸着の権限設定を開く…")
        XCTAssertEqual(korean.dockSettings, "자동 배치 권한 설정 열기…")
        XCTAssertEqual(OverlayStrings.chinese.dockSettings, "打开吸附权限设置…")
        XCTAssertEqual(japanese.label(for: .active), "接続済み")
        XCTAssertEqual(korean.label(for: .active), "연결됨")
        XCTAssertEqual(OverlayState.connecting.label, OverlayStrings.current.label(for: .connecting))
    }

    func testDisplayModeLabelsRemainSeparateFromAccessibilityValues() {
        let modes = DisplayMode.allCases
        XCTAssertEqual(modes.map { OverlayStrings.japanese.label(for: $0) }, ["2言語", "上段のみ", "下段のみ"])
        XCTAssertEqual(modes.map { OverlayStrings.korean.label(for: $0) }, ["두 언어", "위쪽만", "아래쪽만"])
        XCTAssertEqual(modes.map { OverlayStrings.chinese.label(for: $0) }, ["双语", "仅原文", "仅译文"])
        XCTAssertEqual(modes.map(OverlayAccessibilityValue.displayMode), ["bilingual", "top-only", "bottom-only"])
    }
}
