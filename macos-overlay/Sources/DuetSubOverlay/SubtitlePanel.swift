import AppKit
import DuetSubOverlayCore

private let amber = NSColor(srgbRed: 245/255, green: 158/255, blue: 11/255, alpha: 1)
private let primaryText = NSColor(srgbRed: 248/255, green: 248/255, blue: 250/255, alpha: 1)
private let secondaryText = NSColor(calibratedRed: 236/255, green: 234/255, blue: 228/255, alpha: 0.86)
private let mutedText = NSColor(calibratedRed: 202/255, green: 202/255, blue: 212/255, alpha: 0.78)
private let rim = NSColor.white.withAlphaComponent(0.14)

private final class OverlayContentView: NSView {
    var onPointer: ((NSPoint?) -> Void)?
    var onRightClick: ((NSEvent) -> Void)?
    var interactiveRect = NSRect.zero {
        didSet {
            if interactiveRect != oldValue { updateTrackingAreas() }
        }
    }
    private var tracking: NSTrackingArea?

    override var mouseDownCanMoveWindow: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let tracking { removeTrackingArea(tracking) }
        let area = NSTrackingArea(rect: interactiveRect, options: [.mouseEnteredAndExited, .mouseMoved, .activeAlways],
                                  owner: self, userInfo: nil)
        addTrackingArea(area)
        tracking = area
    }

    override func mouseEntered(with event: NSEvent) { mouseMoved(with: event) }
    override func mouseMoved(with event: NSEvent) { onPointer?(convert(event.locationInWindow, from: nil)) }
    override func mouseExited(with event: NSEvent) { onPointer?(nil) }
    override func rightMouseDown(with event: NSEvent) { onRightClick?(event) }
}

private final class HUDSurface: NSView {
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
        inset.layer?.borderColor = rim.cgColor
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

private final class ToolbarPillButton: NSButton {
    enum Style { case plain, playback, locked }

    private let horizontalPadding: CGFloat
    private let minimumWidth: CGFloat
    private let labelFont: NSFont
    private let iconWidth: CGFloat = 13
    private let iconSpacing: CGFloat = 4
    private var symbol: NSImage?
    private var symbolName: String?
    private var style: Style = .plain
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

    func configure(_ label: String, symbol name: String? = nil, style: Style = .plain, accessibilityLabel: String? = nil) {
        let accessible = accessibilityLabel ?? label
        guard label != title || name != symbolName || style != self.style || accessible != self.accessibilityLabel() else { return }
        title = label
        setAccessibilityLabel(accessible)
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
            foreground = highlighted ? .white : secondaryText
        case .playback:
            fill = NSColor.white.withAlphaComponent(highlighted ? 0.22 : 0.15)
            foreground = .white
        case .locked:
            fill = amber.withAlphaComponent(0.20)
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
            let rect = NSRect(x: x + (iconWidth - icon.size.width) / 2, y: (bounds.height - icon.size.height) / 2,
                              width: icon.size.width, height: icon.size.height)
            icon.draw(in: rect, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
            x += leading
        }
        if !title.isEmpty {
            text.draw(at: NSPoint(x: x, y: (bounds.height - text.size().height) / 2))
        }
    }
}

final class SubtitlePanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }

    var onCommand: ((CommandAction) -> Void)?
    var onCycleMode: (() -> Void)?
    var onToggleLock: (() -> Void)?
    var onHide: (() -> Void)?
    var onQuit: (() -> Void)?
    var onResetPosition: (() -> Void)?

    private let root = OverlayContentView()
    private let plate = HUDSurface(radius: 18, tint: NSColor(calibratedRed: 16/255, green: 17/255, blue: 21/255, alpha: 0.86),
                                   shadowOpacity: 0.36, shadowRadius: 18, shadowOffset: -8)
    private let microToolbar = HUDSurface(radius: 16, tint: NSColor(calibratedRed: 20/255, green: 21/255, blue: 26/255, alpha: 0.90),
                                     shadowOpacity: 0.28, shadowRadius: 12, shadowOffset: -5)
    private let original = NSTextField(wrappingLabelWithString: "")
    private let translation = NSTextField(wrappingLabelWithString: "")
    private let status = NSTextField(wrappingLabelWithString: "")
    private let progressTrack = NSView()
    private let progressFill = CALayer()
    private let tally = NSTextField(labelWithString: "")
    private let tallyDot = NSView()
    private let separators = (0..<4).map { _ in NSView() }
    private let seekButton = ToolbarPillButton(monospaced: true)
    private let playButton = ToolbarPillButton(padding: 10, minWidth: 62)
    private let modeButton = ToolbarPillButton(minWidth: 52)
    private let focusButton = ToolbarPillButton()
    private let lockButton = ToolbarPillButton(minWidth: 78)
    private let closeButton = ToolbarPillButton(padding: 7, minWidth: 26)
    private let alwaysShowControls: Bool
    private let plateWidth: CGFloat

    private static let sidePadding: CGFloat = 60
    private let bottomPadding: CGFloat = 64
    private let topPadding: CGFloat = 36
    private let toolbarHeight: CGFloat = 32
    private let toolbarGap: CGFloat = 8

    private var presentation: Presentation?
    private var hovered = false
    private var temporaryUnlock = false
    private var toolbarShown = false
    private var hoveredPlateHeightFloor: CGFloat = 0
    private var hoverExitTimer: Timer?
    private weak var hoveredButton: ToolbarPillButton?

    private struct Captions: Equatable {
        var original = ""
        var translation = ""
        var status = ""
        let promoted: Bool

        init(_ snapshot: DiagnosticsSnapshot) {
            promoted = snapshot.displayMode == .translationOnly
            if let line = snapshot.activeLine {
                if !promoted { original = line.topText }
                if snapshot.displayMode != .originalOnly { translation = line.bottomText }
                if original.isEmpty, translation.isEmpty { status = "当前字幕轨暂无文本" }
            } else if snapshot.state != .active {
                status = snapshot.state.label
            } else if snapshot.timeMs == nil {
                status = "正在等待播放进度…"
            } else if snapshot.nextLine != nil {
                status = "等待下一句字幕"
            } else {
                status = "当前暂无字幕"
            }
        }
    }

    private struct Presentation: Equatable {
        let captions: Captions
        let mode: DisplayMode
        let locked: Bool
        let playing: Bool
        let tally: String
        let canControl: Bool
        let canFocus: Bool
    }

    init(controlsVisible: Bool) {
        alwaysShowControls = controlsVisible
        let visibleWidth = NSScreen.main?.visibleFrame.width ?? 1000
        plateWidth = min(680, visibleWidth * 0.86, visibleWidth - 2 * Self.sidePadding)
        super.init(contentRect: NSRect(x: 0, y: 0, width: plateWidth + 2 * Self.sidePadding, height: 152),
                   styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        isReleasedWhenClosed = false
        isFloatingPanel = true
        hidesOnDeactivate = false
        level = .floating
        collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle, .stationary]
        isOpaque = false
        backgroundColor = .clear
        hasShadow = false
        isMovableByWindowBackground = true
        acceptsMouseMovedEvents = true
        animationBehavior = .none

        contentView = root
        root.wantsLayer = true
        root.clipsToBounds = false
        root.onPointer = { [weak self] point in self?.updateHover(at: point) }
        root.onRightClick = { [weak self] event in self?.showContextMenu(with: event) }
        root.addSubview(plate)
        root.addSubview(microToolbar)
        microToolbar.isHidden = true

        configureLabel(original, font: .systemFont(ofSize: 22, weight: .semibold), color: primaryText)
        configureLabel(translation, font: .systemFont(ofSize: 17), color: secondaryText)
        configureLabel(status, font: .systemFont(ofSize: 14, weight: .medium), color: mutedText)

        progressTrack.wantsLayer = true
        progressTrack.layer?.backgroundColor = NSColor.white.withAlphaComponent(0.10).cgColor
        progressTrack.isHidden = true
        progressFill.backgroundColor = amber.cgColor
        progressTrack.layer?.addSublayer(progressFill)
        plate.inset.addSubview(progressTrack)

        tally.font = .systemFont(ofSize: 11, weight: .medium)
        tally.textColor = mutedText
        tallyDot.wantsLayer = true
        tallyDot.layer?.cornerRadius = 2.5
        for separator in separators {
            separator.wantsLayer = true
            separator.layer?.backgroundColor = rim.cgColor
        }
        for item in [tally, tallyDot] + separators { microToolbar.inset.addSubview(item) }

        configureButton(seekButton, action: #selector(seekBack))
        configureButton(playButton, action: #selector(togglePlayback))
        configureButton(modeButton, action: #selector(cycleMode))
        configureButton(focusButton, action: #selector(focusTab))
        configureButton(lockButton, action: #selector(toggleLock))
        configureButton(closeButton, action: #selector(closeAction))
        seekButton.configure("-5s")
        focusButton.configure("去浏览器", symbol: "arrow.up.right.square")
        closeButton.configure("", symbol: "xmark", accessibilityLabel: "隐藏字幕条")
        closeButton.toolTip = "单击隐藏 · ⌥+单击或右键退出"
        resetPosition()
    }

    private func configureLabel(_ label: NSTextField, font: NSFont, color: NSColor) {
        label.font = font
        label.textColor = color
        label.alignment = .center
        label.isSelectable = false
        label.maximumNumberOfLines = 6
        plate.inset.addSubview(label)
    }

    private func configureButton(_ button: ToolbarPillButton, action: Selector) {
        button.target = self
        button.action = action
        microToolbar.inset.addSubview(button)
    }

    func render(_ snapshot: DiagnosticsSnapshot) {
        let playing = snapshot.paused == false
        let tallyLabel = snapshot.paused == true ? "已暂停" : snapshot.siteLabel ?? snapshot.state.label
        let next = Presentation(captions: Captions(snapshot), mode: snapshot.displayMode, locked: snapshot.isLocked,
                                playing: playing, tally: tallyLabel, canControl: snapshot.canControlPlayback,
                                canFocus: snapshot.activeTabId != nil)
        if next != presentation {
            let previous = presentation
            presentation = next
            if next.captions != previous?.captions { layoutCaptions(next.captions) }
            updateToolbar(next)
            if next.locked != previous?.locked {
                if !next.locked { temporaryUnlock = false }
                ignoresMouseEvents = next.locked && !temporaryUnlock
                resetHover()
                if !ignoresMouseEvents, isVisible { updateHover(at: mouseLocationOutsideOfEventStream) }
            }
        }
        updateProgress(snapshot.cueProgress)
    }

    func setTemporaryUnlock(_ active: Bool) {
        let effective = active && (presentation?.locked == true)
        guard temporaryUnlock != effective else { return }
        temporaryUnlock = effective
        ignoresMouseEvents = (presentation?.locked == true) && !temporaryUnlock
        if let presentation {
            updateToolbar(presentation)
        }
        if temporaryUnlock {
            updateToolbarVisibility(immediate: true)
        } else {
            resetHover()
        }
    }

    private func layoutCaptions(_ captions: Captions) {
        let paragraph = NSMutableParagraphStyle()
        paragraph.alignment = .center
        paragraph.lineBreakMode = .byWordWrapping
        original.attributedStringValue = NSAttributedString(string: captions.original, attributes: [
            .font: NSFont.systemFont(ofSize: 22, weight: .semibold),
            .foregroundColor: primaryText,
            .kern: -0.33,
            .paragraphStyle: paragraph
        ])
        translation.stringValue = captions.translation
        translation.font = captions.promoted ? .systemFont(ofSize: 21, weight: .semibold) : .systemFont(ofSize: 17)
        translation.textColor = captions.promoted ? primaryText : secondaryText
        status.stringValue = captions.status

        let textInset: CGFloat = 29
        let textWidth = plateWidth - 2 * textInset
        let labels: [(NSTextField, CGFloat)] = [(status, 20), (translation, captions.promoted ? 29 : 24), (original, 30)]
        let bottomInset: CGFloat = 19
        var y = bottomInset
        for (label, lineHeight) in labels {
            label.isHidden = label.stringValue.isEmpty
            guard !label.isHidden else { continue }
            if y > bottomInset { y += 5 }
            let fitting = label.sizeThatFits(NSSize(width: textWidth, height: 6 * lineHeight))
            let height = min(6 * lineHeight, max(lineHeight, ceil(fitting.height)))
            label.frame = NSRect(x: textInset, y: y, width: textWidth, height: height)
            y += height
        }

        let contentHeight = y + 17
        let plateHeight = toolbarShown ? max(contentHeight, hoveredPlateHeightFloor) : contentHeight
        if toolbarShown {
            hoveredPlateHeightFloor = plateHeight
        }
        let extraY = floor((plateHeight - contentHeight) / 2)
        if extraY > 0 {
            for (label, _) in labels where !label.isHidden {
                label.frame.origin.y += extraY
            }
        }

        plate.place(in: NSRect(x: Self.sidePadding, y: bottomPadding, width: plateWidth, height: plateHeight))
        progressTrack.frame = CGRect(x: 24, y: 0, width: plateWidth - 48, height: 2)
        let height = plate.frame.maxY + toolbarGap + toolbarHeight + topPadding
        if frame.height != height {
            var newFrame = frame
            newFrame.size.height = height
            if let screen, newFrame.maxY > screen.visibleFrame.maxY {
                newFrame.origin.y = screen.visibleFrame.maxY - height
            }
            setFrame(newFrame, display: true)
        }
    }

    private func updateProgress(_ progress: Double?) {
        let width = (progressTrack.bounds.width * (progress ?? 0)).rounded()
        let hidden = progress == nil
        guard progressFill.frame.width != width || progressTrack.isHidden != hidden else { return }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        progressTrack.isHidden = hidden
        progressFill.frame = CGRect(x: 0, y: 0, width: width, height: 2)
        CATransaction.commit()
    }

    private func updateToolbar(_ next: Presentation) {
        tally.stringValue = next.tally
        tally.sizeToFit()
        let green = NSColor(srgbRed: 76/255, green: 195/255, blue: 138/255, alpha: 1)
        tallyDot.layer?.backgroundColor = (next.playing ? green : amber).cgColor
        playButton.configure(next.playing ? "暂停" : "播放", symbol: next.playing ? "pause.fill" : "play.fill", style: .playback)
        modeButton.configure(next.mode.label)
        if next.locked && temporaryUnlock {
            lockButton.configure("松开 ⌥ 恢复点穿 · 点此解锁", symbol: "lock.open.fill", style: .locked)
        } else {
            lockButton.configure(next.locked ? "已点穿" : "点穿锁定", symbol: next.locked ? "lock.fill" : "lock",
                                 style: next.locked ? .locked : .plain)
        }
        seekButton.isEnabled = next.canControl
        playButton.isEnabled = next.canControl
        focusButton.isEnabled = next.canFocus

        tallyDot.frame = NSRect(x: 11, y: (toolbarHeight - 5) / 2, width: 5, height: 5)
        tally.setFrameOrigin(NSPoint(x: tallyDot.frame.maxX + 5, y: (toolbarHeight - tally.frame.height) / 2))
        let items: [(NSView, NSSize, CGFloat)] = [
            (separators[0], NSSize(width: 1, height: 14), 6),
            (seekButton, seekButton.intrinsicContentSize, 6),
            (playButton, playButton.intrinsicContentSize, 4),
            (separators[1], NSSize(width: 1, height: 14), 6),
            (modeButton, modeButton.intrinsicContentSize, 6),
            (focusButton, focusButton.intrinsicContentSize, 4),
            (separators[2], NSSize(width: 1, height: 14), 6),
            (lockButton, lockButton.intrinsicContentSize, 6),
            (separators[3], NSSize(width: 1, height: 14), 6),
            (closeButton, closeButton.intrinsicContentSize, 6)
        ]
        var x = tallyDot.frame.maxX + 5 + max(50, ceil(tally.frame.width)) + 6
        for (item, size, spacing) in items {
            x += spacing
            item.frame = NSRect(x: x, y: (toolbarHeight - size.height) / 2, width: size.width, height: size.height)
            x += size.width
        }
        let width = x + 7
        microToolbar.place(in: NSRect(x: (frame.width - width) / 2, y: plate.frame.maxY + toolbarGap,
                                 width: width, height: toolbarHeight))
        root.interactiveRect = plate.frame.union(microToolbar.frame)
    }

    private func updateHover(at point: NSPoint?) {
        guard !ignoresMouseEvents else { return }
        let button: ToolbarPillButton?
        let withinPlate: Bool
        if let point {
            let toolbarRegion = microToolbar.frame.insetBy(dx: 0, dy: -toolbarGap)
            withinPlate = plate.frame.contains(point) || (toolbarShown && toolbarRegion.contains(point))
            button = toolbarShown ? microToolbar.inset.hitTest(microToolbar.convert(point, from: root)) as? ToolbarPillButton : nil
        } else {
            withinPlate = false
            button = nil
        }
        if hoveredButton !== button {
            hoveredButton?.isHovered = false
            hoveredButton = button
            button?.isHovered = true
        }

        if withinPlate {
            hoverExitTimer?.invalidate()
            hoverExitTimer = nil
            if !hovered {
                hovered = true
                updateToolbarVisibility()
            }
        } else if hovered, hoverExitTimer == nil {
            let timer = Timer(timeInterval: 0.18, repeats: false) { [weak self] _ in
                guard let self else { return }
                self.hoverExitTimer = nil
                self.hovered = false
                self.updateToolbarVisibility()
            }
            hoverExitTimer = timer
            RunLoop.main.add(timer, forMode: .common)
        }
    }

    private func resetHover() {
        hoverExitTimer?.invalidate()
        hoverExitTimer = nil
        hoveredButton?.isHovered = false
        hoveredButton = nil
        hovered = false
        updateToolbarVisibility(immediate: true)
    }

    private func updateToolbarVisibility(immediate: Bool = false) {
        let show = !ignoresMouseEvents && (alwaysShowControls || hovered || temporaryUnlock)
        guard toolbarShown != show || immediate else { return }
        toolbarShown = show
        if show {
            hoveredPlateHeightFloor = max(hoveredPlateHeightFloor, plate.frame.height)
        } else if hoveredPlateHeightFloor > 0 {
            hoveredPlateHeightFloor = 0
            if let presentation {
                layoutCaptions(presentation.captions)
                updateToolbar(presentation)
            }
        }
        microToolbar.isHidden = !show
        if immediate || !show {
            microToolbar.alphaValue = show ? 1 : 0
            return
        }
        NSAnimationContext.runAnimationGroup { context in
            context.duration = 0.14
            microToolbar.animator().alphaValue = 1
        }
    }

    override func orderOut(_ sender: Any?) {
        temporaryUnlock = false
        ignoresMouseEvents = presentation?.locked ?? false
        super.orderOut(sender)
        resetHover()
    }

    func resetPosition() {
        guard let screen = NSScreen.main else { center(); return }
        let visible = screen.visibleFrame
        let y = max(screen.frame.minY, visible.minY + 34 - bottomPadding)
        setFrameOrigin(NSPoint(x: visible.midX - frame.width / 2, y: y))
    }

    private func showContextMenu(with event: NSEvent) {
        let menu = NSMenu(title: "DuetSubOverlay")
        let hideItem = NSMenuItem(title: "隐藏字幕条 (⌃⌥D)", action: #selector(hideFromMenu), keyEquivalent: "")
        hideItem.target = self
        menu.addItem(hideItem)

        let lockTitle = presentation?.locked == true ? "解除点穿锁定 (⌃⌥L)" : "点穿锁定 (⌃⌥L)"
        let lockMenuItem = NSMenuItem(title: lockTitle, action: #selector(toggleLock), keyEquivalent: "")
        lockMenuItem.target = self
        menu.addItem(lockMenuItem)

        let resetItem = NSMenuItem(title: "重置位置", action: #selector(resetPositionFromMenu), keyEquivalent: "")
        resetItem.target = self
        menu.addItem(resetItem)

        menu.addItem(.separator())

        let quitItem = NSMenuItem(title: "彻底退出 DuetSubOverlay", action: #selector(quitFromMenu), keyEquivalent: "")
        quitItem.target = self
        menu.addItem(quitItem)

        NSMenu.popUpContextMenu(menu, with: event, for: root)
    }

    @objc private func seekBack() { onCommand?(.seekRelative(-5000)) }
    @objc private func togglePlayback() { onCommand?(.togglePlay) }
    @objc private func cycleMode() { onCycleMode?() }
    @objc private func focusTab() { onCommand?(.focusTab(nil)) }
    @objc private func toggleLock() { onToggleLock?() }
    @objc private func closeAction() {
        // When Option is held solely to escape click-through lock, hide instead of terminating the daemon.
        if !temporaryUnlock && NSEvent.modifierFlags.contains(.option) {
            onQuit?()
        } else {
            onHide?()
        }
    }
    @objc private func hideFromMenu() { onHide?() }
    @objc private func resetPositionFromMenu() { onResetPosition?() }
    @objc private func quitFromMenu() { onQuit?() }
}
