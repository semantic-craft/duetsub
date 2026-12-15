import Foundation

public enum OverlayAccessibilityID: String, CaseIterable, Sendable {
    case pipCaptionPanel = "duetsub.panel.pip-caption"
    case pipControlPanel = "duetsub.panel.pip-control"
    case desktopPanel = "duetsub.panel.desktop"

    case pipTopCaption = "duetsub.pip.caption.top"
    case pipBottomCaption = "duetsub.pip.caption.bottom"
    case desktopTopCaption = "duetsub.desktop.caption.top"
    case desktopBottomCaption = "duetsub.desktop.caption.bottom"
    case desktopStatus = "duetsub.desktop.status"

    case pipTally = "duetsub.pip.tally"
    case pipSeekBackButton = "duetsub.pip.btn.seek-back"
    case pipPlayPauseButton = "duetsub.pip.btn.play-pause"
    case pipDisplayModeButton = "duetsub.pip.btn.display-mode"
    case pipContextToggleButton = "duetsub.pip.btn.context-toggle"
    case pipFocusTabButton = "duetsub.pip.btn.focus-tab"
    case pipCloseButton = "duetsub.pip.btn.close"

    case desktopTally = "duetsub.desktop.tally"
    case desktopSeekBackButton = "duetsub.desktop.btn.seek-back"
    case desktopPlayPauseButton = "duetsub.desktop.btn.play-pause"
    case desktopDisplayModeButton = "duetsub.desktop.btn.display-mode"
    case desktopContextToggleButton = "duetsub.desktop.btn.context-toggle"
    case desktopFocusTabButton = "duetsub.desktop.btn.focus-tab"
    case desktopCloseButton = "duetsub.desktop.btn.close"

    case statusItem = "duetsub.status-item"
}

public enum OverlayAccessibilityValue: Sendable {
    public enum PanelKind: String, CaseIterable, Sendable, Equatable {
        case pipCaption = "pip-caption"
        case pipControl = "pip-control"
        case desktop = "desktop"
    }

    public static func playPause(isPaused: Bool) -> String {
        isPaused ? "paused" : "playing"
    }

    public static func displayMode(_ mode: DisplayMode) -> String {
        mode.rawValue
    }

    public static func pipDockToggle(dockEnabled: Bool, dockStatus: DockStatus) -> String {
        "enabled=\(dockEnabled),status=\(dockStatus.rawValue)"
    }

    public static func desktopLockToggle(locked: Bool) -> String {
        locked ? "locked" : "unlocked"
    }

    public static func panelSummary(
        kind: PanelKind,
        visible: Bool,
        displayMode: DisplayMode,
        locked: Bool,
        dockStatus: DockStatus
    ) -> String {
        "kind=\(kind.rawValue),visible=\(visible),displayMode=\(displayMode.rawValue),locked=\(locked),dockStatus=\(dockStatus.rawValue)"
    }

    public static func tally(siteLabel: String?, isPlaying: Bool) -> String {
        let trimmed = siteLabel?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let site = trimmed.isEmpty ? "idle" : trimmed
        let playback = isPlaying ? "playing" : "paused"
        return "site=\(site),playback=\(playback)"
    }

    public static func statusItemSummary(
        state: OverlayState,
        visible: Bool,
        displayMode: DisplayMode,
        locked: Bool,
        dockStatus: DockStatus
    ) -> String {
        "state=\(state.rawValue),visible=\(visible),displayMode=\(displayMode.rawValue),locked=\(locked),dockStatus=\(dockStatus.rawValue)"
    }
}
