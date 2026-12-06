import AppKit
import DuetSubOverlayCore

final class PipCaptionPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }

    private let backdrop = NSView()
    private let topLabel = NSTextField(wrappingLabelWithString: "")
    private let bottomLabel = NSTextField(wrappingLabelWithString: "")

    private struct RenderKey: Equatable {
        let topText: String
        let bottomText: String
        let promoted: Bool
        let pipFrame: DockRect
    }

    private var lastKey: RenderKey?

    private static let backdropColor = NSColor(calibratedRed: 8/255, green: 10/255, blue: 14/255, alpha: 0.54)
    private static let rimColor = NSColor.white.withAlphaComponent(0.08)
    private static let topColor = NSColor(srgbRed: 1, green: 1, blue: 1, alpha: 0.98)
    private static let bottomColor = NSColor(srgbRed: 248/255, green: 244/255, blue: 234/255, alpha: 0.93)

    init() {
        super.init(
            contentRect: NSRect(x: 0, y: 0, width: 320, height: 48),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        isReleasedWhenClosed = false
        isFloatingPanel = true
        hidesOnDeactivate = false
        level = NSWindow.Level(rawValue: NSWindow.Level.floating.rawValue + 1)
        collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle, .stationary]
        isOpaque = false
        backgroundColor = .clear
        hasShadow = false
        ignoresMouseEvents = true
        animationBehavior = .none

        let root = NSView(frame: NSRect(x: 0, y: 0, width: 320, height: 48))
        root.wantsLayer = true
        root.layer?.backgroundColor = NSColor.clear.cgColor
        contentView = root

        backdrop.wantsLayer = true
        backdrop.layer?.backgroundColor = Self.backdropColor.cgColor
        backdrop.layer?.borderColor = Self.rimColor.cgColor
        backdrop.layer?.borderWidth = 0.5
        backdrop.layer?.masksToBounds = true
        root.addSubview(backdrop)

        configureLabel(topLabel)
        configureLabel(bottomLabel)
        backdrop.addSubview(topLabel)
        backdrop.addSubview(bottomLabel)
    }

    func render(snapshot: DiagnosticsSnapshot, pipFrame: DockRect?) {
        guard let pipFrame,
              snapshot.state == .active,
              snapshot.pipActive,
              let line = snapshot.activeLine else {
            hideIfNeeded()
            return
        }

        let promoted = snapshot.displayMode == .translationOnly
        let topText = promoted ? "" : line.topText.trimmingCharacters(in: .whitespacesAndNewlines)
        let bottomText = snapshot.displayMode == .originalOnly
            ? ""
            : line.bottomText.trimmingCharacters(in: .whitespacesAndNewlines)

        guard !topText.isEmpty || !bottomText.isEmpty else {
            hideIfNeeded()
            return
        }

        let key = RenderKey(topText: topText, bottomText: bottomText, promoted: promoted, pipFrame: pipFrame)
        guard key != lastKey || !isVisible else { return }
        lastKey = key

        let style = PipCaptionLayout.style(for: pipFrame)
        let topAttr = topText.isEmpty
            ? nil
            : makeAttributedString(
                topText,
                font: .systemFont(ofSize: style.topFontSize, weight: .semibold),
                color: Self.topColor
            )
        let bottomAttr = bottomText.isEmpty
            ? nil
            : makeAttributedString(
                bottomText,
                font: .systemFont(ofSize: promoted ? style.promotedFontSize : style.bottomFontSize, weight: promoted ? .semibold : .medium),
                color: promoted ? Self.topColor : Self.bottomColor
            )

        let maxW = CGFloat(style.maxTextWidth)
        let topSize = topAttr.map { measure($0, maxWidth: maxW) } ?? .zero
        let bottomSize = bottomAttr.map { measure($0, maxWidth: maxW) } ?? .zero
        let gap: CGFloat = (topAttr != nil && bottomAttr != nil) ? CGFloat(style.lineSpacing) : 0

        let textWidth = min(maxW, max(topSize.width, bottomSize.width))
        let padX = CGFloat(style.padX)
        let padY = CGFloat(style.padY)
        let contentWidth = ceil(textWidth) + 2 * padX
        let contentHeight = ceil(topSize.height + bottomSize.height + gap) + 2 * padY

        guard let primaryHeight = NSScreen.screens.first?.frame.height else {
            hideIfNeeded()
            return
        }

        let panelRect = PipCaptionLayout.panelFrameInAppKit(
            pipFrameAX: pipFrame,
            contentWidth: Double(contentWidth),
            contentHeight: Double(contentHeight),
            primaryScreenHeight: Double(primaryHeight)
        )

        let targetFrame = NSRect(
            x: panelRect.x,
            y: panelRect.y,
            width: panelRect.width,
            height: panelRect.height
        )
        setFrame(targetFrame, display: false)

        let bounds = NSRect(origin: .zero, size: targetFrame.size)
        backdrop.frame = bounds
        backdrop.layer?.cornerRadius = CGFloat(style.cornerRadius)

        let innerWidth = max(1, bounds.width - 2 * padX)
        var y = padY
        if let bottomAttr {
            bottomLabel.isHidden = false
            bottomLabel.attributedStringValue = bottomAttr
            let h = min(ceil(bottomSize.height), max(1, bounds.height - 2 * padY))
            bottomLabel.frame = NSRect(x: padX, y: y, width: innerWidth, height: h)
            y += h + gap
        } else {
            bottomLabel.isHidden = true
            bottomLabel.stringValue = ""
        }

        if let topAttr {
            topLabel.isHidden = false
            topLabel.attributedStringValue = topAttr
            let available = max(1, bounds.height - padY - y)
            let h = min(ceil(topSize.height), available)
            topLabel.frame = NSRect(x: padX, y: y, width: innerWidth, height: h)
        } else {
            topLabel.isHidden = true
            topLabel.stringValue = ""
        }

        if !isVisible {
            orderFrontRegardless()
        }
    }

    func hideIfNeeded() {
        lastKey = nil
        if isVisible {
            orderOut(nil)
        }
    }

    private func configureLabel(_ field: NSTextField) {
        field.isEditable = false
        field.isSelectable = false
        field.isBezeled = false
        field.drawsBackground = false
        field.backgroundColor = .clear
        field.alignment = .center
        field.lineBreakMode = .byWordWrapping
        field.maximumNumberOfLines = 2
        field.cell?.truncatesLastVisibleLine = true
    }

    private func makeAttributedString(_ text: String, font: NSFont, color: NSColor) -> NSAttributedString {
        let paragraph = NSMutableParagraphStyle()
        paragraph.alignment = .center
        paragraph.lineBreakMode = .byWordWrapping
        paragraph.lineHeightMultiple = 1.08

        let shadow = NSShadow()
        shadow.shadowColor = NSColor.black.withAlphaComponent(0.75)
        shadow.shadowBlurRadius = 2.5
        shadow.shadowOffset = NSSize(width: 0, height: -1)

        return NSAttributedString(string: text, attributes: [
            .font: font,
            .foregroundColor: color,
            .paragraphStyle: paragraph,
            .shadow: shadow
        ])
    }

    private func measure(_ attributed: NSAttributedString, maxWidth: CGFloat) -> CGSize {
        let rect = attributed.boundingRect(
            with: NSSize(width: maxWidth, height: .greatestFiniteMagnitude),
            options: [.usesLineFragmentOrigin, .usesFontLeading]
        )
        // Account for 2-line maximum cap so panel height matches NSTextField rendering.
        let font = attributed.attribute(.font, at: 0, effectiveRange: nil) as? NSFont ?? .systemFont(ofSize: 15)
        let lineHeight = ceil((font.ascender - font.descender + font.leading) * 1.12)
        let maxTwoLines = ceil(lineHeight * 2 + 2)
        return CGSize(
            width: min(maxWidth, ceil(rect.width) + 4),
            height: min(maxTwoLines, ceil(rect.height) + 2)
        )
    }
}
