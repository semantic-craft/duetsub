import AppKit
import Darwin
import DuetSubOverlayCore

private let strings = OverlayStrings.current

struct OverlayOptions {
    var sessionFile = SessionDiscovery.defaultPath()
    var diagnosticsFile: String?
    var controlsVisible = false
    var dockEnabled = true
    var startHidden = false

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
            case "--no-dock":
                dockEnabled = false
            case "--hidden":
                startHidden = true
            case let flag where flag.hasPrefix("-psn_"):
                continue
            default:
                return nil
            }
        }
    }

    static let usage = "Usage: DuetSubOverlay --check-docking-access | --macos-perm-probe <path> [--prompt] [--service <service>] [--target-bundle <bundle-id>] | [--session-file <path>] [--diagnostics-file <path>] [--controls-visible] [--no-dock] [--hidden]"
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    private let options: OverlayOptions
    private let model = OverlayViewModel()
    private var overlay: UnifiedSubtitleOverlay!
    private var pipCaptionsEnabled = true
    private var client: WebSocketClient!
    private var watcher: SessionFileWatcher!
    private var hotkeys: HotkeyController!
    private var docker: WindowDocker!
    private var timer: Timer?
    private var statusItem: NSStatusItem?
    private let summaryItem = NSMenuItem(title: "", action: nil, keyEquivalent: "")
    private let lockItem = NSMenuItem(title: strings.lockMenu, action: nil, keyEquivalent: "")
    private let dockItem = NSMenuItem(title: strings.allowDock, action: nil, keyEquivalent: "")
    private let pipCaptionsItem = NSMenuItem(title: strings.pipCaptions, action: nil, keyEquivalent: "")
    private let visibilityItem = NSMenuItem(title: strings.hideMenu, action: nil, keyEquivalent: "")
    private var modeItems: [NSMenuItem] = []
    private var signals: [DispatchSourceSignal] = []
    private var lastWritten: DiagnosticsSnapshot?
    private var lastWriteMs = -Double.infinity
    private var retryDiagnosticsAfterMs = -Double.infinity
    private var diagnosticsErrorReported = false
    private var lastSentOverlayVisible: Bool?
    private var lastSentDockStatus: DockStatus?
    private var lastSentDisplayMode: DisplayMode?
    private var lastSentLocked: Bool?
    private var lastStatusItemAccessibilityValue: String?

    init(options: OverlayOptions) { self.options = options }

    func applicationDidFinishLaunching(_ notification: Notification) {
        model.dockEnabled = options.dockEnabled

        overlay = UnifiedSubtitleOverlay(controlsVisible: options.controlsVisible)
        overlay.onCommand = { [weak self] action in self?.send(action) }
        overlay.onCycleMode = { [weak self] in
            self?.model.cycleDisplayMode()
            self?.refresh()
            self?.broadcastOverlayStateIfNeeded()
        }
        overlay.onToggleDock = { [weak self] in self?.toggleOrRedock() }
        overlay.onToggleLock = { [weak self] in self?.toggleLock() }
        overlay.onHideDesktop = { [weak self] in self?.hidePanel() }
        overlay.onHidePip = { [weak self] in self?.setPipCaptionsEnabled(false) }
        overlay.onQuit = { [weak self] in self?.quit() }
        overlay.onResetPosition = { [weak self] in self?.resetPosition() }

        createMenu()

        hotkeys = HotkeyController()
        hotkeys.onToggleVisibility = { [weak self] in self?.toggleVisibility() }
        hotkeys.onToggleLock = { [weak self] in self?.toggleLock() }
        hotkeys.start()

        docker = WindowDocker(verification: options.diagnosticsFile != nil &&
                              options.sessionFile != SessionDiscovery.defaultPath())
        docker.onDockMessage = { [weak self] message, status in
            self?.client?.send(.overlayControl(OverlayControl(dockStatus: status, docking: message)))
        }
        docker.onStatusChange = { [weak self] status in
            guard let self else { return }
            self.model.dockStatus = status
            self.refresh()
            self.broadcastOverlayStateIfNeeded()
        }
        docker.onPipFrameChange = { [weak self] _ in
            guard let self else { return }
            self.syncRefreshTimer()
            self.refresh()
        }
        docker.update(
            dockEnabled: model.dockEnabled,
            pipState: model.pipState,
            browserPid: model.browserPid
        )
        docker.start()
        model.dockStatus = docker.status

        client = WebSocketClient(onStateChange: { [weak self] state in
            guard let self else { return }
            let previousState = self.model.state
            if state == .waitingForServer || state == .connecting { self.docker.reset() }
            self.model.setConnectionState(state)
            if state == .waitingForTab && (previousState == .waitingForServer || previousState == .connecting) {
                self.lastSentOverlayVisible = nil
                self.lastSentDockStatus = nil
                self.lastSentDisplayMode = nil
                self.lastSentLocked = nil
            }
            self.syncDocker()
            self.syncRefreshTimer()
            self.refresh()
            self.broadcastOverlayStateIfNeeded()
        }, onMessage: { [weak self] message in
            self?.handleMessage(message)
        })

        watcher = SessionFileWatcher(file: fileURL(options.sessionFile)) { [weak self] record in
            self?.client.updateSession(record)
        }
        watcher.start()
        installSignalHandlers()
        if options.startHidden {
            hidePanel()
        } else {
            showPanel()
        }
    }

    func applicationWillTerminate(_ notification: Notification) {
        stopRefreshTimer()
        hotkeys?.stop()
        docker?.stop()
        watcher?.stop()
        client?.stop()
        signals.forEach { $0.cancel() }
        overlay?.shutdown()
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
        item.button?.setAccessibilityIdentifier(OverlayAccessibilityID.statusItem.rawValue)
        item.button?.setAccessibilityLabel("DuetSub")
        let menu = NSMenu(title: "DuetSub")
        menu.addItem(summaryItem)
        menu.addItem(.separator())

        let modeMenu = NSMenu(title: strings.displayMode)
        for (index, mode) in DisplayMode.allCases.enumerated() {
            let modeItem = NSMenuItem(title: mode.label, action: #selector(selectMode(_:)), keyEquivalent: "")
            modeItem.target = self
            modeItem.tag = index
            modeMenu.addItem(modeItem)
            modeItems.append(modeItem)
        }
        let parent = NSMenuItem(title: strings.displayMode, action: nil, keyEquivalent: "")
        menu.addItem(parent)
        menu.setSubmenu(modeMenu, for: parent)

        lockItem.action = #selector(toggleLock)
        lockItem.target = self
        menu.addItem(lockItem)

        dockItem.action = #selector(toggleDock)
        dockItem.target = self
        menu.addItem(dockItem)
        addMenuItem(strings.dockSettings, action: #selector(openDockSettings), to: menu)

        pipCaptionsItem.action = #selector(togglePipCaptions)
        pipCaptionsItem.target = self
        menu.addItem(pipCaptionsItem)

        addMenuItem(strings.resetPosition, action: #selector(resetPosition), to: menu)

        visibilityItem.action = #selector(toggleVisibility)
        visibilityItem.target = self
        menu.addItem(visibilityItem)

        menu.addItem(.separator())
        addMenuItem(strings.quit, action: #selector(quit), to: menu)
        item.menu = menu
        statusItem = item
        updateStatusItemAccessibility(
            state: model.state,
            visible: model.isVisible,
            displayMode: model.displayMode,
            locked: model.isLocked,
            dockStatus: model.dockStatus
        )
    }

    private func updateStatusItemAccessibility(
        state: OverlayState,
        visible: Bool,
        displayMode: DisplayMode,
        locked: Bool,
        dockStatus: DockStatus
    ) {
        let value = OverlayAccessibilityValue.statusItemSummary(
            state: state,
            visible: visible,
            displayMode: displayMode,
            locked: locked,
            dockStatus: dockStatus
        )
        guard lastStatusItemAccessibilityValue != value else { return }
        lastStatusItemAccessibilityValue = value
        statusItem?.button?.setAccessibilityValue(value)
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

    private func handleMessage(_ message: CompanionMessage) {
        let wasLocked = model.isLocked
        model.receive(message, nowPerfMs: Self.monotonicMs, nowEpochMs: Date().timeIntervalSince1970 * 1000)

        if case .overlayControl(let control) = message {
            if model.isVisible != overlay.desktopVisible {
                if model.isVisible {
                    showPanel()
                } else {
                    hidePanel()
                }
            }
            if wasLocked && !model.isLocked {
                overlay.setDesktopTemporaryUnlock(false)
            }
            if let docking = control.docking { docker.receive(docking) }
        }

        syncDocker()
        syncRefreshTimer()
        refresh()
        broadcastOverlayStateIfNeeded()
    }

    private var needsRefreshTimer: Bool {
        overlay.desktopVisible || (pipCaptionsEnabled && model.pipState?.active == true && docker.trackedPipFrame != nil)
    }

    private func syncRefreshTimer() {
        if needsRefreshTimer {
            startRefreshTimer()
        } else {
            stopRefreshTimer()
        }
    }

    private func syncDocker() {
        docker.update(
            dockEnabled: model.dockEnabled,
            pipState: model.pipState,
            browserPid: model.browserPid
        )
        model.dockStatus = docker.status
    }

    private func broadcastOverlayStateIfNeeded() {
        guard model.state == .waitingForTab || model.state == .active else { return }
        guard lastSentOverlayVisible != model.isVisible ||
            lastSentDockStatus != model.dockStatus ||
            lastSentDisplayMode != model.displayMode ||
            lastSentLocked != model.isLocked else { return }
        lastSentOverlayVisible = model.isVisible
        lastSentDockStatus = model.dockStatus
        lastSentDisplayMode = model.displayMode
        lastSentLocked = model.isLocked
        client.send(.overlayControl(OverlayControl(
            dockStatus: model.dockStatus,
            overlayVisible: model.isVisible,
            displayMode: model.displayMode,
            locked: model.isLocked
        )))
    }

    private func startRefreshTimer() {
        guard timer == nil else { return }
        let timer = Timer(timeInterval: 1.0 / 30, repeats: true) { [weak self] _ in
            self?.handleRenderTick()
        }
        self.timer = timer
        RunLoop.main.add(timer, forMode: .common)
    }

    private func stopRefreshTimer() {
        timer?.invalidate()
        timer = nil
    }

    private func handleRenderTick() {
        guard needsRefreshTimer else {
            stopRefreshTimer()
            return
        }
        if overlay.desktopVisible && !overlay.pipOverlayActive {
            if model.isLocked {
                overlay.setDesktopTemporaryUnlock(NSEvent.modifierFlags.contains(.option))
            } else {
                overlay.setDesktopTemporaryUnlock(false)
            }
        }
        refresh()
    }

    private func send(_ action: CommandAction) {
        guard let command = model.makeCommand(action) else { return }
        client.send(.companionCommand(command))
    }

    private func refresh() {
        let now = Self.monotonicMs
        let snapshot = model.diagnostics(at: now)
        overlay.render(
            snapshot: snapshot,
            pipFrameAX: docker.trackedPipFrame,
            pipCaptionsEnabled: pipCaptionsEnabled,
            nowMs: now
        )
        let summary = snapshot.title.map { "DuetSub · \($0)" } ?? snapshot.state.label
        if summaryItem.title != summary { summaryItem.title = summary }
        let lockState: NSControl.StateValue = snapshot.isLocked ? .on : .off
        if lockItem.state != lockState { lockItem.state = lockState }
        let dockState: NSControl.StateValue = snapshot.dockEnabled ? .on : .off
        if dockItem.state != dockState { dockItem.state = dockState }
        let pipCaptionsState: NSControl.StateValue = pipCaptionsEnabled ? .on : .off
        if pipCaptionsItem.state != pipCaptionsState { pipCaptionsItem.state = pipCaptionsState }
        let visibilityTitle = snapshot.isVisible ? strings.hideMenu : strings.showMenu
        if visibilityItem.title != visibilityTitle { visibilityItem.title = visibilityTitle }
        for (mode, item) in zip(DisplayMode.allCases, modeItems) {
            let state: NSControl.StateValue = mode == snapshot.displayMode ? .on : .off
            if item.state != state { item.state = state }
        }
        updateStatusItemAccessibility(
            state: snapshot.state,
            visible: snapshot.isVisible,
            displayMode: snapshot.displayMode,
            locked: snapshot.isLocked,
            dockStatus: snapshot.dockStatus
        )
        writeDiagnostics(snapshot, now: now)
    }

    private func writeDiagnostics(_ snapshot: DiagnosticsSnapshot, now: Double) {
        guard let path = options.diagnosticsFile else { return }
        let previous = lastWritten
        let changed = previous?.state != snapshot.state ||
            previous?.displayMode != snapshot.displayMode || previous?.isLocked != snapshot.isLocked ||
            previous?.isVisible != snapshot.isVisible || previous?.pipActive != snapshot.pipActive ||
            previous?.dockEnabled != snapshot.dockEnabled || previous?.dockStatus != snapshot.dockStatus ||
            previous?.browserPid != snapshot.browserPid ||
            previous?.activeTabId != snapshot.activeTabId || previous?.generation != snapshot.generation ||
            previous?.siteLabel != snapshot.siteLabel ||
            previous?.snapshotCount != snapshot.snapshotCount || previous?.activeLine != snapshot.activeLine ||
            previous?.nextLine != snapshot.nextLine || previous?.paused != snapshot.paused ||
            previous?.playbackRate != snapshot.playbackRate || previous?.lastCommandAck != snapshot.lastCommandAck ||
            previous?.canControlPlayback != snapshot.canControlPlayback ||
            (snapshot.paused == true && previous?.timeMs != snapshot.timeMs)
        let periodic = snapshot.isVisible && snapshot.paused == false && now - lastWriteMs >= 500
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
        broadcastOverlayStateIfNeeded()
    }

    @objc private func toggleLock() {
        model.isLocked.toggle()
        if !model.isLocked { overlay.setDesktopTemporaryUnlock(false) }
        refresh()
        broadcastOverlayStateIfNeeded()
    }

    @objc private func toggleDock() {
        toggleOrRedock()
    }

    private func toggleOrRedock() {
        if model.dockStatus == .undocked {
            model.dockEnabled = true
            docker.redock()
        } else {
            model.dockEnabled.toggle()
        }
        syncDocker()
        syncRefreshTimer()
        refresh()
        broadcastOverlayStateIfNeeded()
    }

    @objc private func togglePipCaptions() {
        setPipCaptionsEnabled(!pipCaptionsEnabled)
    }

    private func setPipCaptionsEnabled(_ enabled: Bool) {
        pipCaptionsEnabled = enabled
        syncRefreshTimer()
        refresh()
    }

    @objc private func resetPosition() { overlay.resetDesktopPosition() }

    @objc private func toggleVisibility() {
        if model.pipState?.active == true && docker.trackedPipFrame != nil {
            setPipCaptionsEnabled(!pipCaptionsEnabled)
            return
        }
        if overlay.desktopVisible {
            hidePanel()
        } else {
            showPanel()
        }
    }

    private func hidePanel() {
        model.isVisible = false
        overlay.setDesktopVisible(false)
        syncRefreshTimer()
        refresh()
        broadcastOverlayStateIfNeeded()
    }

    private func showPanel() {
        model.isVisible = true
        overlay.setDesktopVisible(true)
        syncRefreshTimer()
        refresh()
        broadcastOverlayStateIfNeeded()
    }

    static func preferredDockSettingsTargets(workspace: NSWorkspace = .shared) -> [String] {
        let installedHosts = DockMessage.Host.allCases
            .map(\.bundleID)
            .filter { bundleID in
                workspace.runningApplications.contains { $0.bundleIdentifier == bundleID } ||
                    workspace.urlForApplication(withBundleIdentifier: bundleID) != nil
            }
        return DockingAccess.preferredTargets(installedHostBundleIDs: installedHosts)
    }

    static func runMacOSPermProbe(_ request: MacOSPermProbeRequest) -> Int32 {
        let bundleID = Bundle.main.bundleIdentifier ?? DockingAccess.defaultBundleID
        let registrationTargets = (request.prompt && request.targetBundles.isEmpty)
            ? preferredDockSettingsTargets()
            : DockingAccess.allTargetBundleIDs
        let payload = DockingAccess.evaluateProbe(
            request: request,
            bundleID: bundleID,
            registrationTargets: registrationTargets
        )
        do {
            try DockingAccess.writeProbeJSON(payload, to: request.outputPath)
            return 0
        } catch {
            fputs("DuetSubOverlay: could not write macos-perm probe: \(error.localizedDescription)\n", stderr)
            return 1
        }
    }

    // Pre-register per-target request for System Settings Recently Requested, reveal bundle, and open Privacy pane.
    @objc private func openDockSettings() {
        let workspace = NSWorkspace.shared
        let targets = Self.preferredDockSettingsTargets(workspace: workspace)
        DockingAccess.registerRecentlyRequested(targets: targets)
        workspace.activateFileViewerSelecting([Bundle.main.bundleURL])
        if !workspace.open(DockingAccess.primarySettingsURL) {
            _ = workspace.open(DockingAccess.fallbackSettingsURL)
        }
    }

    @objc private func quit() { NSApplication.shared.terminate(nil) }
}
