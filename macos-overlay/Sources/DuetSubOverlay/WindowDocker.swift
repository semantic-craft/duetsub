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
    var onDockMessage: ((DockMessage, DockStatus?) -> Void)?
    private var access = DockingAccess()
    private var candidate: WindowBinding?
    private var owner: WindowBinding?
    private var focus: DockFocus?
    private var chromeWindow: AXUIElement?
    private var now: TimeInterval { ProcessInfo.processInfo.systemUptime }
    // Used only by the isolated signed-app fixture. Production captures use bundle IDs.
    private let fixturePID: pid_t?
    private let fixtureBrowser: pid_t?

    init(verification: Bool) {
        let env = ProcessInfo.processInfo.environment
        fixturePID = verification ? env["DUETSUB_DOCK_TARGET_PID"].flatMap(Int32.init) : nil
        fixtureBrowser = verification ? env["DUETSUB_DOCK_BROWSER_PID"].flatMap(Int32.init) : nil
    }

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
        kAXFocusedWindowChangedNotification,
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
        ) { [weak self] note in
            if let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication {
                self?.observeActivation(app.processIdentifier)
            } else {
                self?.focus = nil
            }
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

    func update(dockEnabled: Bool, pipState: PipState?, browserPid: Int?) {
        guard self.dockEnabled != dockEnabled || self.pipState != pipState || self.browserPid != browserPid else { return }
        if self.pipState?.active == true && pipState?.active != true { release("exit") }
        if self.browserPid != browserPid { focus = nil }
        if !dockEnabled { release("disabled") }
        self.dockEnabled = dockEnabled
        self.pipState = pipState
        self.browserPid = browserPid
        pipDiscoveryAttempts = 0
        evaluateNow()
    }

    func reset() {
        candidate = nil
        release(nil)
    }

    private func release(_ reason: String?) {
        if let reason, let owner { onDockMessage?(owner.message(.lost, reason: reason), nil) }
        owner = nil
        focus = nil
        chromeWindow = nil
        postApplyWork?.cancel()
        engine.resetSession()
        detachAXObserver()
    }

    private func mayCapture(_ host: DockMessage.Host) -> Bool {
        if fixturePID != nil { return AXIsProcessTrusted() }
        return access.capture(for: host, foreground: NSWorkspace.shared.frontmostApplication?.bundleIdentifier)
    }

    func receive(_ message: DockMessage) {
        guard let claim = message.claim, message.valid else { return }
        switch message.kind {
        case .capture:
            guard let host = message.host else { return }
            candidate = nil
            var reason = "slot"
            if !dockEnabled {
                reason = "disabled"
            } else if !mayCapture(host) {
                reason = "permission"
            } else if let target = WindowBinding.capture(message, fixturePID: fixturePID),
                      verifiedRegion(target, currentOnScreenWindows())?.target(pipState?.aspectRatio) != nil {
                candidate = target
                onDockMessage?(target.message(.accepted), nil)
                return
            }
            onDockMessage?(DockMessage(kind: .rejected, marker: message.marker, claim: claim, reason: reason), nil)
        case .commit:
            guard var target = candidate, target.matches(message) else { return }
            candidate = nil
            guard target.expiresAt > now, target.isFocused,
                  NSWorkspace.shared.frontmostApplication?.processIdentifier == target.pid else {
                onDockMessage?(target.message(.lost, reason: "slot"), nil)
                return
            }
            release(nil)
            target.expiresAt = now + 6
            owner = target
            ensureAXObserver(for: target.pid)
            redock()
            if owner != nil { onDockMessage?(target.message(.renew), status) }
        case .renew:
            guard let target = owner, target.matches(message) else { return }
            guard target.expiresAt > now else { release("expired"); return }
            owner?.expiresAt = now + 6
            evaluateNow()
        case .release:
            if candidate?.matches(message) == true { candidate = nil }
            if owner?.matches(message) == true { release(nil); evaluateNow() }
        case .arm:
            focus = nil
            chromeWindow = nil
            guard let target = owner, target.matches(message), let browser = message.browserPid,
                  let tab = message.tabId, browser == resolveBrowserPid(), target.isFocused,
                  NSWorkspace.shared.frontmostApplication?.processIdentifier == target.pid else { return }
            ensureBrowserAXObserver(for: browser)
            focus = DockFocus(claim: claim, tab: tab, browser: browser, now: now)
        case .restore:
            defer { focus = nil; chromeWindow = nil }
            guard let target = owner, target.matches(message), let tab = message.tabId,
                  let pid = NSWorkspace.shared.frontmostApplication?.processIdentifier,
                  pid == message.browserPid, pid == resolveBrowserPid(),
                  pipState?.active == true, trackedPipFrame != nil,
                  let chromeWindow,
                  let current = copyAXWindow(from: AXUIElementCreateApplication(pid), attribute: kAXFocusedWindowAttribute),
                  CFEqual(current, chromeWindow), target.isFocused,
                  verifiedRegion(target, currentOnScreenWindows()) != nil,
                  focus?.consume(claim: claim, tab: tab, frontmost: pid, now: now) == true else { return }
            // No application-wide activation or fallback to another window.
            AXUIElementPerformAction(target.window, kAXRaiseAction as CFString)
        default: return
        }
    }

    private func observeActivation(_ pid: pid_t) {
        guard focus != nil else { return }
        focus?.activate(pid: pid)
        guard pid == resolveBrowserPid() else { focus = nil; return }
        chromeWindow = copyAXWindow(from: AXUIElementCreateApplication(pid), attribute: kAXFocusedWindowAttribute)
    }

    private func observeFocusChange() {
        guard focus != nil else { return }
        if let chromeWindow, let pid = resolveBrowserPid() {
            guard let current = copyAXWindow(from: AXUIElementCreateApplication(pid), attribute: kAXFocusedWindowAttribute),
                  CFEqual(current, chromeWindow) else { focus = nil; return }
        }
        if owner?.isFocused != true { focus = nil }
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
        let pipActive = pipState?.active == true
        let trusted = (owner != nil || pipActive) &&
            (fixturePID != nil ? AXIsProcessTrusted() : access.allowed(for: owner?.host))
        let windows = (pipActive || owner != nil) ? currentOnScreenWindows() : []
        let browser = resolveBrowserPid()
        var region: DockRegion?
        if let target = owner {
            if trusted && !spaceTransitioning { region = verifiedRegion(target, windows) }
            if region == nil { release(trusted ? "slot" : "permission") }
        }

        var current: DockRect?
        var pipWindow: AXUIElement?
        if pipActive, let browser {
            current = findChromePipBounds(browserPid: browser, onScreenWindows: windows)
            if trusted {
                ensureBrowserAXObserver(for: browser)
                if owner != nil {
                    let found = findChromePipWindow(browserPid: browser, onScreenWindows: windows)
                    current = found?.frame ?? current
                    pipWindow = found?.element
                }
            }
        } else if focus == nil {
            detachBrowserAXObserver()
        }

        if pipActive && (current == nil || (owner != nil && pipWindow == nil)) {
            schedulePipDiscoveryIfNeeded()
            if pipDiscoveryAttempts >= 10 { release("pip") }
        } else {
            cancelPipDiscovery()
        }

        let action = engine.evaluate(enabled: dockEnabled && owner != nil, trusted: trusted,
                                     pipActive: pipActive, region: region,
                                     current: pipWindow == nil ? nil : current, aspectRatio: pipState?.aspectRatio)
        if let pipWindow, let applied = apply(action, to: pipWindow) { current = applied }
        if engine.status == .suspended && pipWindow != nil { release("slot") }
        if pipActive { startDragPollTimer() } else { stopDragPollTimer() }
        publishPipFrameIfChanged(current)
        publishStatusIfChanged()
    }

    private func publishStatusIfChanged() {
        guard status != engine.status else { return }
        status = engine.status
        onStatusChange?(status)
        if let owner { onDockMessage?(owner.message(.renew), status) }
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
        let status = AXObserverCreate(pid, { _, _, notification, refcon in
            guard let refcon else { return }
            let docker = Unmanaged<WindowDocker>.fromOpaque(refcon).takeUnretainedValue()
            if notification as String == kAXFocusedWindowChangedNotification { docker.observeFocusChange() }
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
        let status = AXObserverCreate(pid, { _, _, notification, refcon in
            guard let refcon else { return }
            let docker = Unmanaged<WindowDocker>.fromOpaque(refcon).takeUnretainedValue()
            if notification as String == kAXFocusedWindowChangedNotification { docker.observeFocusChange() }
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

    private func resolveBrowserPid() -> pid_t? {
        if fixturePID != nil, let fixtureBrowser, fixtureBrowser > 0 { return fixtureBrowser }
        guard let browserPid, let pid = Int32(exactly: browserPid), pid > 0,
              let app = NSRunningApplication(processIdentifier: pid), !app.isTerminated else { return nil }

        return app.bundleIdentifier == DockingAccess.chrome ? pid : nil
    }

    private func currentOnScreenWindows() -> [[String: Any]] {
        (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]) ?? []
    }

    private func verifiedRegion(_ target: WindowBinding, _ windows: [[String: Any]]) -> DockRegion? {
        guard target.expiresAt > now, target.hasMarker(),
              readAXBool(target.window, attribute: kAXMinimizedAttribute) != true,
              let frame = readAXFrame(target.window), let slot = readAXFrame(target.slot),
              let screen = screenBoundsInAX(containing: slot) else { return nil }
        let visible = windows.contains { info in
            guard (info[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value == target.pid,
                  (info[kCGWindowIsOnscreen as String] as? NSNumber)?.boolValue == true,
                  let bounds = info[kCGWindowBounds as String] as? NSDictionary,
                  let rect = CGRect(dictionaryRepresentation: bounds) else { return false }
            return frame.isWithin(DockRect(x: rect.minX, y: rect.minY, width: rect.width,
                                           height: rect.height), tolerance: 3)
        }
        return visible ? DockRegion(window: frame, slot: slot, screen: screen) : nil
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
        guard candidateBounds.count == 1 else { return nil }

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
