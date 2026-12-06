import Foundation

public enum OverlayState: String, Codable {
    case waitingForServer, connecting, waitingForTab, active

    public var label: String {
        switch self {
        case .waitingForServer: return "等待 DuetSub 伴侣服务"
        case .connecting: return "正在连接伴侣服务…"
        case .waitingForTab: return "等待浏览器播放"
        case .active: return "已连接"
        }
    }
}

public enum DisplayMode: String, Codable, CaseIterable {
    case bilingual, originalOnly, translationOnly

    public var label: String {
        switch self {
        case .bilingual: return "双语"
        case .originalOnly: return "仅原文"
        case .translationOnly: return "仅译文"
        }
    }

    public var next: Self {
        switch self {
        case .bilingual: return .originalOnly
        case .originalOnly: return .translationOnly
        case .translationOnly: return .bilingual
        }
    }
}

public struct DiagnosticsSnapshot: Codable, Equatable {
    public let state: OverlayState
    public let displayMode: DisplayMode
    public let isLocked: Bool
    public let isVisible: Bool
    public let pipActive: Bool
    public let dockEnabled: Bool
    public let dockStatus: DockStatus
    public let browserPid: Int?
    public let activeTabId: Int?
    public let episodeKey: String?
    public let title: String?
    public let siteLabel: String?
    public let generation: CompanionGeneration?
    public let timeMs: Double?
    public let paused: Bool?
    public let playbackRate: Double?
    public let canControlPlayback: Bool
    public let activeIndex: Int?
    public let nextIndex: Int?
    public let activeLine: PairedSubtitleLine?
    public let cueProgress: Double?
    public let nextLine: PairedSubtitleLine?
    public let snapshotCount: Int
    public let tickCount: Int
    public let lastCommandAck: CommandAck?
}

public final class OverlayViewModel {
    public private(set) var state: OverlayState = .waitingForServer
    public var displayMode: DisplayMode = .bilingual
    public var isLocked = false
    public var isVisible = true
    public var dockEnabled = true
    public var dockStatus: DockStatus = .waitingForPip
    public var browserPid: Int?
    public private(set) var paneLayout: PaneLayout?
    public private(set) var pipState: PipState?
    private var snapshot: SessionSnapshot?
    private var timeline = LyricsTimeline(lines: [])
    private var clock = SubtitleClock()
    private var activeTabId: Int?
    private var snapshotCount = 0
    private var tickCount = 0
    private var lastCommandAck: CommandAck?

    private var matchingTick: PlaybackTick? {
        guard let snapshot, let tick = clock.tick, tick.tabId == snapshot.tabId,
              tick.generation.contentGeneration == snapshot.generation.contentGeneration,
              tick.generation.selectionGeneration == snapshot.generation.selectionGeneration,
              tick.generation >= snapshot.generation else { return nil }
        return tick
    }

    private var commandSnapshot: SessionSnapshot? {
        guard let snapshot, !snapshot.episodeKey.isEmpty else { return nil }
        if let tick = clock.tick, tick.generation.contentGeneration != snapshot.generation.contentGeneration {
            return nil
        }
        return snapshot
    }

    public init() {}

    public func setConnectionState(_ state: OverlayState) {
        self.state = state
        if state != .active {
            activeTabId = nil
            clearSession()
            lastCommandAck = nil
            if state == .waitingForServer || state == .connecting {
                paneLayout = nil
                browserPid = nil
            }
        }
    }

    public func cycleDisplayMode() {
        displayMode = displayMode.next
    }

    public func receive(_ message: CompanionMessage, nowPerfMs: Double, nowEpochMs: Double) {
        guard state == .waitingForTab || state == .active else { return }
        switch message {
        case .tabList(let list):
            activeTabId = list.activeTabId
            if snapshot?.tabId != list.activeTabId || list.activeTabId == nil {
                clearSession()
            }
        case .tabClosed(let tabId):
            if tabId == activeTabId {
                activeTabId = nil
                clearSession()
            }
        case .sessionSnapshot(let incoming):
            acceptSnapshot(incoming)
        case .playbackTick(let incoming):
            guard let snapshot, incoming.tabId == snapshot.tabId,
                  incoming.generation >= snapshot.generation,
                  incoming.timeMs.isFinite, incoming.timeMs >= 0,
                  incoming.playbackRate.isFinite, incoming.playbackRate > 0 else { return }
            if let tick = clock.tick, incoming.generation < tick.generation { return }
            clock.reconcile(incoming, nowPerfMs: nowPerfMs, nowEpochMs: nowEpochMs)
            pipState = incoming.pip
            tickCount += 1
        case .commandAck(let ack):
            lastCommandAck = ack
        case .paneLayout(let layout):
            paneLayout = layout
        case .overlayControl(let control):
            if let visible = control.visible {
                isVisible = visible
            } else if control.toggleVisible == true {
                isVisible.toggle()
            }
            if let enabled = control.dockEnabled {
                dockEnabled = enabled
            }
            if let pid = control.browserPid, pid > 0 {
                browserPid = pid
            }
        default:
            break
        }
    }

    private func acceptSnapshot(_ incoming: SessionSnapshot) {
        if let activeTabId, activeTabId != incoming.tabId { return }
        if let snapshot, snapshot.tabId == incoming.tabId {
            if incoming.generation < snapshot.generation { return }
            if let tick = clock.tick {
                let incomingScope = (incoming.generation.contentGeneration, incoming.generation.selectionGeneration)
                let tickScope = (tick.generation.contentGeneration, tick.generation.selectionGeneration)
                if incomingScope < tickScope { return }
                if incomingScope != tickScope { clock = SubtitleClock() }
            }
            if snapshot.episodeKey != incoming.episodeKey &&
                snapshot.generation.contentGeneration == incoming.generation.contentGeneration {
                clock = SubtitleClock()
            }
        } else {
            clock = SubtitleClock()
        }
        activeTabId = incoming.tabId
        snapshot = incoming
        timeline = LyricsTimeline(lines: incoming.lines)
        state = .active
        snapshotCount += 1
    }

    private func clearSession() {
        snapshot = nil
        timeline = LyricsTimeline(lines: [])
        clock = SubtitleClock()
        pipState = nil
        if state == .active { state = .waitingForTab }
    }

    public func makeCommand(_ action: CommandAction) -> CompanionCommand? {
        guard state == .active || state == .waitingForTab else { return nil }
        let cmdId = "overlay-" + UUID().uuidString
        switch action {
        case .pinTab:
            return CompanionCommand(cmdId: cmdId, targetTabId: nil, expectedEpisodeKey: nil,
                                    expectedContentGeneration: nil, action: action)
        case .focusTab(let tabId):
            guard let target = tabId ?? activeTabId else { return nil }
            return CompanionCommand(cmdId: cmdId, targetTabId: target, expectedEpisodeKey: nil,
                                    expectedContentGeneration: nil, action: action)
        default:
            guard let snapshot = commandSnapshot else { return nil }
            return CompanionCommand(cmdId: cmdId, targetTabId: snapshot.tabId,
                                    expectedEpisodeKey: snapshot.episodeKey,
                                    expectedContentGeneration: snapshot.generation.contentGeneration, action: action)
        }
    }

    public func diagnostics(at nowPerfMs: Double) -> DiagnosticsSnapshot {
        let tick = matchingTick
        let time = tick == nil ? nil : clock.estimate(at: nowPerfMs)
        let cursor = time.map { timeline.locate(atMs: $0) }
        let activeIndex = cursor?.activeIndex
        let nextIndex = cursor?.nextIndex
        let activeLine = activeIndex.map { timeline.lines[$0] }
        return DiagnosticsSnapshot(
            state: state, displayMode: displayMode, isLocked: isLocked,
            isVisible: isVisible, pipActive: pipState?.active ?? false,
            dockEnabled: dockEnabled, dockStatus: dockStatus, browserPid: browserPid,
            activeTabId: activeTabId, episodeKey: snapshot?.episodeKey, title: snapshot?.title,
            siteLabel: snapshot.map { Self.siteLabel(for: $0.siteId.rawValue) },
            generation: tick?.generation ?? snapshot?.generation,
            timeMs: time, paused: tick?.paused, playbackRate: tick?.playbackRate,
            canControlPlayback: commandSnapshot != nil,
            activeIndex: activeIndex, nextIndex: nextIndex,
            activeLine: activeLine, cueProgress: Self.cueProgress(for: activeLine, at: time),
            nextLine: nextIndex.map { timeline.lines[$0] },
            snapshotCount: snapshotCount, tickCount: tickCount, lastCommandAck: lastCommandAck
        )
    }

    static func cueProgress(for line: PairedSubtitleLine?, at timeMs: Double?) -> Double? {
        guard let line, let timeMs, line.endMs > line.startMs else { return nil }
        return min(1, max(0, (timeMs - line.startMs) / (line.endMs - line.startMs)))
    }

    private static func siteLabel(for siteID: String) -> String {
        switch siteID {
        case "youtube": return "YouTube"
        case "netflix": return "Netflix"
        case "max": return "Max"
        case "disneyplus": return "Disney+"
        case "primevideo": return "Prime Video"
        default: return siteID.capitalized
        }
    }
}
