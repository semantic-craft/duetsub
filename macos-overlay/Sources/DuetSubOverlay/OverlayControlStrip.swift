import AppKit
import DuetSubOverlayCore

private let strings = OverlayStrings.current

enum OverlayPalette {
    static let amber = NSColor(srgbRed: 245/255, green: 158/255, blue: 11/255, alpha: 1)
    static let emerald = NSColor(srgbRed: 76/255, green: 195/255, blue: 138/255, alpha: 1)
    static let primaryText = NSColor(srgbRed: 248/255, green: 248/255, blue: 250/255, alpha: 1)
    static let secondaryText = NSColor(calibratedRed: 236/255, green: 234/255, blue: 228/255, alpha: 0.88)
    static let mutedText = NSColor(calibratedRed: 202/255, green: 202/255, blue: 212/255, alpha: 0.78)
    static let rim = NSColor.white.withAlphaComponent(0.14)
    static let pipScrim = NSColor(calibratedRed: 8/255, green: 10/255, blue: 14/255, alpha: 0.54)
    static let pipRim = NSColor.white.withAlphaComponent(0.08)
    static let pipTopText = NSColor(srgbRed: 1, green: 1, blue: 1, alpha: 0.98)
    static let pipBottomText = NSColor(srgbRed: 248/255, green: 244/255, blue: 234/255, alpha: 0.93)
}

final class HUDSurface: NSView {
    let inset = NSView()
    private let specular = CALayer()
    private let radius: CGFloat

    init(radius: CGFloat, tint: NSColor, shadowOpacity: CGFloat, shadowRadius: CGFloat, shadowOffset: CGFloat) {
        self.radius = radius
        super.init(frame: .zero)
        wantsLayer = true
        clipsToBounds = false
        let dropShadow = NSShadow()
        dropShadow.shadowColor = NSColor.black.withAlphaComponent(shadowOpacity)
        dropShadow.shadowBlurRadius = shadowRadius
        dropShadow.shadowOffset = CGSize(width: 0, height: shadowOffset)
        shadow = dropShadow

        inset.wantsLayer = true
        inset.layer?.cornerRadius = radius
        inset.layer?.masksToBounds = true
        inset.layer?.borderWidth = 1
        inset.layer?.borderColor = OverlayPalette.rim.cgColor
        addSubview(inset)

        let blur = NSVisualEffectView()
        blur.material = .hudWindow
        blur.blendingMode = .behindWindow
        blur.state = .active
        blur.appearance = NSAppearance(named: .darkAqua)
        blur.autoresizingMask = [.width, .height]
        inset.addSubview(blur)

        let smoke = NSView()
        smoke.wantsLayer = true
        smoke.layer?.backgroundColor = tint.cgColor
        smoke.autoresizingMask = [.width, .height]
        inset.addSubview(smoke)

        specular.backgroundColor = NSColor.white.withAlphaComponent(0.20).cgColor
        smoke.layer?.addSublayer(specular)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is unavailable") }

    func place(in rect: NSRect) {
        guard rect != frame else { return }
        frame = rect
        inset.frame = bounds
        specular.frame = CGRect(x: 0, y: bounds.height - 2, width: bounds.width, height: 1)
        layer?.shadowPath = CGPath(roundedRect: bounds, cornerWidth: radius, cornerHeight: radius, transform: nil)
    }
}

final class AccessibleTextField: NSTextField {
    private var semanticAccessibilityValue: String?

    func setSemanticAccessibilityValue(_ value: String) {
        guard semanticAccessibilityValue != value else { return }
        semanticAccessibilityValue = value
        setAccessibilityValue(value)
    }

    override func accessibilityValue() -> String? {
        semanticAccessibilityValue ?? super.accessibilityValue()
    }
}

final class ToolbarPillButton: NSButton {
    enum Style { case plain, playback, accent }

    private let horizontalPadding: CGFloat
    private let minimumWidth: CGFloat
    private let labelFont: NSFont
    private let iconWidth: CGFloat = 13
    private let iconSpacing: CGFloat = 4
    private var symbol: NSImage?
    private var symbolName: String?
    private var style: Style = .plain
    private var semanticAccessibilityLabel: String?
    private var semanticAccessibilityValue: String?
    var isHovered = false {
        didSet {
            if oldValue != isHovered { needsDisplay = true }
        }
    }

    init(padding: CGFloat = 8, monospaced: Bool = false, minWidth: CGFloat = 0) {
        horizontalPadding = padding
        minimumWidth = minWidth
        labelFont = monospaced ? .monospacedSystemFont(ofSize: 11.5, weight: .medium) : .systemFont(ofSize: 11.5, weight: .medium)
        super.init(frame: .zero)
        isBordered = false
        wantsLayer = true
        layer?.cornerRadius = 12
        layer?.masksToBounds = true
        font = labelFont
        focusRingType = .none
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is unavailable") }

    override var mouseDownCanMoveWindow: Bool { false }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func accessibilityValue() -> Any? {
        semanticAccessibilityValue ?? super.accessibilityValue()
    }

    func setSemanticAccessibilityLabel(_ label: String) {
        guard semanticAccessibilityLabel != label else { return }
        semanticAccessibilityLabel = label
        setAccessibilityLabel(label)
    }

    func setSemanticAccessibilityValue(_ value: String) {
        guard semanticAccessibilityValue != value else { return }
        semanticAccessibilityValue = value
        setAccessibilityValue(value)
    }

    func configure(
        _ label: String,
        symbol name: String? = nil,
        style: Style = .plain,
        accessibilityLabel: String? = nil,
        accessibilityValue: String? = nil
    ) {
        let nextLabel = accessibilityLabel ?? semanticAccessibilityLabel ?? label
        let nextValue = accessibilityValue ?? semanticAccessibilityValue
        guard label != title ||
            name != symbolName ||
            style != self.style ||
            nextLabel != semanticAccessibilityLabel ||
            nextValue != semanticAccessibilityValue else { return }
        title = label
        if nextLabel != semanticAccessibilityLabel {
            semanticAccessibilityLabel = nextLabel
            setAccessibilityLabel(nextLabel)
        }
        if let nextValue, nextValue != semanticAccessibilityValue {
            semanticAccessibilityValue = nextValue
            setAccessibilityValue(nextValue)
        }
        self.style = style
        if name != symbolName {
            symbolName = name
            symbol = name.flatMap { NSImage(systemSymbolName: $0, accessibilityDescription: nil) }?
                .withSymbolConfiguration(.init(pointSize: 11, weight: .medium))
        }
        invalidateIntrinsicContentSize()
        needsDisplay = true
    }

    override var intrinsicContentSize: NSSize {
        let textWidth = title.isEmpty ? 0 : (title as NSString).size(withAttributes: [.font: labelFont]).width
        let leading = symbol == nil ? 0 : iconWidth + (title.isEmpty ? 0 : iconSpacing)
        return NSSize(width: max(minimumWidth, ceil(textWidth) + leading + 2 * horizontalPadding), height: 24)
    }

    override func draw(_ dirtyRect: NSRect) {
        let highlighted = isEnabled && (isHovered || isHighlighted)
        let fill: NSColor
        let foreground: NSColor
        switch style {
        case .plain:
            fill = highlighted ? NSColor.white.withAlphaComponent(0.12) : .clear
            foreground = highlighted ? .white : OverlayPalette.secondaryText
        case .playback:
            fill = NSColor.white.withAlphaComponent(highlighted ? 0.22 : 0.15)
            foreground = .white
        case .accent:
            fill = OverlayPalette.amber.withAlphaComponent(highlighted ? 0.28 : 0.20)
            foreground = NSColor(srgbRed: 252/255, green: 211/255, blue: 77/255, alpha: 1)
        }
        fill.setFill()
        NSBezierPath.fill(bounds)

        let color = isEnabled ? foreground : foreground.withAlphaComponent(0.42)
        let text = NSAttributedString(string: title, attributes: [.font: labelFont, .foregroundColor: color])
        let leading = symbol == nil ? 0 : iconWidth + (title.isEmpty ? 0 : iconSpacing)
        let contentWidth = leading + (title.isEmpty ? 0 : text.size().width)
        var x = max(horizontalPadding, floor((bounds.width - contentWidth) / 2))
        if let symbol {
            let icon = symbol.withSymbolConfiguration(.init(paletteColors: [color])) ?? symbol
            let rect = NSRect(
                x: x + (iconWidth - icon.size.width) / 2,
                y: (bounds.height - icon.size.height) / 2,
                width: icon.size.width,
                height: icon.size.height
            )
            icon.draw(in: rect, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
            x += leading
        }
        if !title.isEmpty {
            text.draw(at: NSPoint(x: x, y: (bounds.height - text.size().height) / 2))
        }
    }
}

struct ControlStripState: Equatable {
    enum Context: Equatable { case pip, desktop }

    let context: Context
    let compact: Bool
    let displayMode: DisplayMode
    let playing: Bool
    let siteLabel: String?
    let tally: String
    let canControl: Bool
    let canFocus: Bool
    let locked: Bool
    let temporaryUnlock: Bool
    let dockEnabled: Bool
    let dockStatus: DockStatus
}

private struct StripAccessibilityIDs {
    let tally: OverlayAccessibilityID
    let seekBack: OverlayAccessibilityID
    let playPause: OverlayAccessibilityID
    let displayMode: OverlayAccessibilityID
    let contextToggle: OverlayAccessibilityID
    let focusTab: OverlayAccessibilityID
    let close: OverlayAccessibilityID

    static func forContext(_ context: ControlStripState.Context) -> Self {
        switch context {
        case .pip:
            return Self(
                tally: OverlayAccessibilityID.pipTally,
                seekBack: OverlayAccessibilityID.pipSeekBackButton,
                playPause: OverlayAccessibilityID.pipPlayPauseButton,
                displayMode: OverlayAccessibilityID.pipDisplayModeButton,
                contextToggle: OverlayAccessibilityID.pipContextToggleButton,
                focusTab: OverlayAccessibilityID.pipFocusTabButton,
                close: OverlayAccessibilityID.pipCloseButton
            )
        case .desktop:
            return Self(
                tally: OverlayAccessibilityID.desktopTally,
                seekBack: OverlayAccessibilityID.desktopSeekBackButton,
                playPause: OverlayAccessibilityID.desktopPlayPauseButton,
                displayMode: OverlayAccessibilityID.desktopDisplayModeButton,
                contextToggle: OverlayAccessibilityID.desktopContextToggleButton,
                focusTab: OverlayAccessibilityID.desktopFocusTabButton,
                close: OverlayAccessibilityID.desktopCloseButton
            )
        }
    }
}

final class OverlayControlStrip: NSView {
    static let barHeight: CGFloat = 32

    var onCommand: ((CommandAction) -> Void)?
    var onCycleMode: (() -> Void)?
    var onToggleDock: (() -> Void)?
    var onToggleLock: (() -> Void)?
    var onHide: (() -> Void)?
    var onQuit: (() -> Void)?
    var onRightClick: ((NSEvent) -> Void)?

    let surface = HUDSurface(
        radius: 16,
        tint: NSColor(calibratedRed: 20/255, green: 21/255, blue: 26/255, alpha: 0.90),
        shadowOpacity: 0.28,
        shadowRadius: 12,
        shadowOffset: -5
    )

    private let tally = AccessibleTextField(labelWithString: "")
    private let tallyDot = NSView()
    private let separators = (0..<4).map { _ in NSView() }
    private let seekButton = ToolbarPillButton(padding: 7, monospaced: true)
    private let playButton = ToolbarPillButton(padding: 9, minWidth: 32)
    private let modeButton = ToolbarPillButton(padding: 8, minWidth: 46)
    private let contextToggleButton = ToolbarPillButton(padding: 8, minWidth: 50)
    private let focusButton = ToolbarPillButton(padding: 7, minWidth: 26)
    private let closeButton = ToolbarPillButton(padding: 7, minWidth: 26)

    private var currentState: ControlStripState?
    private var tracking: NSTrackingArea?
    private weak var hoveredButton: ToolbarPillButton?
    private(set) var fittedWidth: CGFloat = 320

    init(context: ControlStripState.Context) {
        super.init(frame: NSRect(x: 0, y: 0, width: 320, height: Self.barHeight))
        wantsLayer = true
        clipsToBounds = false
        addSubview(surface)

        let ids = StripAccessibilityIDs.forContext(context)
        tally.font = .systemFont(ofSize: 11, weight: .medium)
        tally.textColor = OverlayPalette.mutedText
        tally.setAccessibilityIdentifier(ids.tally.rawValue)
        tally.setAccessibilityLabel(context == .pip ? strings.pipStatus : strings.desktopStatus)
        tally.setSemanticAccessibilityValue(OverlayAccessibilityValue.tally(siteLabel: nil, isPlaying: false))
        tallyDot.wantsLayer = true
        tallyDot.layer?.cornerRadius = 2.5
        for separator in separators {
            separator.wantsLayer = true
            separator.layer?.backgroundColor = OverlayPalette.rim.cgColor
        }
        for item in [tally, tallyDot] + separators { surface.inset.addSubview(item) }

        configureButton(seekButton, id: ids.seekBack, action: #selector(seekBack))
        configureButton(playButton, id: ids.playPause, action: #selector(togglePlayback))
        configureButton(modeButton, id: ids.displayMode, action: #selector(cycleMode))
        configureButton(contextToggleButton, id: ids.contextToggle, action: #selector(contextToggleAction))
        configureButton(focusButton, id: ids.focusTab, action: #selector(focusTab))
        configureButton(closeButton, id: ids.close, action: #selector(closeAction))

        seekButton.configure("-5s", accessibilityLabel: strings.seekBack, accessibilityValue: "-5s")
        playButton.configure(strings.play, symbol: "play.fill", style: .playback,
                             accessibilityLabel: strings.playPause,
                             accessibilityValue: OverlayAccessibilityValue.playPause(isPaused: true))
        modeButton.configure(DisplayMode.bilingual.label,
                             accessibilityLabel: strings.switchMode,
                             accessibilityValue: OverlayAccessibilityValue.displayMode(.bilingual))
        contextToggleButton.setSemanticAccessibilityLabel(context == .pip ? strings.dockPip : strings.lock)
        contextToggleButton.setSemanticAccessibilityValue(
            context == .pip
                ? OverlayAccessibilityValue.pipDockToggle(dockEnabled: true, dockStatus: .waitingForPip)
                : OverlayAccessibilityValue.desktopLockToggle(locked: false)
        )
        focusButton.configure(strings.focus, symbol: "arrow.up.right.square",
                              accessibilityLabel: strings.focus,
                              accessibilityValue: "unavailable")
        closeButton.configure("", symbol: "xmark",
                              accessibilityLabel: context == .pip ? strings.hidePip : strings.hideDesktop,
                              accessibilityValue: context == .pip ? "hide-pip" : "hide-desktop")
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is unavailable") }

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let tracking { removeTrackingArea(tracking) }
        let area = NSTrackingArea(
            rect: bounds,
            options: [.mouseEnteredAndExited, .mouseMoved, .activeAlways],
            owner: self,
            userInfo: nil
        )
        addTrackingArea(area)
        tracking = area
    }

    override func mouseEntered(with event: NSEvent) { mouseMoved(with: event) }
    override func mouseMoved(with event: NSEvent) {
        updateHover(at: convert(event.locationInWindow, from: nil))
    }
    override func mouseExited(with event: NSEvent) {
        updateHover(at: nil)
    }
    override func rightMouseDown(with event: NSEvent) {
        onRightClick?(event)
    }

    func updateHover(at localPoint: NSPoint?) {
        let hit: ToolbarPillButton?
        if let localPoint, bounds.contains(localPoint) {
            let insetPoint = surface.inset.convert(localPoint, from: self)
            hit = surface.inset.hitTest(insetPoint) as? ToolbarPillButton
        } else {
            hit = nil
        }
        if hoveredButton !== hit {
            hoveredButton?.isHovered = false
            hoveredButton = hit
            hit?.isHovered = true
        }
    }

    @discardableResult
    func apply(_ state: ControlStripState) -> CGFloat {
        if state == currentState { return fittedWidth }
        currentState = state

        let showTally = !state.compact
        tally.isHidden = !showTally
        tallyDot.isHidden = !showTally
        separators[0].isHidden = !showTally

        tally.setSemanticAccessibilityValue(
            OverlayAccessibilityValue.tally(siteLabel: state.siteLabel, isPlaying: state.playing)
        )
        if showTally {
            tally.stringValue = state.tally
            tally.sizeToFit()
            tallyDot.layer?.backgroundColor = (state.playing ? OverlayPalette.emerald : OverlayPalette.amber).cgColor
        }

        let playValue = OverlayAccessibilityValue.playPause(isPaused: !state.playing)
        let focusValue = state.canFocus ? "available" : "unavailable"
        if state.compact {
            playButton.configure(
                "",
                symbol: state.playing ? "pause.fill" : "play.fill",
                style: .playback,
                accessibilityValue: playValue
            )
            focusButton.configure("", symbol: "arrow.up.right.square", accessibilityValue: focusValue)
        } else {
            playButton.configure(
                state.playing ? strings.pause : strings.play,
                symbol: state.playing ? "pause.fill" : "play.fill",
                style: .playback,
                accessibilityValue: playValue
            )
            focusButton.configure(strings.focus, symbol: "arrow.up.right.square", accessibilityValue: focusValue)
        }

        modeButton.configure(
            state.displayMode.label,
            accessibilityValue: OverlayAccessibilityValue.displayMode(state.displayMode)
        )
        seekButton.isEnabled = state.canControl
        playButton.isEnabled = state.canControl
        focusButton.isEnabled = state.canFocus

        switch state.context {
        case .pip:
            let dockAvailable = state.dockStatus != .unavailable
            let dockValue = OverlayAccessibilityValue.pipDockToggle(
                dockEnabled: state.dockEnabled,
                dockStatus: state.dockStatus
            )
            contextToggleButton.isEnabled = dockAvailable
            if state.dockStatus == .undocked {
                contextToggleButton.configure(strings.redock, symbol: "sidebar.right", style: .accent, accessibilityValue: dockValue)
            } else if state.dockStatus == .docked {
                contextToggleButton.configure(strings.docked, symbol: "sidebar.right", style: .accent, accessibilityValue: dockValue)
            } else if state.dockEnabled {
                contextToggleButton.configure(strings.dock, symbol: "sidebar.right", style: .plain, accessibilityValue: dockValue)
            } else {
                contextToggleButton.configure(strings.floating, symbol: "pip.swap", style: .plain, accessibilityValue: dockValue)
            }
            closeButton.toolTip = strings.closePipHint
        case .desktop:
            let lockValue = OverlayAccessibilityValue.desktopLockToggle(locked: state.locked)
            contextToggleButton.isEnabled = true
            if state.locked && state.temporaryUnlock {
                contextToggleButton.configure(strings.unlockHint, symbol: "lock.open.fill", style: .accent, accessibilityValue: lockValue)
            } else {
                contextToggleButton.configure(
                    state.locked ? strings.locked : strings.lock,
                    symbol: state.locked ? "lock.fill" : "lock",
                    style: state.locked ? .accent : .plain,
                    accessibilityValue: lockValue
                )
            }
            closeButton.toolTip = strings.closeDesktopHint
        }

        let barH = Self.barHeight
        var x: CGFloat = 7
        if showTally {
            tallyDot.frame = NSRect(x: 11, y: (barH - 5) / 2, width: 5, height: 5)
            tally.setFrameOrigin(NSPoint(x: tallyDot.frame.maxX + 5, y: (barH - tally.frame.height) / 2))
            x = tallyDot.frame.maxX + 5 + max(48, ceil(tally.frame.width)) + 6
        }

        let gapSmall: CGFloat = state.compact ? 3 : 4
        let gapSep: CGFloat = state.compact ? 4 : 6

        var items: [(NSView, NSSize, CGFloat)] = []
        if showTally {
            items.append((separators[0], NSSize(width: 1, height: 14), gapSep))
        }
        items.append((seekButton, seekButton.intrinsicContentSize, showTally ? gapSep : 0))
        items.append((playButton, playButton.intrinsicContentSize, gapSmall))
        items.append((separators[1], NSSize(width: 1, height: 14), gapSep))
        items.append((modeButton, modeButton.intrinsicContentSize, gapSep))
        items.append((focusButton, focusButton.intrinsicContentSize, gapSmall))
        items.append((separators[2], NSSize(width: 1, height: 14), gapSep))
        items.append((contextToggleButton, contextToggleButton.intrinsicContentSize, gapSep))
        items.append((separators[3], NSSize(width: 1, height: 14), gapSep))
        items.append((closeButton, closeButton.intrinsicContentSize, gapSep))

        for (item, size, spacing) in items {
            x += spacing
            item.frame = NSRect(x: x, y: (barH - size.height) / 2, width: size.width, height: size.height)
            x += size.width
        }

        fittedWidth = x + 7
        frame.size = NSSize(width: fittedWidth, height: barH)
        surface.place(in: NSRect(x: 0, y: 0, width: fittedWidth, height: barH))
        return fittedWidth
    }

    private func configureButton(_ button: ToolbarPillButton, id: OverlayAccessibilityID, action: Selector) {
        button.setAccessibilityIdentifier(id.rawValue)
        button.target = self
        button.action = action
        surface.inset.addSubview(button)
    }

    @objc private func seekBack() { onCommand?(.seekRelative(-5000)) }
    @objc private func togglePlayback() { onCommand?(.togglePlay) }
    @objc private func cycleMode() { onCycleMode?() }
    @objc private func focusTab() { onCommand?(.focusTab(nil)) }
    @objc private func contextToggleAction() {
        guard let currentState else { return }
        switch currentState.context {
        case .pip: onToggleDock?()
        case .desktop: onToggleLock?()
        }
    }
    @objc private func closeAction() {
        let isTempUnlock = currentState?.context == .desktop && currentState?.temporaryUnlock == true
        if !isTempUnlock && NSEvent.modifierFlags.contains(.option) {
            onQuit?()
        } else {
            onHide?()
        }
    }
}
