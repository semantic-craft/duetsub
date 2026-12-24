import Foundation

/// The standalone app ships as a single binary. Resolve the preferred language once,
/// keeping translated labels separate from protocol and accessibility values.
package enum OverlayStrings: Sendable {
    case chinese, japanese, korean

    package static let current = OverlayStrings(preferredLanguages: Locale.preferredLanguages)

    init(preferredLanguages: [String]) {
        let first = preferredLanguages.first.map { Locale(identifier: $0) }
        switch first?.language.languageCode?.identifier {
        case "ja": self = .japanese
        case "ko": self = .korean
        default: self = .chinese
        }
    }

    private func text(_ fallback: String, ja: String, ko: String) -> String {
        switch self {
        case .chinese: return fallback
        case .japanese: return ja
        case .korean: return ko
        }
    }

    func label(for state: OverlayState) -> String {
        switch state {
        case .waitingForServer:
            return text("等待 DuetSub 伴侣服务", ja: "DuetSub の起動待ち", ko: "DuetSub 연결 대기 중")
        case .connecting:
            return text("正在连接伴侣服务…", ja: "DuetSub に接続中…", ko: "DuetSub 연결 중…")
        case .waitingForTab:
            return text("等待浏览器播放", ja: "ブラウザの再生待ち", ko: "브라우저 재생 대기 중")
        case .active:
            return text("已连接", ja: "接続済み", ko: "연결됨")
        }
    }

    func label(for mode: DisplayMode) -> String {
        switch mode {
        case .bilingual: return text("双语", ja: "2言語", ko: "두 언어")
        case .originalOnly: return text("仅原文", ja: "上段のみ", ko: "위쪽만")
        case .translationOnly: return text("仅译文", ja: "下段のみ", ko: "아래쪽만")
        }
    }

    // Menu bar and context menus
    package var lockMenu: String { text("点穿锁定 (⌃⌥L)", ja: "クリックを透過 (⌃⌥L)", ko: "클릭 통과 (⌃⌥L)") }
    package var unlockMenu: String { text("解除点穿锁定 (⌃⌥L)", ja: "クリック透過を解除 (⌃⌥L)", ko: "클릭 통과 해제 (⌃⌥L)") }
    package var allowDock: String { text("允许吸附到当前面板", ja: "現在のパネルへの吸着を許可", ko: "현재 패널에 자동 배치 허용") }
    package var pipCaptions: String { text("画中画内字幕", ja: "PiP 内の字幕", ko: "PIP 자막") }
    package var hideMenu: String { text("隐藏字幕条 (⌃⌥D)", ja: "字幕バーを隠す (⌃⌥D)", ko: "자막 막대 가리기 (⌃⌥D)") }
    package var showMenu: String { text("显示字幕条 (⌃⌥D)", ja: "字幕バーを表示 (⌃⌥D)", ko: "자막 막대 보기 (⌃⌥D)") }
    package var displayMode: String { text("显示模式", ja: "表示モード", ko: "표시 모드") }
    package var dockSettings: String { text("打开吸附权限设置…", ja: "吸着の権限設定を開く…", ko: "자동 배치 권한 설정 열기…") }
    package var resetPosition: String { text("重置位置", ja: "位置をリセット", ko: "위치 재설정") }
    package var toggleDock: String { text("切换吸附 / 自由悬浮", ja: "吸着と自由配置を切り替え", ko: "자동 배치와 자유 배치 전환") }
    package var quit: String { text("退出", ja: "終了", ko: "종료") }
    package var quitOverlay: String { text("彻底退出 DuetSubOverlay", ja: "DuetSubOverlay を終了", ko: "DuetSubOverlay 종료") }

    // Caption status
    package var emptyTrack: String { text("当前字幕轨暂无文本", ja: "選択した字幕にテキストがありません", ko: "선택한 자막에 텍스트가 없습니다") }
    package var waitingForTime: String { text("正在等待播放进度…", ja: "再生位置を取得中…", ko: "재생 위치 확인 중…") }
    package var waitingForLine: String { text("等待下一句字幕", ja: "次の字幕を待っています", ko: "다음 자막 대기 중") }
    package var noCaptions: String { text("当前暂无字幕", ja: "現在字幕はありません", ko: "현재 자막 없음") }
    package var paused: String { text("已暂停", ja: "一時停止中", ko: "일시 정지됨") }

    // Short labels for the floating control strip
    package var play: String { text("播放", ja: "再生", ko: "재생") }
    package var pause: String { text("暂停", ja: "一時停止", ko: "일시 정지") }
    package var focus: String { text("去浏览器", ja: "ブラウザへ", ko: "브라우저로") }
    package var redock: String { text("重吸", ja: "再吸着", ko: "재배치") }
    package var docked: String { text("已吸附", ja: "吸着中", ko: "배치됨") }
    package var dock: String { text("吸附", ja: "吸着", ko: "자동 배치") }
    package var floating: String { text("悬浮", ja: "自由配置", ko: "자유 배치") }
    package var locked: String { text("已点穿", ja: "透過中", ko: "통과 중") }
    package var lock: String { text("点穿锁定", ja: "クリック透過", ko: "클릭 통과") }
    package var unlockHint: String {
        text("松开 ⌥ 恢复点穿 · 点此解锁", ja: "⌥ を放すと透過・クリックで解除", ko: "⌥ 놓으면 통과 · 클릭하여 해제")
    }
    package var closePipHint: String {
        text("隐藏画中画字幕 · ⌥+单击彻底退出", ja: "PiP 字幕を隠す · ⌥＋クリックで終了", ko: "PIP 자막 가리기 · ⌥+클릭으로 종료")
    }
    package var closeDesktopHint: String {
        text("单击隐藏 · ⌥+单击或右键退出", ja: "クリックで隠す · ⌥＋クリックまたは右クリックで終了", ko: "클릭하여 가리기 · ⌥+클릭 또는 오른쪽 클릭으로 종료")
    }

    // Accessibility labels
    package var pipStatus: String { text("画中画播放状态", ja: "PiP の再生状況", ko: "PIP 재생 상태") }
    package var desktopStatus: String { text("桌面字幕播放状态", ja: "デスクトップ字幕の再生状況", ko: "데스크탑 자막 재생 상태") }
    package var seekBack: String { text("回退 5 秒", ja: "5秒戻る", ko: "5초 뒤로") }
    package var playPause: String { text("播放/暂停", ja: "再生または一時停止", ko: "재생 또는 일시 정지") }
    package var switchMode: String { text("切换字幕模式", ja: "字幕の表示モードを切り替え", ko: "자막 표시 모드 전환") }
    package var dockPip: String { text("画中画侧栏吸附", ja: "PiP をサイドバーに吸着", ko: "PIP를 사이드바에 자동 배치") }
    package var hidePip: String { text("隐藏画中画字幕", ja: "PiP 字幕を隠す", ko: "PIP 자막 가리기") }
    package var hideDesktop: String { text("隐藏字幕条", ja: "字幕バーを隠す", ko: "자막 막대 가리기") }
    package var pipPanel: String { text("DuetSub PiP Captions", ja: "DuetSub PiP 字幕", ko: "DuetSub PIP 자막") }
    package var pipControls: String { text("DuetSub PiP Controls", ja: "DuetSub PiP 操作パネル", ko: "DuetSub PIP 제어기") }
    package var pipTop: String { text("PiP Top Caption", ja: "PiP 上段の字幕", ko: "PIP 위쪽 자막") }
    package var pipBottom: String { text("PiP Bottom Caption", ja: "PiP 下段の字幕", ko: "PIP 아래쪽 자막") }
    package var desktopPanel: String { text("DuetSub Desktop Overlay", ja: "DuetSub デスクトップ字幕", ko: "DuetSub 데스크탑 자막") }
    package var desktopTop: String { text("Desktop Top Caption", ja: "デスクトップ上段の字幕", ko: "데스크탑 위쪽 자막") }
    package var desktopBottom: String { text("Desktop Bottom Caption", ja: "デスクトップ下段の字幕", ko: "데스크탑 아래쪽 자막") }
    package var desktopState: String { text("Desktop Status", ja: "デスクトップ字幕の状態", ko: "데스크탑 자막 상태") }
}
