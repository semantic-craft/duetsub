import Foundation

public let companionProtocolVersion = 1

public struct CompanionGeneration: Codable, Equatable, Comparable {
    public let contentGeneration: Int
    public let selectionGeneration: Int
    public let clockGeneration: Int

    public static func < (lhs: Self, rhs: Self) -> Bool {
        (lhs.contentGeneration, lhs.selectionGeneration, lhs.clockGeneration) <
            (rhs.contentGeneration, rhs.selectionGeneration, rhs.clockGeneration)
    }
}

public enum SiteID: String, Codable {
    case netflix, primevideo, max, youtube, disneyplus
}

public struct PairedSubtitleLine: Codable, Equatable {
    public let id: String
    public let startMs: Double
    public let endMs: Double
    public let topText: String
    public let bottomText: String
    public let machineTranslated: Bool
}

public struct SessionSnapshot: Codable, Equatable {
    public let tabId: Int
    public let siteId: SiteID
    public let title: String
    public let episodeKey: String
    public let generation: CompanionGeneration
    public let topLang: String
    public let bottomLang: String
    public let lines: [PairedSubtitleLine]
}

public struct PipState: Codable, Equatable {
    public let active: Bool
    public let aspectRatio: Double?

    public init(active: Bool, aspectRatio: Double? = nil) {
        self.active = active
        self.aspectRatio = aspectRatio
    }
}

public enum DockStatus: String, Codable, Equatable, Sendable {
    case disabled
    case unavailable
    case waitingForPip = "waiting-for-pip"
    case suspended
    case docked
    case undocked
}

public enum DisplayMode: String, Codable, CaseIterable, Sendable {
    case bilingual = "bilingual"
    case originalOnly = "top-only"
    case translationOnly = "bottom-only"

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

public struct PaneLayout: Codable, Equatable {
    public let dockSlotVisible: Bool
    public let dockEnabled: Bool
    public let paneWidth: Double
    public let slotTopOffset: Double
    public let slotInsetX: Double

    public init(dockSlotVisible: Bool, dockEnabled: Bool, paneWidth: Double,
                slotTopOffset: Double, slotInsetX: Double) {
        self.dockSlotVisible = dockSlotVisible
        self.dockEnabled = dockEnabled
        self.paneWidth = paneWidth
        self.slotTopOffset = slotTopOffset
        self.slotInsetX = slotInsetX
    }
}

public struct DockMessage: Codable, Equatable {
    public enum Kind: String, Codable {
        case request, capture, accepted, rejected, commit, renew, release, cancel, lost, arm, restore
    }

    public enum Host: String, Codable { case antigravity, codex }

    public let kind: Kind
    public let marker: String
    public let claim: Int?
    public let host: Host?
    public let reason: String?
    public let browserPid: Int32?
    public let tabId: Int?

    public init(kind: Kind, marker: String, claim: Int, reason: String? = nil) {
        self.kind = kind
        self.marker = marker
        self.claim = claim
        self.reason = reason
        self.host = nil
        self.browserPid = nil
        self.tabId = nil
    }

    public var valid: Bool {
        guard marker.utf8.count == 40,
              marker.range(of: "^DuetSub-[0-9a-f]{32}$", options: .regularExpression) != nil else { return false }
        if kind == .request || kind == .cancel { return claim == nil }
        guard let claim, (1...9007199254740991).contains(claim) else { return false }
        switch kind {
        case .capture: return host != nil
        case .lost, .rejected: return (1...64).contains(reason?.count ?? 0)
        case .arm, .restore: return (browserPid ?? 0) > 0 && (tabId ?? -1) >= 0
        default: return true
        }
    }
}

public struct OverlayControl: Codable, Equatable {
    public let docking: DockMessage?
    public let visible: Bool?
    public let toggleVisible: Bool?
    public let dockEnabled: Bool?
    public let redock: Bool?
    public let browserPid: Int?
    public let dockStatus: DockStatus?
    public let overlayVisible: Bool?
    public let displayMode: DisplayMode?
    public let locked: Bool?

    private enum CodingKeys: String, CodingKey {
        case docking, visible, toggleVisible, dockEnabled, redock, browserPid, dockStatus, overlayVisible, displayMode, locked
    }

    public init(visible: Bool? = nil, toggleVisible: Bool? = nil, dockEnabled: Bool? = nil,
                redock: Bool? = nil, browserPid: Int? = nil, dockStatus: DockStatus? = nil,
                overlayVisible: Bool? = nil, displayMode: DisplayMode? = nil, locked: Bool? = nil,
                docking: DockMessage? = nil) {
        self.docking = docking
        self.visible = visible
        self.toggleVisible = toggleVisible
        self.dockEnabled = dockEnabled
        self.redock = redock
        self.browserPid = browserPid
        self.dockStatus = dockStatus
        self.overlayVisible = overlayVisible
        self.displayMode = displayMode
        self.locked = locked
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        docking = try container.decodeIfPresent(DockMessage.self, forKey: .docking)
        if docking?.valid == false {
            throw DecodingError.dataCorruptedError(forKey: .docking, in: container,
                                                   debugDescription: "Invalid dock claim")
        }
        visible = try container.decodeIfPresent(Bool.self, forKey: .visible)
        toggleVisible = try container.decodeIfPresent(Bool.self, forKey: .toggleVisible)
        dockEnabled = try container.decodeIfPresent(Bool.self, forKey: .dockEnabled)
        redock = try container.decodeIfPresent(Bool.self, forKey: .redock)
        browserPid = try container.decodeIfPresent(Int.self, forKey: .browserPid)
        dockStatus = try container.decodeIfPresent(DockStatus.self, forKey: .dockStatus)
        overlayVisible = try container.decodeIfPresent(Bool.self, forKey: .overlayVisible)
        if let rawMode = try container.decodeIfPresent(String.self, forKey: .displayMode) {
            displayMode = DisplayMode(rawValue: rawMode)
        } else {
            displayMode = nil
        }
        locked = try container.decodeIfPresent(Bool.self, forKey: .locked)
    }
}

public struct PlaybackTick: Codable, Equatable {
    public let tabId: Int
    public let generation: CompanionGeneration
    public let timeMs: Double
    public let paused: Bool
    public let playbackRate: Double
    public let sentAtEpochMs: Double
    public let pip: PipState?

    public init(tabId: Int, generation: CompanionGeneration, timeMs: Double, paused: Bool,
                playbackRate: Double, sentAtEpochMs: Double, pip: PipState? = nil) {
        self.tabId = tabId
        self.generation = generation
        self.timeMs = timeMs
        self.paused = paused
        self.playbackRate = playbackRate
        self.sentAtEpochMs = sentAtEpochMs
        self.pip = pip
    }
}

public struct TabSummary: Codable, Equatable {
    public let tabId: Int
    public let siteId: SiteID
    public let title: String
    public let episodeKey: String
    public let playing: Bool
    public let hasSubtitles: Bool
}

public struct TabList: Codable, Equatable {
    public let tabs: [TabSummary]
    public let activeTabId: Int?
    public let pinnedTabId: Int?

    private enum CodingKeys: String, CodingKey {
        case tabs, activeTabId, pinnedTabId
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(tabs, forKey: .tabs)
        try container.encode(activeTabId, forKey: .activeTabId)
        try container.encode(pinnedTabId, forKey: .pinnedTabId)
    }
}

public struct CommandAck: Codable, Equatable {
    public let cmdId: String
    public let ok: Bool
    public let appliedTimeMs: Double?
    public let paused: Bool?
    public let browserHint: String?
    public let handledAtEpochMs: Double
    public let error: String?
}

public enum CommandAction: Equatable {
    case togglePlay
    case seekRelative(Double)
    case seekTo(Double)
    case pinTab(Int?)
    case focusTab(Int?)
    case exitPip
    case promptPip
}

public struct CompanionCommand: Codable, Equatable {
    public let cmdId: String
    public let targetTabId: Int?
    public let expectedEpisodeKey: String?
    public let expectedContentGeneration: Int?
    public let expectedSelectionGeneration: Int?
    public let action: CommandAction

    private enum CodingKeys: String, CodingKey {
        case cmdId, targetTabId, expectedEpisodeKey, expectedContentGeneration, expectedSelectionGeneration
        case action, deltaMs, timeMs, tabId
    }

    private enum ActionName: String, Codable {
        case togglePlay = "toggle-play"
        case seekRelative = "seek-relative"
        case seekTo = "seek-to"
        case pinTab = "pin-tab"
        case focusTab = "focus-tab"
        case exitPip = "exit-pip"
        case promptPip = "prompt-pip"
    }

    public init(cmdId: String, targetTabId: Int?, expectedEpisodeKey: String?,
                expectedContentGeneration: Int?, expectedSelectionGeneration: Int? = nil, action: CommandAction) {
        self.expectedSelectionGeneration = expectedSelectionGeneration
        self.cmdId = cmdId
        self.targetTabId = targetTabId
        self.expectedEpisodeKey = expectedEpisodeKey
        self.expectedContentGeneration = expectedContentGeneration
        self.action = action
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        cmdId = try container.decode(String.self, forKey: .cmdId)
        targetTabId = try container.decodeIfPresent(Int.self, forKey: .targetTabId)
        expectedEpisodeKey = try container.decodeIfPresent(String.self, forKey: .expectedEpisodeKey)
        expectedSelectionGeneration = try container.decodeIfPresent(Int.self, forKey: .expectedSelectionGeneration)
        expectedContentGeneration = try container.decodeIfPresent(Int.self, forKey: .expectedContentGeneration)
        switch try container.decode(ActionName.self, forKey: .action) {
        case .togglePlay: action = .togglePlay
        case .seekRelative: action = .seekRelative(try container.decode(Double.self, forKey: .deltaMs))
        case .seekTo: action = .seekTo(try container.decode(Double.self, forKey: .timeMs))
        case .pinTab: action = .pinTab(try container.decode(Int?.self, forKey: .tabId))
        case .focusTab: action = .focusTab(try container.decodeIfPresent(Int.self, forKey: .tabId))
        case .exitPip: action = .exitPip
        case .promptPip: action = .promptPip
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(cmdId, forKey: .cmdId)
        try container.encodeIfPresent(targetTabId, forKey: .targetTabId)
        try container.encodeIfPresent(expectedEpisodeKey, forKey: .expectedEpisodeKey)
        try container.encodeIfPresent(expectedSelectionGeneration, forKey: .expectedSelectionGeneration)
        try container.encodeIfPresent(expectedContentGeneration, forKey: .expectedContentGeneration)
        switch action {
        case .togglePlay:
            try container.encode(ActionName.togglePlay, forKey: .action)
        case .seekRelative(let deltaMs):
            try container.encode(ActionName.seekRelative, forKey: .action)
            try container.encode(deltaMs, forKey: .deltaMs)
        case .seekTo(let timeMs):
            try container.encode(ActionName.seekTo, forKey: .action)
            try container.encode(timeMs, forKey: .timeMs)
        case .pinTab(let tabId):
            try container.encode(ActionName.pinTab, forKey: .action)
            try container.encode(tabId, forKey: .tabId)
        case .focusTab(let tabId):
            try container.encode(ActionName.focusTab, forKey: .action)
            try container.encodeIfPresent(tabId, forKey: .tabId)
        case .exitPip:
            try container.encode(ActionName.exitPip, forKey: .action)
        case .promptPip:
            try container.encode(ActionName.promptPip, forKey: .action)
        }
    }
}

public enum CompanionMessage: Codable, Equatable {
    case sessionSnapshot(SessionSnapshot)
    case playbackTick(PlaybackTick)
    case tabList(TabList)
    case tabClosed(Int)
    case companionCommand(CompanionCommand)
    case commandAck(CommandAck)
    case paneLayout(PaneLayout)
    case overlayControl(OverlayControl)
    case requestSync
    case ping(Double)
    case pong(Double)

    private enum CodingKeys: String, CodingKey {
        case version, type, tabId, sentAtEpochMs
    }

    private enum MessageType: String, Codable {
        case sessionSnapshot = "session-snapshot"
        case playbackTick = "playback-tick"
        case tabList = "tab-list"
        case tabClosed = "tab-closed"
        case companionCommand = "companion-command"
        case commandAck = "command-ack"
        case paneLayout = "pane-layout"
        case overlayControl = "overlay-control"
        case requestSync = "request-sync"
        case ping, pong
    }

    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        guard try container.decode(Int.self, forKey: .version) == companionProtocolVersion else {
            throw DecodingError.dataCorruptedError(forKey: .version, in: container,
                                                   debugDescription: "Unsupported companion protocol version")
        }
        switch try container.decode(MessageType.self, forKey: .type) {
        case .sessionSnapshot: self = .sessionSnapshot(try SessionSnapshot(from: decoder))
        case .playbackTick: self = .playbackTick(try PlaybackTick(from: decoder))
        case .tabList: self = .tabList(try TabList(from: decoder))
        case .tabClosed: self = .tabClosed(try container.decode(Int.self, forKey: .tabId))
        case .companionCommand: self = .companionCommand(try CompanionCommand(from: decoder))
        case .commandAck: self = .commandAck(try CommandAck(from: decoder))
        case .paneLayout: self = .paneLayout(try PaneLayout(from: decoder))
        case .overlayControl: self = .overlayControl(try OverlayControl(from: decoder))
        case .requestSync: self = .requestSync
        case .ping: self = .ping(try container.decode(Double.self, forKey: .sentAtEpochMs))
        case .pong: self = .pong(try container.decode(Double.self, forKey: .sentAtEpochMs))
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(companionProtocolVersion, forKey: .version)
        let type: MessageType
        switch self {
        case .sessionSnapshot(let message):
            type = .sessionSnapshot
            try message.encode(to: encoder)
        case .playbackTick(let message):
            type = .playbackTick
            try message.encode(to: encoder)
        case .tabList(let message):
            type = .tabList
            try message.encode(to: encoder)
        case .tabClosed(let tabId):
            type = .tabClosed
            try container.encode(tabId, forKey: .tabId)
        case .companionCommand(let message):
            type = .companionCommand
            try message.encode(to: encoder)
        case .commandAck(let message):
            type = .commandAck
            try message.encode(to: encoder)
        case .paneLayout(let message):
            type = .paneLayout
            try message.encode(to: encoder)
        case .overlayControl(let message):
            type = .overlayControl
            try message.encode(to: encoder)
        case .requestSync:
            type = .requestSync
        case .ping(let sentAtEpochMs):
            type = .ping
            try container.encode(sentAtEpochMs, forKey: .sentAtEpochMs)
        case .pong(let sentAtEpochMs):
            type = .pong
            try container.encode(sentAtEpochMs, forKey: .sentAtEpochMs)
        }
        try container.encode(type, forKey: .type)
    }
}
