import AppKit
import Darwin
import DuetSubOverlayCore

struct OverlayOptions {
    var sessionFile = SessionDiscovery.defaultPath()
    var diagnosticsFile: String?
    var controlsVisible = false

    init?(arguments: [String]) {
        var iterator = arguments.makeIterator()
        while let arg = iterator.next() {
            switch arg {
            case "--session-file":
                guard let path = iterator.next(), !path.isEmpty, !path.hasPrefix("--") else { return nil }
                sessionFile = path
            case "--diagnostics-file":
                guard let path = iterator.next(), !path.isEmpty, !path.hasPrefix("--") else { return nil }
                diagnosticsFile = path
            case "--controls-visible":
                controlsVisible = true
            default:
                return nil
            }
        }
    }

    static let usage = "Usage: DuetSubOverlay [--session-file <path>] [--diagnostics-file <path>] [--controls-visible]"
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    private let options: OverlayOptions
    private let model = OverlayViewModel()
    private var panel: SubtitlePanel!
    private var client: WebSocketClient!
    private var watcher: SessionFileWatcher!
    private var timer: Timer?
    private var statusItem: NSStatusItem?
    private let summaryItem = NSMenuItem(title: "", action: nil, keyEquivalent: "")
    private let lockItem = NSMenuItem(title: "点穿锁定", action: nil, keyEquivalent: "")
    private var modeItems: [NSMenuItem] = []
    private var signals: [DispatchSourceSignal] = []
    private var lastWritten: DiagnosticsSnapshot?
    private var lastWriteMs = -Double.infinity
    private var retryDiagnosticsAfterMs = -Double.infinity
    private var diagnosticsErrorReported = false

    init(options: OverlayOptions) { self.options = options }

    func applicationDidFinishLaunching(_ notification: Notification) {
        panel = SubtitlePanel(controlsVisible: options.controlsVisible)
        panel.onCommand = { [weak self] action in self?.send(action) }
        panel.onCycleMode = { [weak self] in
            self?.model.cycleDisplayMode()
            self?.refresh()
        }
        panel.onToggleLock = { [weak self] in self?.toggleLock() }
        createMenu()
        client = WebSocketClient(onStateChange: { [weak self] state in
            self?.model.setConnectionState(state)
            self?.refresh()
        }, onMessage: { [weak self] message in
            self?.model.receive(message, nowPerfMs: Self.monotonicMs, nowEpochMs: Date().timeIntervalSince1970 * 1000)
            self?.refresh()
        })
        watcher = SessionFileWatcher(file: fileURL(options.sessionFile)) { [weak self] record in
            self?.client.updateSession(record)
        }
        watcher.start()
        installSignalHandlers()
        refresh()
        showPanel()

        let timer = Timer(timeInterval: 1.0 / 30, repeats: true) { [weak self] _ in self?.refresh() }
        self.timer = timer
        RunLoop.main.add(timer, forMode: .common)
    }

    func applicationWillTerminate(_ notification: Notification) {
        timer?.invalidate()
        watcher?.stop()
        client?.stop()
        signals.forEach { $0.cancel() }
        panel?.orderOut(nil)
        if let statusItem { NSStatusBar.system.removeStatusItem(statusItem) }
    }

    private static var monotonicMs: Double { ProcessInfo.processInfo.systemUptime * 1000 }

    private func fileURL(_ path: String) -> URL {
        URL(fileURLWithPath: (path as NSString).expandingTildeInPath)
    }

    private func createMenu() {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        item.button?.title = "DS"
        item.button?.toolTip = "DuetSub"
        item.button?.setAccessibilityLabel("DuetSub")
        let menu = NSMenu(title: "DuetSub")
        menu.addItem(summaryItem)
        menu.addItem(.separator())

        let modeMenu = NSMenu(title: "显示模式")
        for (index, mode) in DisplayMode.allCases.enumerated() {
            let modeItem = NSMenuItem(title: mode.label, action: #selector(selectMode(_:)), keyEquivalent: "")
            modeItem.target = self
            modeItem.tag = index
            modeMenu.addItem(modeItem)
            modeItems.append(modeItem)
        }
        let parent = NSMenuItem(title: "显示模式", action: nil, keyEquivalent: "")
        menu.addItem(parent)
        menu.setSubmenu(modeMenu, for: parent)
        lockItem.action = #selector(toggleLock)
        lockItem.target = self
        menu.addItem(lockItem)
        addMenuItem("重置位置", action: #selector(resetPosition), to: menu)
        addMenuItem("显示/隐藏", action: #selector(toggleVisibility), to: menu)
        menu.addItem(.separator())
        addMenuItem("退出", action: #selector(quit), to: menu)
        item.menu = menu
        statusItem = item
    }

    private func addMenuItem(_ title: String, action: Selector, to menu: NSMenu) {
        let item = NSMenuItem(title: title, action: action, keyEquivalent: "")
        item.target = self
        menu.addItem(item)
    }

    private func installSignalHandlers() {
        for code in [SIGINT, SIGTERM] {
            signal(code, SIG_IGN)
            let source = DispatchSource.makeSignalSource(signal: code, queue: .main)
            source.setEventHandler { NSApplication.shared.terminate(nil) }
            source.resume()
            signals.append(source)
        }
    }

    private func send(_ action: CommandAction) {
        guard let command = model.makeCommand(action) else { return }
        client.send(.companionCommand(command))
    }

    private func refresh() {
        let now = Self.monotonicMs
        let snapshot = model.diagnostics(at: now)
        if panel.isVisible { panel.render(snapshot) }
        let summary = snapshot.title.map { "DuetSub · \($0)" } ?? snapshot.state.label
        if summaryItem.title != summary { summaryItem.title = summary }
        let lockState: NSControl.StateValue = snapshot.isLocked ? .on : .off
        if lockItem.state != lockState { lockItem.state = lockState }
        for (mode, item) in zip(DisplayMode.allCases, modeItems) {
            let state: NSControl.StateValue = mode == snapshot.displayMode ? .on : .off
            if item.state != state { item.state = state }
        }
        writeDiagnostics(snapshot, now: now)
    }

    private func writeDiagnostics(_ snapshot: DiagnosticsSnapshot, now: Double) {
        guard let path = options.diagnosticsFile else { return }
        let previous = lastWritten
        let changed = previous?.state != snapshot.state ||
            previous?.displayMode != snapshot.displayMode || previous?.isLocked != snapshot.isLocked ||
            previous?.activeTabId != snapshot.activeTabId || previous?.generation != snapshot.generation ||
            previous?.siteLabel != snapshot.siteLabel ||
            previous?.snapshotCount != snapshot.snapshotCount || previous?.activeLine != snapshot.activeLine ||
            previous?.nextLine != snapshot.nextLine || previous?.paused != snapshot.paused ||
            previous?.playbackRate != snapshot.playbackRate || previous?.lastCommandAck != snapshot.lastCommandAck ||
            previous?.canControlPlayback != snapshot.canControlPlayback ||
            (snapshot.paused == true && previous?.timeMs != snapshot.timeMs)
        let periodic = snapshot.paused == false && now - lastWriteMs >= 500
        guard changed || periodic, now >= retryDiagnosticsAfterMs else { return }
        do {
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.sortedKeys]
            try encoder.encode(snapshot).write(to: fileURL(path), options: .atomic)
            lastWritten = snapshot
            lastWriteMs = now
            diagnosticsErrorReported = false
        } catch {
            retryDiagnosticsAfterMs = now + 500
            if !diagnosticsErrorReported {
                fputs("DuetSubOverlay: could not write diagnostics: \(error.localizedDescription)\n", stderr)
                diagnosticsErrorReported = true
            }
        }
    }

    @objc private func selectMode(_ sender: NSMenuItem) {
        model.displayMode = DisplayMode.allCases[sender.tag]
        refresh()
    }

    @objc private func toggleLock() {
        model.isLocked.toggle()
        refresh()
    }

    @objc private func resetPosition() { panel.resetPosition() }

    @objc private func toggleVisibility() {
        if panel.isVisible {
            panel.orderOut(nil)
        } else {
            showPanel()
        }
    }

    private func showPanel() {
        panel.render(model.diagnostics(at: Self.monotonicMs))
        panel.orderFrontRegardless()
    }

    @objc private func quit() { NSApplication.shared.terminate(nil) }
}
