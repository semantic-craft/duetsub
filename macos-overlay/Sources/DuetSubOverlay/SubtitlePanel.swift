import AppKit
import DuetSubOverlayCore

private final class HUDView: NSVisualEffectView {
    var onHover: ((Bool) -> Void)?
    private var area: NSTrackingArea?

    override var mouseDownCanMoveWindow: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let area { removeTrackingArea(area) }
        let tracking = NSTrackingArea(rect: .zero, options: [.mouseEnteredAndExited, .activeAlways, .inVisibleRect],
                                      owner: self, userInfo: nil)
        area = tracking
        addTrackingArea(tracking)
    }

    override func mouseEntered(with event: NSEvent) { onHover?(true) }
    override func mouseExited(with event: NSEvent) { onHover?(false) }
}

private final class PanelButton: NSButton {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

final class SubtitlePanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }

    var onCommand: ((CommandAction) -> Void)?
    var onCycleMode: (() -> Void)?
    var onToggleLock: (() -> Void)?

    private let hud = HUDView()
    private let original = NSTextField(wrappingLabelWithString: "")
    private let translation = NSTextField(wrappingLabelWithString: "")
    private let status = NSTextField(wrappingLabelWithString: "")
    private let controls = NSStackView()
    private let seekButton = PanelButton(title: "-5s", target: nil, action: nil)
    private let playButton = PanelButton(title: "播放", target: nil, action: nil)
    private let modeButton = PanelButton(title: "双语", target: nil, action: nil)
    private let focusButton = PanelButton(title: "看画面", target: nil, action: nil)
    private let lockButton = PanelButton(title: "锁定", target: nil, action: nil)
    private let alwaysShowControls: Bool
    private var hovered = false
    private var presentation: Presentation?
    private let margin: CGFloat = 20

    private struct Presentation: Equatable {
        let original: String
        let translation: String
        let status: String
        let mode: DisplayMode
        let locked: Bool
        let paused: Bool
        let canControl: Bool
        let canFocus: Bool
    }

    init(controlsVisible: Bool) {
        alwaysShowControls = controlsVisible
        let visibleWidth = NSScreen.main?.visibleFrame.width ?? 1000
        let width = min(760, visibleWidth * 0.86)
        super.init(contentRect: NSRect(x: 0, y: 0, width: width, height: 110),
                   styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        isReleasedWhenClosed = false
        isFloatingPanel = true
        hidesOnDeactivate = false
        level = .floating
        collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle, .stationary]
        isOpaque = false
        backgroundColor = .clear
        hasShadow = true
        isMovableByWindowBackground = true
        animationBehavior = .none

        hud.material = .hudWindow
        hud.blendingMode = .behindWindow
        hud.state = .active
        hud.appearance = NSAppearance(named: .darkAqua)
        hud.wantsLayer = true
        hud.layer?.cornerRadius = 18
        hud.layer?.masksToBounds = true
        hud.layer?.borderWidth = 1
        hud.layer?.borderColor = NSColor.white.withAlphaComponent(0.15).cgColor
        contentView = hud
        hud.onHover = { [weak self] inside in
            guard let self, self.hovered != inside else { return }
            self.hovered = inside
            self.layoutContent()
        }

        configureLabel(original, font: .systemFont(ofSize: 25, weight: .semibold), color: .white)
        configureLabel(translation, font: .systemFont(ofSize: 21, weight: .medium),
                       color: NSColor(calibratedWhite: 0.87, alpha: 1))
        configureLabel(status, font: .systemFont(ofSize: 14, weight: .medium),
                       color: NSColor(calibratedWhite: 0.72, alpha: 1))

        controls.orientation = .horizontal
        controls.alignment = .centerY
        controls.spacing = 8
        configureButton(seekButton, action: #selector(seekBack))
        configureButton(playButton, action: #selector(togglePlayback))
        configureButton(modeButton, action: #selector(cycleMode))
        configureButton(focusButton, action: #selector(focusTab))
        configureButton(lockButton, action: #selector(toggleLock))
        hud.addSubview(controls)
        resetPosition()
    }

    private func configureLabel(_ label: NSTextField, font: NSFont, color: NSColor) {
        label.font = font
        label.textColor = color
        label.alignment = .center
        label.isSelectable = false
        label.maximumNumberOfLines = 6
        hud.addSubview(label)
    }

    private func configureButton(_ button: NSButton, action: Selector) {
        button.target = self
        button.action = action
        button.bezelStyle = .rounded
        button.controlSize = .small
        button.font = .systemFont(ofSize: 13, weight: .medium)
        button.setAccessibilityLabel(button.title)
        controls.addArrangedSubview(button)
    }

    func render(_ snapshot: DiagnosticsSnapshot) {
        var top = ""
        var bottom = ""
        var detail = ""
        if let line = snapshot.activeLine {
            if snapshot.displayMode != .translationOnly { top = line.topText }
            if snapshot.displayMode != .originalOnly { bottom = line.bottomText }
            if top.isEmpty, bottom.isEmpty { detail = "当前字幕轨暂无文本" }
        } else if snapshot.state != .active {
            detail = snapshot.state.label
        } else if snapshot.timeMs == nil {
            detail = "正在等待播放进度…"
        } else if snapshot.nextLine != nil {
            detail = "等待下一句字幕"
        } else {
            detail = "当前暂无字幕"
        }

        let next = Presentation(original: top, translation: bottom, status: detail,
                                mode: snapshot.displayMode, locked: snapshot.isLocked,
                                paused: snapshot.paused ?? true, canControl: snapshot.canControlPlayback,
                                canFocus: snapshot.activeTabId != nil)
        guard next != presentation else { return }
        presentation = next
        original.stringValue = next.original
        translation.stringValue = next.translation
        status.stringValue = next.status
        playButton.title = next.paused ? "播放" : "暂停"
        modeButton.title = next.mode.label
        lockButton.title = next.locked ? "已锁定" : "锁定"
        for button in [playButton, modeButton, lockButton] {
            button.setAccessibilityLabel(button.title)
        }
        seekButton.isEnabled = next.canControl
        playButton.isEnabled = next.canControl
        focusButton.isEnabled = next.canFocus
        ignoresMouseEvents = next.locked
        if next.locked { hovered = false }
        layoutContent()
    }

    private func layoutContent() {
        let width = frame.width
        let textWidth = width - 2 * margin
        let showControls = alwaysShowControls || hovered
        controls.isHidden = !showControls
        var y: CGFloat = 14

        if showControls {
            let size = controls.fittingSize
            controls.frame = NSRect(x: (width - size.width) / 2, y: y, width: size.width, height: size.height)
            y += size.height + 10
        }

        for label in [status, translation, original] {
            label.isHidden = label.stringValue.isEmpty
            guard !label.isHidden, let font = label.font else { continue }
            let bounds = (label.stringValue as NSString).boundingRect(
                with: NSSize(width: textWidth, height: CGFloat.greatestFiniteMagnitude),
                options: [.usesLineFragmentOrigin, .usesFontLeading], attributes: [.font: font]
            )
            let height = min(ceil(bounds.height) + 4, ceil(font.ascender - font.descender + font.leading) * 6 + 4)
            label.frame = NSRect(x: margin, y: y, width: textWidth, height: height)
            y += height + 3
        }

        let height = max(54, y + 11)
        if abs(height - frame.height) > 0.5 {
            var newFrame = frame
            newFrame.size.height = height
            if let screen, newFrame.maxY > screen.visibleFrame.maxY {
                newFrame.origin.y = screen.visibleFrame.maxY - height
            }
            setFrame(newFrame, display: true)
        }
    }

    func resetPosition() {
        guard let screen = NSScreen.main else { center(); return }
        let visible = screen.visibleFrame
        setFrameOrigin(NSPoint(x: visible.midX - frame.width / 2, y: visible.minY + 34))
    }

    @objc private func seekBack() { onCommand?(.seekRelative(-5000)) }
    @objc private func togglePlayback() { onCommand?(.togglePlay) }
    @objc private func cycleMode() { onCycleMode?() }
    @objc private func focusTab() { onCommand?(.focusTab(nil)) }
    @objc private func toggleLock() { onToggleLock?() }
}
