import AppKit
import ApplicationServices
import DuetSubOverlayCore

final class WindowDocker {
    var onStatusChange: ((DockStatus) -> Void)?
    var onPipFrameChange: ((DockRect?) -> Void)?
    private(set) var status: DockStatus = .waitingForPip
    private(set) var trackedPipFrame: DockRect?

    private var engine = DockLayoutEngine()
    private var dockEnabled = true
    private var pipState: PipState?
    private var paneLayout: PaneLayout?
    private var browserPid: Int?

    private var started = false
    private var spaceTransitioning = false
    private var spaceDebounceWork: DispatchWorkItem?
    private var coalesceWork: DispatchWorkItem?
    private var postApplyWork: DispatchWorkItem?
    private var pipDiscoveryWork: DispatchWorkItem?
    private var pipDiscoveryAttempts = 0
    private var dragPollTimer: Timer?

    private var observedTargetPid: pid_t?
    private var axObserver: AXObserver?
    private var observedBrowserPid: pid_t?
    private var browserAxObserver: AXObserver?
    private var workspaceObservers: [NSObjectProtocol] = []

    private static let observedNotifications: [String] = [
        kAXMovedNotification,
        kAXResizedNotification,
        kAXWindowMiniaturizedNotification,
        kAXWindowDeminiaturizedNotification,
        kAXApplicationHiddenNotification,
        kAXApplicationShownNotification,
        kAXFocusedWindowChangedNotification
    ]

    private static let browserObservedNotifications: [String] = [
        kAXMovedNotification,
        kAXResizedNotification,
        kAXWindowMiniaturizedNotification,
        kAXWindowDeminiaturizedNotification,
        kAXUIElementDestroyedNotification
    ]

    func start() {
        guard !started else { return }
        started = true
        let center = NSWorkspace.shared.notificationCenter
        workspaceObservers.append(center.addObserver(
            forName: NSWorkspace.activeSpaceDidChangeNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            self?.handleSpaceChange()
        })
        workspaceObservers.append(center.addObserver(
            forName: NSWorkspace.didActivateApplicationNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            self?.pipDiscoveryAttempts = 0
            self?.scheduleEvaluate()
        })
        workspaceObservers.append(center.addObserver(
            forName: NSWorkspace.didLaunchApplicationNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            self?.scheduleEvaluate()
        })
        workspaceObservers.append(center.addObserver(
            forName: NSWorkspace.didTerminateApplicationNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            self?.scheduleEvaluate()
        })
        evaluateNow()
    }

    func stop() {
        started = false
        spaceDebounceWork?.cancel()
        spaceDebounceWork = nil
        coalesceWork?.cancel()
        coalesceWork = nil
        postApplyWork?.cancel()
        postApplyWork = nil
        pipDiscoveryWork?.cancel()
        pipDiscoveryWork = nil
        stopDragPollTimer()
        detachAXObserver()
        detachBrowserAXObserver()
        publishPipFrameIfChanged(nil)
        let center = NSWorkspace.shared.notificationCenter
        for token in workspaceObservers {
            center.removeObserver(token)
        }
        workspaceObservers.removeAll()
    }

    deinit {
        stop()
    }

    func update(dockEnabled: Bool, pipState: PipState?, paneLayout: PaneLayout?, browserPid: Int?) {
        let pipBecameActive = !(self.pipState?.active ?? false) && (pipState?.active ?? false)
        self.dockEnabled = dockEnabled
        self.pipState = pipState
        self.paneLayout = paneLayout
        self.browserPid = browserPid
        if pipBecameActive {
            pipDiscoveryAttempts = 0
        }
        if started {
            evaluateNow()
        }
    }

    func redock() {
        engine.resetSession()
        pipDiscoveryAttempts = 0
        if started {
            evaluateNow()
        }
    }

    private func handleSpaceChange() {
        spaceTransitioning = true
        pipDiscoveryAttempts = 0
        spaceDebounceWork?.cancel()
        let work = DispatchWorkItem { [weak self] in
            guard let self else { return }
            self.spaceTransitioning = false
            self.spaceDebounceWork = nil
            self.evaluateNow()
        }
        spaceDebounceWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(250), execute: work)
        evaluateNow()
    }

    private func scheduleEvaluate() {
        guard started, coalesceWork == nil else { return }
        let work = DispatchWorkItem { [weak self] in
            guard let self else { return }
            self.coalesceWork = nil
            self.evaluateNow()
        }
        coalesceWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(16), execute: work)
    }

    private func evaluateNow() {
        guard started else { return }
        let trusted = AXIsProcessTrusted()
        let pipActive = pipState?.active ?? false
        let windowInfoList = currentOnScreenWindows()
        let resolvedBrowserPid = resolveBrowserPid()
        let onScreenPipBounds = pipActive
            ? resolvedBrowserPid.flatMap { findChromePipBounds(browserPid: $0, onScreenWindows: windowInfoList) }
            : nil

        if !trusted {
            detachAXObserver()
            detachBrowserAXObserver()
            if pipActive && onScreenPipBounds == nil {
                schedulePipDiscoveryIfNeeded()
            } else {
                cancelPipDiscovery()
            }
            if pipActive {
                startDragPollTimer()
            } else {
                stopDragPollTimer()
            }
            _ = engine.evaluate(DockInput(
                dockEnabled: dockEnabled,
                accessibilityTrusted: false,
                pipActive: pipActive,
                paneLayout: paneLayout
            ))
            publishPipFrameIfChanged(onScreenPipBounds)
            publishStatusIfChanged()
            return
        }

        let target = resolveTargetApp()
        if let targetPid = target?.pid {
            ensureAXObserver(for: targetPid)
        } else {
            detachAXObserver()
        }

        if pipActive, let resolvedBrowserPid {
            ensureBrowserAXObserver(for: resolvedBrowserPid)
        } else {
            detachBrowserAXObserver()
        }

        let agyState = readTargetWindowState(target: target, onScreenWindows: windowInfoList)
        let screenVisible = agyState.frame.flatMap { screenBoundsInAX(containing: $0) }
            ?? NSScreen.main.flatMap { Self.appKitToAXScreenBounds($0.visibleFrame) }

        var pipWindow: AXUIElement?
        var currentPipFrame: DockRect? = onScreenPipBounds
        let wantsDock = pipActive && dockEnabled && paneLayout?.dockEnabled != false
        if wantsDock {
            if let resolvedBrowserPid {
                let found = findChromePipWindow(
                    browserPid: resolvedBrowserPid,
                    onScreenWindows: windowInfoList
                )
                pipWindow = found?.element
                currentPipFrame = found?.frame ?? onScreenPipBounds
            }
            if pipWindow == nil {
                schedulePipDiscoveryIfNeeded()
                let exhausted = pipDiscoveryAttempts >= 10
                let input = DockInput(
                    dockEnabled: dockEnabled,
                    accessibilityTrusted: true,
                    pipActive: true,
                    aspectRatio: pipState?.aspectRatio,
                    agyFrame: exhausted ? nil : agyState.frame,
                    agyVisible: exhausted ? false : agyState.visible,
                    spaceTransitioning: spaceTransitioning,
                    paneLayout: paneLayout,
                    screenVisible: screenVisible,
                    currentPipFrame: nil
                )
                if exhausted || !agyState.visible || spaceTransitioning || paneLayout == nil ||
                    paneLayout?.dockSlotVisible == false ||
                    (paneLayout?.paneWidth ?? 0) < DockConstants.minDockPaneWidth {
                    _ = engine.evaluate(input)
                    publishStatusIfChanged()
                }
                if onScreenPipBounds != nil {
                    startDragPollTimer()
                } else {
                    stopDragPollTimer()
                }
                publishPipFrameIfChanged(onScreenPipBounds)
                return
            }
            cancelPipDiscovery()
        } else if pipActive && onScreenPipBounds == nil {
            schedulePipDiscoveryIfNeeded()
        } else {
            cancelPipDiscovery()
        }

        let action = engine.evaluate(DockInput(
            dockEnabled: dockEnabled,
            accessibilityTrusted: true,
            pipActive: pipActive,
            aspectRatio: pipState?.aspectRatio,
            agyFrame: agyState.frame,
            agyVisible: agyState.visible,
            spaceTransitioning: spaceTransitioning,
            paneLayout: paneLayout,
            screenVisible: screenVisible,
            currentPipFrame: currentPipFrame
        ))

        if let pipWindow, let appliedFrame = apply(action, to: pipWindow) {
            currentPipFrame = appliedFrame
        }

        if pipActive {
            startDragPollTimer()
        } else {
            stopDragPollTimer()
        }
        publishPipFrameIfChanged(pipActive ? currentPipFrame : nil)
        publishStatusIfChanged()
    }

    private func publishStatusIfChanged() {
        guard status != engine.status else { return }
        status = engine.status
        onStatusChange?(status)
    }

    private func publishPipFrameIfChanged(_ frame: DockRect?) {
        switch (trackedPipFrame, frame) {
        case (nil, nil):
            return
        case (let lhs?, let rhs?) where lhs.isWithin(rhs, tolerance: 0.5):
            return
        default:
            trackedPipFrame = frame
            onPipFrameChange?(frame)
        }
    }

    private func apply(_ action: DockAction, to pipWindow: AXUIElement) -> DockRect? {
        switch action {
        case .none:
            return nil
        case .moveOnly(let x, let y):
            setAXPosition(pipWindow, point: CGPoint(x: x, y: y))
            if let actual = readAXFrame(pipWindow) {
                engine.recordAppliedFrame(actual)
                return actual
            }
            return nil
        case .moveAndResize(let rect):
            setAXPosition(pipWindow, point: CGPoint(x: rect.x, y: rect.y))
            setAXSize(pipWindow, size: CGSize(width: rect.width, height: rect.height))
            let actual = readAXFrame(pipWindow)
            if let actual {
                engine.recordAppliedFrame(actual)
            }
            postApplyWork?.cancel()
            let work = DispatchWorkItem { [weak self] in
                guard let self, self.started else { return }
                self.postApplyWork = nil
                if let settled = self.readAXFrame(pipWindow) {
                    self.engine.recordAppliedFrame(settled)
                    self.publishPipFrameIfChanged(settled)
                }
            }
            postApplyWork = work
            DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(80), execute: work)
            return actual
        }
    }

    private func startDragPollTimer() {
        guard dragPollTimer == nil else { return }
        let timer = Timer(timeInterval: 0.15, repeats: true) { [weak self] _ in
            self?.evaluateNow()
        }
        dragPollTimer = timer
        RunLoop.main.add(timer, forMode: .common)
    }

    private func stopDragPollTimer() {
        dragPollTimer?.invalidate()
        dragPollTimer = nil
    }

    private func schedulePipDiscoveryIfNeeded() {
        guard pipDiscoveryWork == nil, pipDiscoveryAttempts < 10 else { return }
        pipDiscoveryAttempts += 1
        let work = DispatchWorkItem { [weak self] in
            guard let self else { return }
            self.pipDiscoveryWork = nil
            self.evaluateNow()
        }
        pipDiscoveryWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(150), execute: work)
    }

    private func cancelPipDiscovery() {
        pipDiscoveryWork?.cancel()
        pipDiscoveryWork = nil
        pipDiscoveryAttempts = 0
    }

    private func ensureAXObserver(for pid: pid_t) {
        if observedTargetPid == pid, axObserver != nil { return }
        detachAXObserver()

        var observer: AXObserver?
        let status = AXObserverCreate(pid, { _, _, _, refcon in
            guard let refcon else { return }
            let docker = Unmanaged<WindowDocker>.fromOpaque(refcon).takeUnretainedValue()
            docker.scheduleEvaluate()
        }, &observer)
        guard status == .success, let observer else { return }

        let appElement = AXUIElementCreateApplication(pid)
        let refcon = Unmanaged.passUnretained(self).toOpaque()
        for name in Self.observedNotifications {
            AXObserverAddNotification(observer, appElement, name as CFString, refcon)
        }
        CFRunLoopAddSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(observer), .commonModes)
        axObserver = observer
        observedTargetPid = pid
    }

    private func detachAXObserver() {
        guard let observer = axObserver else {
            observedTargetPid = nil
            return
        }
        if let pid = observedTargetPid {
            let appElement = AXUIElementCreateApplication(pid)
            for name in Self.observedNotifications {
                AXObserverRemoveNotification(observer, appElement, name as CFString)
            }
        }
        CFRunLoopRemoveSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(observer), .commonModes)
        axObserver = nil
        observedTargetPid = nil
    }

    private func ensureBrowserAXObserver(for pid: pid_t) {
        if observedBrowserPid == pid, browserAxObserver != nil { return }
        detachBrowserAXObserver()

        var observer: AXObserver?
        let status = AXObserverCreate(pid, { _, _, _, refcon in
            guard let refcon else { return }
            let docker = Unmanaged<WindowDocker>.fromOpaque(refcon).takeUnretainedValue()
            docker.scheduleEvaluate()
        }, &observer)
        guard status == .success, let observer else { return }

        let appElement = AXUIElementCreateApplication(pid)
        let refcon = Unmanaged.passUnretained(self).toOpaque()
        for name in Self.browserObservedNotifications {
            AXObserverAddNotification(observer, appElement, name as CFString, refcon)
        }
        CFRunLoopAddSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(observer), .commonModes)
        browserAxObserver = observer
        observedBrowserPid = pid
    }

    private func detachBrowserAXObserver() {
        guard let observer = browserAxObserver else {
            observedBrowserPid = nil
            return
        }
        if let pid = observedBrowserPid {
            let appElement = AXUIElementCreateApplication(pid)
            for name in Self.browserObservedNotifications {
                AXObserverRemoveNotification(observer, appElement, name as CFString)
            }
        }
        CFRunLoopRemoveSource(CFRunLoopGetMain(), AXObserverGetRunLoopSource(observer), .commonModes)
        browserAxObserver = nil
        observedBrowserPid = nil
    }

    private struct TargetApp {
        let pid: pid_t
        let isOverride: Bool
    }

    private func resolveTargetApp() -> TargetApp? {
        if let raw = ProcessInfo.processInfo.environment["DUETSUB_DOCK_TARGET_PID"]?
            .trimmingCharacters(in: .whitespacesAndNewlines),
           let pid = Int32(raw), pid > 0 {
            return TargetApp(pid: pid, isOverride: true)
        }
        let selfPid = ProcessInfo.processInfo.processIdentifier
        let apps = NSWorkspace.shared.runningApplications.filter {
            !$0.isTerminated && $0.processIdentifier != selfPid && $0.activationPolicy == .regular
        }
        if let exact = apps.first(where: { $0.bundleIdentifier?.lowercased() == "com.google.antigravity" }) {
            return TargetApp(pid: exact.processIdentifier, isOverride: false)
        }
        if let byBundle = apps.first(where: { $0.bundleIdentifier?.lowercased().contains("antigravity") == true }) {
            return TargetApp(pid: byBundle.processIdentifier, isOverride: false)
        }
        if let byName = apps.first(where: { $0.localizedName?.localizedCaseInsensitiveContains("antigravity") == true }) {
            return TargetApp(pid: byName.processIdentifier, isOverride: false)
        }
        return nil
    }

    private func resolveBrowserPid() -> pid_t? {
        if let browserPid, browserPid > 0 {
            let pid = pid_t(browserPid)
            if let app = NSRunningApplication(processIdentifier: pid), !app.isTerminated {
                return pid
            }
        }
        let chromeBundleIDs: Set<String> = [
            "com.google.Chrome",
            "com.google.Chrome.canary",
            "com.google.Chrome.beta",
            "org.chromium.Chromium"
        ]
        if let chrome = NSWorkspace.shared.runningApplications.first(where: {
            !$0.isTerminated && $0.bundleIdentifier.map(chromeBundleIDs.contains) == true
        }) {
            return chrome.processIdentifier
        }
        return nil
    }

    private func currentOnScreenWindows() -> [[String: Any]] {
        (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]) ?? []
    }

    private func readTargetWindowState(
        target: TargetApp?,
        onScreenWindows: [[String: Any]]
    ) -> (visible: Bool, frame: DockRect?) {
        guard let target,
              let app = NSRunningApplication(processIdentifier: target.pid),
              !app.isTerminated,
              !app.isHidden else {
            return (false, nil)
        }

        let appElement = AXUIElementCreateApplication(target.pid)
        guard let window = copyAXWindow(from: appElement, attribute: kAXFocusedWindowAttribute)
            ?? copyAXWindow(from: appElement, attribute: kAXMainWindowAttribute)
            ?? copyAXWindows(from: appElement).first else {
            return (false, nil)
        }

        if readAXBool(window, attribute: kAXMinimizedAttribute) == true {
            return (false, nil)
        }

        guard let frame = readAXFrame(window), frame.width > 0, frame.height > 0 else {
            return (false, nil)
        }

        let hasOnScreenWindow = onScreenWindows.contains { info in
            guard let ownerPid = (info[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value,
                  ownerPid == target.pid,
                  let isOnscreen = (info[kCGWindowIsOnscreen as String] as? NSNumber)?.boolValue,
                  isOnscreen,
                  let layer = (info[kCGWindowLayer as String] as? NSNumber)?.intValue,
                  layer == 0 || (target.isOverride && layer >= 0) else {
                return false
            }
            return true
        }
        return (hasOnScreenWindow, hasOnScreenWindow ? frame : nil)
    }

    // Chrome 158 marks PiP windows as layer == 3 and kCGWindowIsOnscreen == true;
    // Live Caption also uses layer == 3 with kCGWindowIsOnscreen == false.
    private func findChromePipBounds(
        browserPid: pid_t,
        onScreenWindows: [[String: Any]]
    ) -> DockRect? {
        for info in onScreenWindows {
            guard let ownerPid = (info[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value,
                  ownerPid == browserPid,
                  let layer = (info[kCGWindowLayer as String] as? NSNumber)?.intValue,
                  layer == 3,
                  let isOnscreen = (info[kCGWindowIsOnscreen as String] as? NSNumber)?.boolValue,
                  isOnscreen,
                  let boundsDict = info[kCGWindowBounds as String] as? NSDictionary,
                  let rect = CGRect(dictionaryRepresentation: boundsDict),
                  rect.width >= 200,
                  rect.height >= 110 else {
                continue
            }
            return DockRect(
                x: Double(rect.origin.x),
                y: Double(rect.origin.y),
                width: Double(rect.width),
                height: Double(rect.height)
            )
        }
        return nil
    }

    private func findChromePipWindow(
        browserPid: pid_t,
        onScreenWindows: [[String: Any]]
    ) -> (element: AXUIElement, frame: DockRect)? {
        var candidateBounds: [DockRect] = []
        for info in onScreenWindows {
            guard let ownerPid = (info[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value,
                  ownerPid == browserPid,
                  let layer = (info[kCGWindowLayer as String] as? NSNumber)?.intValue,
                  layer == 3,
                  let isOnscreen = (info[kCGWindowIsOnscreen as String] as? NSNumber)?.boolValue,
                  isOnscreen,
                  let boundsDict = info[kCGWindowBounds as String] as? NSDictionary,
                  let rect = CGRect(dictionaryRepresentation: boundsDict),
                  rect.width >= 200,
                  rect.height >= 110 else {
                continue
            }
            candidateBounds.append(DockRect(
                x: Double(rect.origin.x),
                y: Double(rect.origin.y),
                width: Double(rect.width),
                height: Double(rect.height)
            ))
        }
        guard !candidateBounds.isEmpty else { return nil }

        let appElement = AXUIElementCreateApplication(browserPid)
        for window in copyAXWindows(from: appElement) {
            guard readAXString(window, attribute: kAXRoleAttribute) == kAXWindowRole,
                  isAXSettable(window, attribute: kAXPositionAttribute),
                  isAXSettable(window, attribute: kAXSizeAttribute),
                  let axFrame = readAXFrame(window) else {
                continue
            }
            if candidateBounds.contains(where: { axFrame.isWithin($0, tolerance: 6.0) }) {
                return (window, axFrame)
            }
        }
        return nil
    }

    private func screenBoundsInAX(containing frame: DockRect) -> DockScreenBounds? {
        let centerX = frame.x + frame.width / 2.0
        let centerY = frame.y + frame.height / 2.0
        for screen in NSScreen.screens {
            guard let axFull = Self.appKitToAXScreenBounds(screen.frame) else { continue }
            if centerX >= axFull.x && centerX <= axFull.x + axFull.width &&
                centerY >= axFull.y && centerY <= axFull.y + axFull.height {
                return Self.appKitToAXScreenBounds(screen.visibleFrame)
            }
        }
        return nil
    }

    private static func appKitToAXScreenBounds(_ rect: NSRect) -> DockScreenBounds? {
        guard let primaryHeight = NSScreen.screens.first?.frame.height else { return nil }
        return DockScreenBounds(
            x: Double(rect.origin.x),
            y: Double(primaryHeight - (rect.origin.y + rect.size.height)),
            width: Double(rect.size.width),
            height: Double(rect.size.height)
        )
    }

    private func copyAXWindow(from element: AXUIElement, attribute: String) -> AXUIElement? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, attribute as CFString, &value) == .success,
              let value,
              CFGetTypeID(value) == AXUIElementGetTypeID() else {
            return nil
        }
        return (value as! AXUIElement)
    }

    private func copyAXWindows(from element: AXUIElement) -> [AXUIElement] {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, kAXWindowsAttribute as CFString, &value) == .success,
              let windows = value as? [AXUIElement] else {
            return []
        }
        return windows
    }

    private func readAXString(_ element: AXUIElement, attribute: String) -> String? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, attribute as CFString, &value) == .success else {
            return nil
        }
        return value as? String
    }

    private func readAXBool(_ element: AXUIElement, attribute: String) -> Bool? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, attribute as CFString, &value) == .success else {
            return nil
        }
        return (value as? NSNumber)?.boolValue
    }

    private func isAXSettable(_ element: AXUIElement, attribute: String) -> Bool {
        var settable = DarwinBoolean(false)
        return AXUIElementIsAttributeSettable(element, attribute as CFString, &settable) == .success && settable.boolValue
    }

    private func readAXFrame(_ element: AXUIElement) -> DockRect? {
        var posRef: CFTypeRef?
        var sizeRef: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, kAXPositionAttribute as CFString, &posRef) == .success,
              AXUIElementCopyAttributeValue(element, kAXSizeAttribute as CFString, &sizeRef) == .success,
              let posRef, let sizeRef,
              CFGetTypeID(posRef) == AXValueGetTypeID(),
              CFGetTypeID(sizeRef) == AXValueGetTypeID() else {
            return nil
        }
        var origin = CGPoint.zero
        var size = CGSize.zero
        guard AXValueGetValue(posRef as! AXValue, .cgPoint, &origin),
              AXValueGetValue(sizeRef as! AXValue, .cgSize, &size) else {
            return nil
        }
        return DockRect(
            x: Double(origin.x),
            y: Double(origin.y),
            width: Double(size.width),
            height: Double(size.height)
        )
    }

    private func setAXPosition(_ element: AXUIElement, point: CGPoint) {
        var mutable = point
        guard let value = AXValueCreate(.cgPoint, &mutable) else { return }
        AXUIElementSetAttributeValue(element, kAXPositionAttribute as CFString, value)
    }

    private func setAXSize(_ element: AXUIElement, size: CGSize) {
        var mutable = size
        guard let value = AXValueCreate(.cgSize, &mutable) else { return }
        AXUIElementSetAttributeValue(element, kAXSizeAttribute as CFString, value)
    }
}
