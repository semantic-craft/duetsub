import AppKit
import DuetSubOverlayCore

private let strings = OverlayStrings.current

private struct CaptionLines: Equatable {
    var top = ""
    var bottom = ""
    var status = ""
    let promoted: Bool

    init(_ snapshot: DiagnosticsSnapshot, includeStatus: Bool) {
        promoted = snapshot.displayMode == .translationOnly
        if let line = snapshot.activeLine {
            if !promoted { top = line.topText.trimmingCharacters(in: .whitespacesAndNewlines) }
            if snapshot.displayMode != .originalOnly {
                bottom = line.bottomText.trimmingCharacters(in: .whitespacesAndNewlines)
            }
            if includeStatus && top.isEmpty && bottom.isEmpty {
                status = strings.emptyTrack
            }
        } else if includeStatus {
            if snapshot.state != .active {
                status = snapshot.state.label
            } else if snapshot.timeMs == nil {
                status = strings.waitingForTime
            } else if snapshot.nextLine != nil {
                status = strings.waitingForLine
            } else {
                status = strings.noCaptions
            }
        }
    }

    var isEmpty: Bool { top.isEmpty && bottom.isEmpty && status.isEmpty }
}

private func makeCaptionAttributedString(
    _ text: String,
    font: NSFont,
    color: NSColor,
    kern: CGFloat = 0,
    shadowOpacity: CGFloat = 0
) -> NSAttributedString {
    let paragraph = NSMutableParagraphStyle()
    paragraph.alignment = .center
    paragraph.lineBreakMode = .byWordWrapping
    paragraph.lineHeightMultiple = 1.08

    var attrs: [NSAttributedString.Key: Any] = [
        .font: font,
        .foregroundColor: color,
        .paragraphStyle: paragraph
    ]
    if kern != 0 { attrs[.kern] = kern }
    if shadowOpacity > 0 {
        let shadow = NSShadow()
        shadow.shadowColor = NSColor.black.withAlphaComponent(shadowOpacity)
        shadow.shadowBlurRadius = 2.5
        shadow.shadowOffset = NSSize(width: 0, height: -1)
        attrs[.shadow] = shadow
    }
    return NSAttributedString(string: text, attributes: attrs)
}

private final class DesktopOverlayContentView: NSView {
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
        let area = NSTrackingArea(
            rect: interactiveRect,
            options: [.mouseEnteredAndExited, .mouseMoved, .activeAlways],
            owner: self,
            userInfo: nil
        )
        addTrackingArea(area)
        tracking = area
    }

    override func mouseEntered(with event: NSEvent) { mouseMoved(with: event) }
    override func mouseMoved(with event: NSEvent) { onPointer?(convert(event.locationInWindow, from: nil)) }
    override func mouseExited(with event: NSEvent) { onPointer?(nil) }
    override func rightMouseDown(with event: NSEvent) { onRightClick?(event) }
}

private final class NonActivatingPanel: NSPanel {
    private var semanticAccessibilityValue: String?

    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }

    func setSemanticAccessibilityValue(_ value: String) {
        guard semanticAccessibilityValue != value else { return }
        semanticAccessibilityValue = value
        setAccessibilityValue(value)
    }

    override func accessibilityValue() -> Any? {
        semanticAccessibilityValue ?? super.accessibilityValue()
    }
}

final class UnifiedSubtitleOverlay {
    var onCommand: ((CommandAction) -> Void)?
    var onCycleMode: (() -> Void)?
    var onToggleDock: (() -> Void)?
    var onToggleLock: (() -> Void)?
    var onHideDesktop: (() -> Void)?
    var onHidePip: (() -> Void)?
    var onResetPosition: (() -> Void)?
    var onQuit: (() -> Void)?

    private let alwaysShowControls: Bool
    private(set) var desktopVisible = false
    private(set) var pipOverlayActive = false

    // MARK: - PiP-attached transparent caption surface (layer 4, 100% click-through)
    private let pipCaptionWindow: NonActivatingPanel
    private let pipBackdrop = NSView()
    private let pipTopLabel = AccessibleTextField(wrappingLabelWithString: "")
    private let pipBottomLabel = AccessibleTextField(wrappingLabelWithString: "")

    private struct PipCaptionKey: Equatable {
        let lines: CaptionLines
        let pipFrame: DockRect
    }
    private var lastPipCaptionKey: PipCaptionKey?

    // MARK: - PiP-attached outside-frame hover control strip (layer 4, clickable)
    private let pipControlWindow: NonActivatingPanel
    private let pipControlStrip = OverlayControlStrip(context: .pip)
    private var pipControlsShown = false
    private var lastTrackedPipFrame: DockRect?
    private var pipSettledAfterMs: Double = 0
    private var pipHoverExitDeadlineMs: Double = 0
    private var lastPipStripPlacement: ControlStripPlacement = .above

    // MARK: - Standalone desktop bar (shares OverlayControlStrip + HUDSurface)
    private let desktopWindow: NonActivatingPanel
    private let desktopRoot = DesktopOverlayContentView()
    private let desktopPlate = HUDSurface(
        radius: 18,
        tint: NSColor(calibratedRed: 16/255, green: 17/255, blue: 21/255, alpha: 0.86),
        shadowOpacity: 0.36,
        shadowRadius: 18,
        shadowOffset: -8
    )
    private let desktopControlStrip = OverlayControlStrip(context: .desktop)
    private let desktopTopLabel = AccessibleTextField(wrappingLabelWithString: "")
    private let desktopBottomLabel = AccessibleTextField(wrappingLabelWithString: "")
    private let desktopStatusLabel = AccessibleTextField(wrappingLabelWithString: "")
    private let progressTrack = NSView()
    private let progressFill = CALayer()

    private let plateWidth: CGFloat
    private static let sidePadding: CGFloat = 60
    private let bottomPadding: CGFloat = 64
    private let topPadding: CGFloat = 36
    private let toolbarGap: CGFloat = 8

    private var lastDesktopLines: CaptionLines?
    private var lastDesktopStripState: ControlStripState?
    private var desktopHovered = false
    private var desktopTemporaryUnlock = false
    private var desktopToolbarShown = false
    private var desktopPlateHeightFloor: CGFloat = 0
    private var desktopHoverExitTimer: Timer?
    private var lastDesktopLocked = false
    private var lastDisplayMode: DisplayMode = .bilingual
    private var lastDockStatus: DockStatus = .waitingForPip

    init(controlsVisible: Bool) {
        alwaysShowControls = controlsVisible

        // 1. PiP transparent caption panel (level = floating + 1, click-through)
        let pipLevel = NSWindow.Level(rawValue: NSWindow.Level.floating.rawValue + 1)
        pipCaptionWindow = NonActivatingPanel(
            contentRect: NSRect(x: 0, y: 0, width: 320, height: 48),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        Self.configureOverlayPanel(
            pipCaptionWindow,
            level: pipLevel,
            clickThrough: true,
            id: OverlayAccessibilityID.pipCaptionPanel,
            label: strings.pipPanel,
            kind: .pipCaption
        )
        let pipCaptionRoot = NSView(frame: NSRect(x: 0, y: 0, width: 320, height: 48))
        pipCaptionRoot.wantsLayer = true
        pipCaptionRoot.layer?.backgroundColor = NSColor.clear.cgColor
        pipCaptionWindow.contentView = pipCaptionRoot

        pipBackdrop.wantsLayer = true
        pipBackdrop.layer?.backgroundColor = OverlayPalette.pipScrim.cgColor
        pipBackdrop.layer?.borderColor = OverlayPalette.pipRim.cgColor
        pipBackdrop.layer?.borderWidth = 0.5
        pipBackdrop.layer?.masksToBounds = true
        pipCaptionRoot.addSubview(pipBackdrop)

        Self.configurePipLabel(pipTopLabel, id: OverlayAccessibilityID.pipTopCaption, label: strings.pipTop)
        Self.configurePipLabel(pipBottomLabel, id: OverlayAccessibilityID.pipBottomCaption, label: strings.pipBottom)
        pipBackdrop.addSubview(pipTopLabel)
        pipBackdrop.addSubview(pipBottomLabel)

        // 2. PiP external hover control strip panel (level = floating + 1, clickable)
        pipControlWindow = NonActivatingPanel(
            contentRect: NSRect(x: 0, y: 0, width: 320, height: OverlayControlStrip.barHeight + 24),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        Self.configureOverlayPanel(
            pipControlWindow,
            level: pipLevel,
            clickThrough: false,
            id: OverlayAccessibilityID.pipControlPanel,
            label: strings.pipControls,
            kind: .pipControl
        )
        pipControlWindow.acceptsMouseMovedEvents = true
        let pipControlRoot = NSView(frame: pipControlWindow.contentRect(forFrameRect: pipControlWindow.frame))
        pipControlRoot.wantsLayer = true
        pipControlRoot.layer?.backgroundColor = NSColor.clear.cgColor
        pipControlRoot.clipsToBounds = false
        pipControlWindow.contentView = pipControlRoot
        pipControlRoot.addSubview(pipControlStrip)

        // 3. Standalone desktop bar panel
        let visibleWidth = NSScreen.main?.visibleFrame.width ?? 1000
        plateWidth = min(680, visibleWidth * 0.86, visibleWidth - 2 * Self.sidePadding)
        desktopWindow = NonActivatingPanel(
            contentRect: NSRect(x: 0, y: 0, width: plateWidth + 2 * Self.sidePadding, height: 152),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        Self.configureOverlayPanel(
            desktopWindow,
            level: .floating,
            clickThrough: false,
            id: OverlayAccessibilityID.desktopPanel,
            label: strings.desktopPanel,
            kind: .desktop
        )
        desktopWindow.isMovableByWindowBackground = true
        desktopWindow.acceptsMouseMovedEvents = true
        desktopWindow.contentView = desktopRoot

        desktopRoot.wantsLayer = true
        desktopRoot.clipsToBounds = false
        desktopRoot.onPointer = { [weak self] point in self?.updateDesktopHover(at: point) }
        desktopRoot.onRightClick = { [weak self] event in self?.showContextMenu(with: event, in: self?.desktopRoot) }
        desktopRoot.addSubview(desktopPlate)
        desktopRoot.addSubview(desktopControlStrip)
        desktopControlStrip.isHidden = true

        Self.configureDesktopLabel(
            desktopTopLabel,
            font: .systemFont(ofSize: 22, weight: .semibold),
            color: OverlayPalette.primaryText,
            id: OverlayAccessibilityID.desktopTopCaption,
            label: strings.desktopTop
        )
        Self.configureDesktopLabel(
            desktopBottomLabel,
            font: .systemFont(ofSize: 17),
            color: OverlayPalette.secondaryText,
            id: OverlayAccessibilityID.desktopBottomCaption,
            label: strings.desktopBottom
        )
        Self.configureDesktopLabel(
            desktopStatusLabel,
            font: .systemFont(ofSize: 14, weight: .medium),
            color: OverlayPalette.mutedText,
            id: OverlayAccessibilityID.desktopStatus,
            label: strings.desktopState
        )
        desktopPlate.inset.addSubview(desktopTopLabel)
        desktopPlate.inset.addSubview(desktopBottomLabel)
        desktopPlate.inset.addSubview(desktopStatusLabel)

        progressTrack.wantsLayer = true
        progressTrack.layer?.backgroundColor = NSColor.white.withAlphaComponent(0.10).cgColor
        progressTrack.isHidden = true
        progressFill.backgroundColor = OverlayPalette.amber.cgColor
        progressTrack.layer?.addSublayer(progressFill)
        desktopPlate.inset.addSubview(progressTrack)

        wireStrip(pipControlStrip, isPip: true)
        wireStrip(desktopControlStrip, isPip: false)
        resetDesktopPosition()
    }

    private func wireStrip(_ strip: OverlayControlStrip, isPip: Bool) {
        strip.onCommand = { [weak self] action in self?.onCommand?(action) }
        strip.onCycleMode = { [weak self] in self?.onCycleMode?() }
        strip.onToggleDock = { [weak self] in self?.onToggleDock?() }
        strip.onToggleLock = { [weak self] in self?.onToggleLock?() }
        strip.onHide = { [weak self] in
            if isPip { self?.onHidePip?() } else { self?.onHideDesktop?() }
        }
        strip.onQuit = { [weak self] in self?.onQuit?() }
        strip.onRightClick = { [weak self] event in
            self?.showContextMenu(with: event, in: strip)
        }
    }

    func setDesktopVisible(_ visible: Bool) {
        desktopVisible = visible
        if !visible {
            hideDesktopWindow()
        }
    }

    func setDesktopTemporaryUnlock(_ active: Bool) {
        let effective = active && lastDesktopLocked
        guard desktopTemporaryUnlock != effective else { return }
        desktopTemporaryUnlock = effective
        desktopWindow.ignoresMouseEvents = lastDesktopLocked && !desktopTemporaryUnlock
        if desktopTemporaryUnlock {
            updateDesktopToolbarVisibility(immediate: true)
        } else {
            resetDesktopHover()
        }
    }

    func resetDesktopPosition() {
        guard let screen = NSScreen.main else { desktopWindow.center(); return }
        let visible = screen.visibleFrame
        let y = max(screen.frame.minY, visible.minY + 34 - bottomPadding)
        desktopWindow.setFrameOrigin(NSPoint(x: visible.midX - desktopWindow.frame.width / 2, y: y))
    }

    func shutdown() {
        desktopHoverExitTimer?.invalidate()
        desktopHoverExitTimer = nil
        pipCaptionWindow.orderOut(nil)
        pipControlWindow.orderOut(nil)
        desktopWindow.orderOut(nil)
        updatePanelAccessibility(pipCaptionWindow, kind: .pipCaption, locked: false)
        updatePanelAccessibility(pipControlWindow, kind: .pipControl, locked: false)
        updatePanelAccessibility(desktopWindow, kind: .desktop, locked: lastDesktopLocked)
    }

    func render(
        snapshot: DiagnosticsSnapshot,
        pipFrameAX: DockRect?,
        pipCaptionsEnabled: Bool,
        nowMs: Double
    ) {
        lastDisplayMode = snapshot.displayMode
        lastDockStatus = snapshot.dockStatus
        let shouldAttachToPip = pipCaptionsEnabled && snapshot.state == .active && snapshot.pipActive && pipFrameAX != nil
        pipOverlayActive = shouldAttachToPip

        if shouldAttachToPip, let pipFrameAX {
            // Unified mode: when attached to PiP, suppress standalone desktop bar so there's never two bars at once.
            hideDesktopWindow()
            renderPipMode(snapshot: snapshot, pipFrameAX: pipFrameAX, nowMs: nowMs)
            return
        }

        hidePipWindows()
        if desktopVisible {
            renderDesktopMode(snapshot: snapshot)
        } else {
            hideDesktopWindow()
        }
    }

    // MARK: - PiP-Attached Mode

    private func renderPipMode(snapshot: DiagnosticsSnapshot, pipFrameAX: DockRect, nowMs: Double) {
        // Detect active drag/resize so the external control strip hides cleanly without trailing behind.
        if let prev = lastTrackedPipFrame, !prev.isWithin(pipFrameAX, tolerance: 1.5) {
            pipSettledAfterMs = nowMs + 220
            hidePipControlsImmediate()
        }
        lastTrackedPipFrame = pipFrameAX

        renderPipCaptionSurface(snapshot: snapshot, pipFrameAX: pipFrameAX)
        renderPipControlStrip(snapshot: snapshot, pipFrameAX: pipFrameAX, nowMs: nowMs)
    }

    private func renderPipCaptionSurface(snapshot: DiagnosticsSnapshot, pipFrameAX: DockRect) {
        let lines = CaptionLines(snapshot, includeStatus: false)
        guard !lines.isEmpty else {
            lastPipCaptionKey = nil
            pipTopLabel.setSemanticAccessibilityValue("")
            pipBottomLabel.setSemanticAccessibilityValue("")
            if pipCaptionWindow.isVisible { pipCaptionWindow.orderOut(nil) }
            updatePanelAccessibility(pipCaptionWindow, kind: .pipCaption, locked: false)
            return
        }

        let key = PipCaptionKey(lines: lines, pipFrame: pipFrameAX)
        guard key != lastPipCaptionKey || !pipCaptionWindow.isVisible else {
            updatePanelAccessibility(pipCaptionWindow, kind: .pipCaption, locked: false)
            return
        }
        lastPipCaptionKey = key

        let style = PipCaptionLayout.style(for: pipFrameAX)
        let topAttr = lines.top.isEmpty
            ? nil
            : makeCaptionAttributedString(
                lines.top,
                font: .systemFont(ofSize: style.topFontSize, weight: .semibold),
                color: OverlayPalette.pipTopText,
                shadowOpacity: 0.75
            )
        let bottomAttr = lines.bottom.isEmpty
            ? nil
            : makeCaptionAttributedString(
                lines.bottom,
                font: .systemFont(
                    ofSize: lines.promoted ? style.promotedFontSize : style.bottomFontSize,
                    weight: lines.promoted ? .semibold : .medium
                ),
                color: lines.promoted ? OverlayPalette.pipTopText : OverlayPalette.pipBottomText,
                shadowOpacity: 0.75
            )

        let maxW = CGFloat(style.maxTextWidth)
        let topSize = topAttr.map { Self.measurePipText($0, maxWidth: maxW) } ?? .zero
        let bottomSize = bottomAttr.map { Self.measurePipText($0, maxWidth: maxW) } ?? .zero
        let gap: CGFloat = (topAttr != nil && bottomAttr != nil) ? CGFloat(style.lineSpacing) : 0

        let textWidth = min(maxW, max(topSize.width, bottomSize.width))
        let padX = CGFloat(style.padX)
        let padY = CGFloat(style.padY)
        let contentWidth = ceil(textWidth) + 2 * padX
        let contentHeight = ceil(topSize.height + bottomSize.height + gap) + 2 * padY

        guard let primaryHeight = NSScreen.screens.first?.frame.height else {
            if pipCaptionWindow.isVisible { pipCaptionWindow.orderOut(nil) }
            return
        }

        let rect = PipCaptionLayout.panelFrameInAppKit(
            pipFrameAX: pipFrameAX,
            contentWidth: Double(contentWidth),
            contentHeight: Double(contentHeight),
            primaryScreenHeight: Double(primaryHeight)
        )
        let targetFrame = NSRect(x: rect.x, y: rect.y, width: rect.width, height: rect.height)
        pipCaptionWindow.setFrame(targetFrame, display: false)

        let bounds = NSRect(origin: .zero, size: targetFrame.size)
        pipBackdrop.frame = bounds
        pipBackdrop.layer?.cornerRadius = CGFloat(style.cornerRadius)

        let innerWidth = max(1, bounds.width - 2 * padX)
        var y = padY
        if let bottomAttr {
            pipBottomLabel.isHidden = false
            pipBottomLabel.attributedStringValue = bottomAttr
            pipBottomLabel.setSemanticAccessibilityValue(lines.bottom)
            let h = min(ceil(bottomSize.height), max(1, bounds.height - 2 * padY))
            pipBottomLabel.frame = NSRect(x: padX, y: y, width: innerWidth, height: h)
            y += h + gap
        } else {
            pipBottomLabel.isHidden = true
            pipBottomLabel.stringValue = ""
            pipBottomLabel.setSemanticAccessibilityValue("")
        }

        if let topAttr {
            pipTopLabel.isHidden = false
            pipTopLabel.attributedStringValue = topAttr
            pipTopLabel.setSemanticAccessibilityValue(lines.top)
            let h = min(ceil(topSize.height), max(1, bounds.height - padY - y))
            pipTopLabel.frame = NSRect(x: padX, y: y, width: innerWidth, height: h)
        } else {
            pipTopLabel.isHidden = true
            pipTopLabel.stringValue = ""
            pipTopLabel.setSemanticAccessibilityValue("")
        }

        if !pipCaptionWindow.isVisible {
            pipCaptionWindow.orderFrontRegardless()
        }
        updatePanelAccessibility(pipCaptionWindow, kind: .pipCaption, locked: false)
    }

    private func renderPipControlStrip(snapshot: DiagnosticsSnapshot, pipFrameAX: DockRect, nowMs: Double) {
        guard let primaryHeight = NSScreen.screens.first?.frame.height else {
            hidePipControlsImmediate()
            return
        }

        let compact = PipCaptionLayout.isCompactControlStrip(for: pipFrameAX)
        let playing = snapshot.paused == false
        let tallyLabel = snapshot.paused == true ? strings.paused : (snapshot.siteLabel ?? snapshot.state.label)
        let stripState = ControlStripState(
            context: .pip,
            compact: compact,
            displayMode: snapshot.displayMode,
            playing: playing,
            siteLabel: snapshot.siteLabel,
            tally: tallyLabel,
            canControl: snapshot.canControlPlayback,
            canFocus: snapshot.activeTabId != nil,
            locked: false,
            temporaryUnlock: false,
            dockEnabled: snapshot.dockEnabled,
            dockStatus: snapshot.dockStatus
        )
        let stripWidth = pipControlStrip.apply(stripState)
        let stripHeight = OverlayControlStrip.barHeight

        let screenBoundsAX = Self.screenVisibleBoundsAX(containing: pipFrameAX, primaryHeight: primaryHeight)
        let layout = PipCaptionLayout.controlStripFrameInAppKit(
            pipFrameAX: pipFrameAX,
            stripWidth: Double(stripWidth),
            stripHeight: Double(stripHeight),
            dockStatus: snapshot.dockStatus,
            screenVisibleAX: screenBoundsAX,
            primaryScreenHeight: Double(primaryHeight)
        )
        lastPipStripPlacement = layout.placement

        // Add subtle shadow padding around the strip inside the transparent control panel.
        let shadowPadX: CGFloat = 14
        let shadowPadY: CGFloat = 12
        let panelFrame = NSRect(
            x: layout.frameAppKit.x - Double(shadowPadX),
            y: layout.frameAppKit.y - Double(shadowPadY),
            width: layout.frameAppKit.width + Double(2 * shadowPadX),
            height: layout.frameAppKit.height + Double(2 * shadowPadY)
        )
        if pipControlWindow.frame != panelFrame {
            pipControlWindow.setFrame(panelFrame, display: false)
        }
        pipControlStrip.frame = NSRect(x: shadowPadX, y: shadowPadY, width: stripWidth, height: stripHeight)

        let shouldShow: Bool
        if alwaysShowControls {
            shouldShow = true
        } else if nowMs < pipSettledAfterMs {
            shouldShow = false
        } else {
            let pointer = NSEvent.mouseLocation
            let pipRectAppKit = NSRect(
                x: pipFrameAX.x,
                y: Double(primaryHeight) - (pipFrameAX.y + pipFrameAX.height),
                width: pipFrameAX.width,
                height: pipFrameAX.height
            )
            let stripRectAppKit = NSRect(
                x: layout.frameAppKit.x,
                y: layout.frameAppKit.y,
                width: layout.frameAppKit.width,
                height: layout.frameAppKit.height
            )
            let insidePip = pipRectAppKit.insetBy(dx: -10, dy: -10).contains(pointer)
            let insideStripOrBridge: Bool
            if pipControlsShown {
                let bridge = stripRectAppKit.union(
                    NSRect(
                        x: stripRectAppKit.minX,
                        y: layout.placement == .above ? pipRectAppKit.maxY - 8 : stripRectAppKit.maxY - 2,
                        width: stripRectAppKit.width,
                        height: 22
                    )
                )
                insideStripOrBridge = bridge.insetBy(dx: -10, dy: -8).contains(pointer)
            } else {
                insideStripOrBridge = false
            }

            if insidePip || insideStripOrBridge {
                pipHoverExitDeadlineMs = nowMs + 240
                shouldShow = true
            } else if pipControlsShown && nowMs < pipHoverExitDeadlineMs {
                shouldShow = true
            } else {
                shouldShow = false
            }
        }

        if shouldShow {
            if !pipControlsShown || !pipControlWindow.isVisible {
                pipControlsShown = true
                if !alwaysShowControls {
                    pipControlWindow.alphaValue = 0
                    pipControlWindow.orderFrontRegardless()
                    NSAnimationContext.runAnimationGroup { ctx in
                        ctx.duration = 0.14
                        pipControlWindow.animator().alphaValue = 1
                    }
                } else {
                    pipControlWindow.alphaValue = 1
                    pipControlWindow.orderFrontRegardless()
                }
            }
        } else if pipControlsShown || pipControlWindow.isVisible {
            hidePipControlsImmediate()
        }
        updatePanelAccessibility(pipControlWindow, kind: .pipControl, locked: false)
    }

    private func hidePipControlsImmediate() {
        pipControlsShown = false
        pipControlStrip.updateHover(at: nil)
        if pipControlWindow.isVisible {
            pipControlWindow.orderOut(nil)
        }
        updatePanelAccessibility(pipControlWindow, kind: .pipControl, locked: false)
    }

    private func hidePipWindows() {
        lastPipCaptionKey = nil
        lastTrackedPipFrame = nil
        pipTopLabel.setSemanticAccessibilityValue("")
        pipBottomLabel.setSemanticAccessibilityValue("")
        if pipCaptionWindow.isVisible { pipCaptionWindow.orderOut(nil) }
        updatePanelAccessibility(pipCaptionWindow, kind: .pipCaption, locked: false)
        hidePipControlsImmediate()
    }

    // MARK: - Standalone Desktop Mode

    private func renderDesktopMode(snapshot: DiagnosticsSnapshot) {
        let lines = CaptionLines(snapshot, includeStatus: true)
        let playing = snapshot.paused == false
        let tallyLabel = snapshot.paused == true ? strings.paused : (snapshot.siteLabel ?? snapshot.state.label)
        let stripState = ControlStripState(
            context: .desktop,
            compact: false,
            displayMode: snapshot.displayMode,
            playing: playing,
            siteLabel: snapshot.siteLabel,
            tally: tallyLabel,
            canControl: snapshot.canControlPlayback,
            canFocus: snapshot.activeTabId != nil,
            locked: snapshot.isLocked,
            temporaryUnlock: desktopTemporaryUnlock,
            dockEnabled: snapshot.dockEnabled,
            dockStatus: snapshot.dockStatus
        )

        if lines != lastDesktopLines {
            lastDesktopLines = lines
            layoutDesktopCaptions(lines)
        }
        if stripState != lastDesktopStripState {
            let lockedChanged = stripState.locked != lastDesktopLocked
            lastDesktopStripState = stripState
            lastDesktopLocked = stripState.locked
            let stripWidth = desktopControlStrip.apply(stripState)
            desktopControlStrip.frame = NSRect(
                x: (desktopWindow.frame.width - stripWidth) / 2,
                y: desktopPlate.frame.maxY + toolbarGap,
                width: stripWidth,
                height: OverlayControlStrip.barHeight
            )
            desktopRoot.interactiveRect = desktopPlate.frame.union(desktopControlStrip.frame)
            if lockedChanged {
                if !stripState.locked { desktopTemporaryUnlock = false }
                desktopWindow.ignoresMouseEvents = stripState.locked && !desktopTemporaryUnlock
                resetDesktopHover()
                if !desktopWindow.ignoresMouseEvents, desktopWindow.isVisible {
                    updateDesktopHover(at: desktopWindow.mouseLocationOutsideOfEventStream)
                }
            }
        }

        updateDesktopProgress(snapshot.cueProgress)
        if !desktopWindow.isVisible {
            desktopWindow.orderFrontRegardless()
            updateDesktopToolbarVisibility(immediate: true)
        }
        updatePanelAccessibility(desktopWindow, kind: .desktop, locked: snapshot.isLocked)
    }

    private func layoutDesktopCaptions(_ lines: CaptionLines) {
        desktopTopLabel.attributedStringValue = makeCaptionAttributedString(
            lines.top,
            font: .systemFont(ofSize: 22, weight: .semibold),
            color: OverlayPalette.primaryText,
            kern: -0.33
        )
        desktopTopLabel.setSemanticAccessibilityValue(lines.top)
        desktopBottomLabel.stringValue = lines.bottom
        desktopBottomLabel.font = lines.promoted ? .systemFont(ofSize: 21, weight: .semibold) : .systemFont(ofSize: 17)
        desktopBottomLabel.textColor = lines.promoted ? OverlayPalette.primaryText : OverlayPalette.secondaryText
        desktopBottomLabel.setSemanticAccessibilityValue(lines.bottom)
        desktopStatusLabel.stringValue = lines.status
        desktopStatusLabel.setSemanticAccessibilityValue(lines.status)

        let textInset: CGFloat = 29
        let textWidth = plateWidth - 2 * textInset
        let labels: [(NSTextField, CGFloat)] = [
            (desktopStatusLabel, 20),
            (desktopBottomLabel, lines.promoted ? 29 : 24),
            (desktopTopLabel, 30)
        ]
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
        let plateHeight = desktopToolbarShown ? max(contentHeight, desktopPlateHeightFloor) : contentHeight
        if desktopToolbarShown { desktopPlateHeightFloor = plateHeight }
        let extraY = floor((plateHeight - contentHeight) / 2)
        if extraY > 0 {
            for (label, _) in labels where !label.isHidden {
                label.frame.origin.y += extraY
            }
        }

        desktopPlate.place(in: NSRect(x: Self.sidePadding, y: bottomPadding, width: plateWidth, height: plateHeight))
        progressTrack.frame = CGRect(x: 24, y: 0, width: plateWidth - 48, height: 2)
        let totalHeight = desktopPlate.frame.maxY + toolbarGap + OverlayControlStrip.barHeight + topPadding
        if desktopWindow.frame.height != totalHeight {
            var newFrame = desktopWindow.frame
            newFrame.size.height = totalHeight
            if let screen = desktopWindow.screen, newFrame.maxY > screen.visibleFrame.maxY {
                newFrame.origin.y = screen.visibleFrame.maxY - totalHeight
            }
            desktopWindow.setFrame(newFrame, display: true)
        }
        let stripWidth = desktopControlStrip.fittedWidth
        desktopControlStrip.frame = NSRect(
            x: (desktopWindow.frame.width - stripWidth) / 2,
            y: desktopPlate.frame.maxY + toolbarGap,
            width: stripWidth,
            height: OverlayControlStrip.barHeight
        )
        desktopRoot.interactiveRect = desktopPlate.frame.union(desktopControlStrip.frame)
    }

    private func updateDesktopProgress(_ progress: Double?) {
        let width = (progressTrack.bounds.width * (progress ?? 0)).rounded()
        let hidden = progress == nil
        guard progressFill.frame.width != width || progressTrack.isHidden != hidden else { return }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        progressTrack.isHidden = hidden
        progressFill.frame = CGRect(x: 0, y: 0, width: width, height: 2)
        CATransaction.commit()
    }

    private func updateDesktopHover(at point: NSPoint?) {
        guard !desktopWindow.ignoresMouseEvents else { return }
        let withinPlate: Bool
        if let point {
            let toolbarRegion = desktopControlStrip.frame.insetBy(dx: 0, dy: -toolbarGap)
            withinPlate = desktopPlate.frame.contains(point) || (desktopToolbarShown && toolbarRegion.contains(point))
            if desktopToolbarShown {
                desktopControlStrip.updateHover(at: desktopControlStrip.convert(point, from: desktopRoot))
            } else {
                desktopControlStrip.updateHover(at: nil)
            }
        } else {
            withinPlate = false
            desktopControlStrip.updateHover(at: nil)
        }

        if withinPlate {
            desktopHoverExitTimer?.invalidate()
            desktopHoverExitTimer = nil
            if !desktopHovered {
                desktopHovered = true
                updateDesktopToolbarVisibility()
            }
        } else if desktopHovered, desktopHoverExitTimer == nil {
            let timer = Timer(timeInterval: 0.18, repeats: false) { [weak self] _ in
                guard let self else { return }
                self.desktopHoverExitTimer = nil
                self.desktopHovered = false
                self.updateDesktopToolbarVisibility()
            }
            desktopHoverExitTimer = timer
            RunLoop.main.add(timer, forMode: .common)
        }
    }

    private func resetDesktopHover() {
        desktopHoverExitTimer?.invalidate()
        desktopHoverExitTimer = nil
        desktopControlStrip.updateHover(at: nil)
        desktopHovered = false
        updateDesktopToolbarVisibility(immediate: true)
    }

    private func updateDesktopToolbarVisibility(immediate: Bool = false) {
        let show = !desktopWindow.ignoresMouseEvents && (alwaysShowControls || desktopHovered || desktopTemporaryUnlock)
        guard desktopToolbarShown != show || immediate else { return }
        desktopToolbarShown = show
        if show {
            desktopPlateHeightFloor = max(desktopPlateHeightFloor, desktopPlate.frame.height)
        } else if desktopPlateHeightFloor > 0 {
            desktopPlateHeightFloor = 0
            if let lines = lastDesktopLines {
                layoutDesktopCaptions(lines)
            }
        }
        desktopControlStrip.isHidden = !show
        if immediate || !show {
            desktopControlStrip.alphaValue = show ? 1 : 0
            return
        }
        NSAnimationContext.runAnimationGroup { context in
            context.duration = 0.14
            desktopControlStrip.animator().alphaValue = 1
        }
    }

    private func hideDesktopWindow() {
        desktopTemporaryUnlock = false
        desktopWindow.ignoresMouseEvents = lastDesktopLocked
        if desktopWindow.isVisible {
            desktopWindow.orderOut(nil)
        }
        resetDesktopHover()
        updatePanelAccessibility(desktopWindow, kind: .desktop, locked: lastDesktopLocked)
    }

    private func updatePanelAccessibility(
        _ panel: NonActivatingPanel,
        kind: OverlayAccessibilityValue.PanelKind,
        locked: Bool
    ) {
        panel.setSemanticAccessibilityValue(
            OverlayAccessibilityValue.panelSummary(
                kind: kind,
                visible: panel.isVisible,
                displayMode: lastDisplayMode,
                locked: locked,
                dockStatus: lastDockStatus
            )
        )
    }

    // MARK: - Context Menu

    private func showContextMenu(with event: NSEvent, in view: NSView?) {
        guard let view else { return }
        let menu = NSMenu(title: "DuetSubOverlay")
        if pipOverlayActive {
            addMenuItem(strings.hidePip, action: #selector(menuHidePip), to: menu)
            addMenuItem(strings.toggleDock, action: #selector(menuToggleDock), to: menu)
        } else {
            addMenuItem(strings.hideMenu, action: #selector(menuHideDesktop), to: menu)
            addMenuItem(lastDesktopLocked ? strings.unlockMenu : strings.lockMenu, action: #selector(menuToggleLock), to: menu)
            addMenuItem(strings.resetPosition, action: #selector(menuResetPosition), to: menu)
        }
        menu.addItem(.separator())
        addMenuItem(strings.quitOverlay, action: #selector(menuQuit), to: menu)
        NSMenu.popUpContextMenu(menu, with: event, for: view)
    }

    private func addMenuItem(_ title: String, action: Selector, to menu: NSMenu) {
        let item = NSMenuItem(title: title, action: action, keyEquivalent: "")
        item.target = self
        menu.addItem(item)
    }

    @objc private func menuHidePip() { onHidePip?() }
    @objc private func menuHideDesktop() { onHideDesktop?() }
    @objc private func menuToggleDock() { onToggleDock?() }
    @objc private func menuToggleLock() { onToggleLock?() }
    @objc private func menuResetPosition() { onResetPosition?() }
    @objc private func menuQuit() { onQuit?() }

    // MARK: - Helpers

    private static func configureOverlayPanel(
        _ panel: NonActivatingPanel,
        level: NSWindow.Level,
        clickThrough: Bool,
        id: OverlayAccessibilityID,
        label: String,
        kind: OverlayAccessibilityValue.PanelKind
    ) {
        panel.isReleasedWhenClosed = false
        panel.isFloatingPanel = true
        panel.hidesOnDeactivate = false
        panel.level = level
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle, .stationary]
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.ignoresMouseEvents = clickThrough
        panel.animationBehavior = .none
        panel.setAccessibilityIdentifier(id.rawValue)
        panel.setAccessibilityLabel(label)
        panel.setSemanticAccessibilityValue(
            OverlayAccessibilityValue.panelSummary(
                kind: kind,
                visible: false,
                displayMode: .bilingual,
                locked: false,
                dockStatus: .waitingForPip
            )
        )
    }

    private static func configurePipLabel(_ field: AccessibleTextField, id: OverlayAccessibilityID, label: String) {
        field.isEditable = false
        field.isSelectable = false
        field.isBezeled = false
        field.drawsBackground = false
        field.backgroundColor = .clear
        field.alignment = .center
        field.lineBreakMode = .byWordWrapping
        field.maximumNumberOfLines = 2
        field.cell?.truncatesLastVisibleLine = true
        field.setAccessibilityIdentifier(id.rawValue)
        field.setAccessibilityLabel(label)
        field.setSemanticAccessibilityValue("")
    }

    private static func configureDesktopLabel(
        _ field: AccessibleTextField,
        font: NSFont,
        color: NSColor,
        id: OverlayAccessibilityID,
        label: String
    ) {
        field.font = font
        field.textColor = color
        field.alignment = .center
        field.isSelectable = false
        field.maximumNumberOfLines = 6
        field.setAccessibilityIdentifier(id.rawValue)
        field.setAccessibilityLabel(label)
        field.setSemanticAccessibilityValue("")
    }

    private static func measurePipText(_ attributed: NSAttributedString, maxWidth: CGFloat) -> CGSize {
        let rect = attributed.boundingRect(
            with: NSSize(width: maxWidth, height: .greatestFiniteMagnitude),
            options: [.usesLineFragmentOrigin, .usesFontLeading]
        )
        let font = attributed.attribute(.font, at: 0, effectiveRange: nil) as? NSFont ?? .systemFont(ofSize: 15)
        let lineHeight = ceil((font.ascender - font.descender + font.leading) * 1.12)
        let maxTwoLines = ceil(lineHeight * 2 + 2)
        return CGSize(
            width: min(maxWidth, ceil(rect.width) + 4),
            height: min(maxTwoLines, ceil(rect.height) + 2)
        )
    }

    private static func screenVisibleBoundsAX(containing frame: DockRect, primaryHeight: CGFloat) -> DockScreenBounds? {
        let centerX = frame.x + frame.width / 2.0
        let centerY = frame.y + frame.height / 2.0
        for screen in NSScreen.screens {
            let axFull = DockScreenBounds(
                x: Double(screen.frame.origin.x),
                y: Double(primaryHeight - (screen.frame.origin.y + screen.frame.size.height)),
                width: Double(screen.frame.size.width),
                height: Double(screen.frame.size.height)
            )
            if centerX >= axFull.x && centerX <= axFull.x + axFull.width &&
                centerY >= axFull.y && centerY <= axFull.y + axFull.height {
                let vf = screen.visibleFrame
                return DockScreenBounds(
                    x: Double(vf.origin.x),
                    y: Double(primaryHeight - (vf.origin.y + vf.size.height)),
                    width: Double(vf.size.width),
                    height: Double(vf.size.height)
                )
            }
        }
        guard let vf = NSScreen.main?.visibleFrame else { return nil }
        return DockScreenBounds(
            x: Double(vf.origin.x),
            y: Double(primaryHeight - (vf.origin.y + vf.size.height)),
            width: Double(vf.size.width),
            height: Double(vf.size.height)
        )
    }
}
