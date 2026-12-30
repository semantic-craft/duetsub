import {
  bindDesktopTokens, createDesktopTokens, DockOwnership, type DesktopTokens,
} from './docking';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import {
  createServer,
  type IncomingMessage,
  type Server as HttpServer,
} from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer, type RawData } from 'ws';

import {
  INITIAL_ARBITRATOR_STATE,
  reduceArbitrator,
  selectTabListMessage,
  type ArbitratedTab,
  type ArbitratorResult,
  type ArbitratorState,
} from '../../src/companion/arbitrator';
import {
  COMPANION_DEFAULT_PORT,
  COMPANION_PROTOCOL_VERSION,
  COMPANION_STABLE_EXTENSION_ID,
  COMPANION_STORE_EXTENSION_ID,
  matchesPlaybackSource,
  parseCompanionWireMessage,
  type CommandAckMessage,
  type CommandEpisodeExpectation,
  type CompanionCommandAction,
  type CompanionCommandMessage,
  type CompanionWireMessage,
  type OverlayControlMessage,
  type DockMessage,
  type PaneLayoutMessage,
  type PlaybackTickMessage,
  type SessionSnapshotMessage,
  type TabClosedMessage,
} from '../../src/companion/protocol';
import type {
  AgentRuntimeState,
  HubOverlayControlPayload,
} from './agent-domain';
import {
  createMacBrowserFocuser,
  resolveMacPeerInfo,
  type BrowserFocuser,
} from './browser-focus';
import { SelectionRouter } from './selection-router';
import type { OverlayLauncher } from './overlay-launcher';
import {
  COMPANION_SESSION_FILE_VERSION,
  removeCompanionSessionFileIfOwned,
  writeCompanionSessionFile,
  type PaneBootstrapPayload,
} from './session-file';

export type { PaneBootstrapPayload };

const DEFAULT_BIND_RETRY_DELAY_MS = 150;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 15_000;
const DEFAULT_COMMAND_TIMEOUT_MS = 5_000;
const DEFAULT_EXTENSION_DISCONNECT_GRACE_MS = 5_000;
const DEFAULT_MAX_MISSED_PONGS = 2;
const DEFAULT_MAX_PAYLOAD_BYTES = 4 * 1024 * 1024;
const DEFAULT_MAX_PENDING_COMMANDS_PER_PANE = 32;
const DEFAULT_MAX_PANE_BUFFERED_BYTES = 1024 * 1024;
const PIP_RETURN_WINDOW_MS = 15_000;
const DEFAULT_PIP_RETURN_DELAY_MS = 400;
const DEFAULT_OVERLAY_LAUNCH_COOLDOWN_MS = 10_000;
const FORBIDDEN_RESPONSE =
  'HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n';

type ClientRole = 'extension' | 'pane';

export interface CompanionHubAddress {
  readonly host: '127.0.0.1';
  readonly port: number;
  readonly wsBaseUrl: string;
}

export interface CompanionHubOptions {
  readonly sessionFilePath?: string | null;
  readonly port?: number;
  readonly sessionToken?: string;
  readonly allowedExtensionOrigins?: readonly string[];
  readonly env?: NodeJS.ProcessEnv;
  readonly bindRetries?: number;
  readonly bindRetryDelayMs?: number;
  readonly heartbeatIntervalMs?: number;
  readonly commandTimeoutMs?: number;
  readonly extensionDisconnectGraceMs?: number;
  readonly maxMissedPongs?: number;
  readonly maxPayloadBytes?: number;
  readonly maxPendingCommandsPerPane?: number;
  readonly maxPaneBufferedBytes?: number;
  readonly focusBrowserApp?: BrowserFocuser;
  readonly ensureOverlayApp?: OverlayLauncher;
  readonly overlayLaunchCooldownMs?: number;
  readonly pipReturnDelayMs?: number;
  readonly resolvePeerPid?: (peerPort: number, hubPort: number) => Promise<number | null>;
  readonly now?: () => number;
}

export interface CompanionHubDiagnostics {
  readonly activeRollbacks: readonly string[];
  readonly extensionConnections: number;
  readonly paneConnections: number;
  readonly trackedTabs: number;
  readonly pendingCommands: number;
  readonly rejectedUpgrades: number;
  readonly droppedStaleMessages: number;
  readonly reapedZombieSockets: number;
  readonly backpressureDroppedTicks: number;
  readonly rateLimitedCommands: number;
}

interface Connection {
  readonly socket: WebSocket;
  missedPongs: number;
  pongChannel?: 'protocol' | 'application';
}

interface ExtensionConnection extends Connection {
  readonly role: 'extension';
  readonly routedTabs: Map<number, number>;
  readonly peerPort?: number;
  browserPid?: number;
  browserSessionId?: string;
}

interface PaneConnection extends Connection {
  readonly role: 'pane';
  readonly desktop?: keyof DesktopTokens;
  readonly pendingIds: Set<string>;
}

type ClientConnection = ExtensionConnection | PaneConnection;

interface TabOwner {
  readonly extension: ExtensionConnection;
  readonly rawTabId: number;
}

export interface LocalCommandTarget extends CommandEpisodeExpectation {
  readonly targetTabId?: number;
  readonly cmdId?: string;
}

type CommandResponder =
  | { readonly kind: 'pane'; readonly pane: PaneConnection }
  | { readonly kind: 'local'; readonly resolve: (ack: CommandAckMessage) => void };

interface PendingCommand {
  readonly cmdId: string;
  readonly action: CompanionCommandMessage['action'];
  readonly routedTabId: number;
  readonly responder: CommandResponder;
  readonly extension: ExtensionConnection;
  readonly timer: ReturnType<typeof setTimeout>;
  phase: 'awaiting-ack' | 'focusing';
}

interface PendingPipReturn {
  readonly claim: number;
  readonly marker: string;
  readonly cmdId: string;
  readonly browserPid: number;
  acknowledged: boolean;
  activated: boolean;
  readonly tabId: number;
  readonly expiresAtMs: number;
}

export class CompanionHub {
  private readonly sessionFilePath: string | null;
  private readonly configuredPort: number;
  private readonly sessionToken: string;
  private readonly allowedExtensionOrigins: ReadonlySet<string>;
  private readonly bindRetries: number;
  private readonly bindRetryDelayMs: number;
  private readonly heartbeatIntervalMs: number;
  private readonly commandTimeoutMs: number;
  private readonly extensionDisconnectGraceMs: number;
  private readonly maxMissedPongs: number;
  private readonly maxPendingCommandsPerPane: number;
  private readonly maxPaneBufferedBytes: number;
  private readonly focusBrowserApp: BrowserFocuser;
  private readonly ensureOverlayApp?: OverlayLauncher;
  private readonly overlayLaunchCooldownMs: number;
  private readonly pipReturnDelayMs: number;
  private readonly resolvePeerPid: (peerPort: number, hubPort: number) => Promise<number | null>;
  private readonly now: () => number;

  private readonly httpServer: HttpServer;
  private readonly wss: WebSocketServer;
  private readonly connections = new Map<WebSocket, ClientConnection>();
  private readonly tabOwners = new Map<number, TabOwner>();
  private readonly disconnectTimers = new Set<ReturnType<typeof setTimeout>>();
  private readonly pendingCommands = new Map<string, PendingCommand>();
  private readonly counters = {
    rejectedUpgrades: 0,
    droppedStaleMessages: 0,
    reapedZombieSockets: 0,
    backpressureDroppedTicks: 0,
    rateLimitedCommands: 0,
  };

  private nextRoutedTabId = Number.MAX_SAFE_INTEGER;
  private arbitratorState: ArbitratorState = INITIAL_ARBITRATOR_STATE;
  private cachedSnapshotTab: ArbitratedTab | null = null;
  private cachedSnapshotJson: string | null = null;
  private readonly selection: SelectionRouter;
  private readonly desktopTokens = createDesktopTokens();
  private readonly docking = new DockOwnership<PaneConnection>(
    (pane, docking, dockStatus) => this.sendJson(pane.socket, {
      type: 'overlay-control', version: COMPANION_PROTOCOL_VERSION, docking, dockStatus,
    }),
    (message) => this.sendToHelper(message),
    () => {
      this.lastPaneLayout = null;
      this.cancelReturn();
    },
    () => this.now(),
  );

  private sendToHelper(docking: DockMessage) {
    if (!this.overlayConnection) return;
    this.sendJson(this.overlayConnection.socket, {
      type: 'overlay-control', version: COMPANION_PROTOCOL_VERSION, docking,
    });
  }

  private lastPaneLayout: PaneLayoutMessage | null = null;
  private overlayConnection: PaneConnection | null = null;
  private lastOverlayLaunchMs = -Infinity;
  private lastOverlayControl: OverlayControlMessage | null = null;
  private pendingPipReturn: PendingPipReturn | null = null;
  private pipReturnTimer: ReturnType<typeof setTimeout> | null = null;
  private boundPort: number | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private started = false;

  constructor(options: CompanionHubOptions = {}) {
    this.sessionFilePath = options.sessionFilePath ?? null;
    const env = options.env ?? process.env;
    this.configuredPort =
      options.port ??
      parsePortEnv(env.DUETSUB_COMPANION_PORT) ??
      COMPANION_DEFAULT_PORT;
    this.sessionToken =
      options.sessionToken ?? randomBytes(32).toString('hex');
    this.allowedExtensionOrigins = resolveAllowedExtensionOrigins(options, env);
    this.bindRetries = Math.max(0, options.bindRetries ?? 0);
    this.bindRetryDelayMs =
      options.bindRetryDelayMs ?? DEFAULT_BIND_RETRY_DELAY_MS;
    this.heartbeatIntervalMs =
      options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
    this.commandTimeoutMs =
      options.commandTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;
    this.selection = new SelectionRouter(this.commandTimeoutMs);
    this.extensionDisconnectGraceMs =
      options.extensionDisconnectGraceMs ?? DEFAULT_EXTENSION_DISCONNECT_GRACE_MS;
    this.maxMissedPongs = options.maxMissedPongs ?? DEFAULT_MAX_MISSED_PONGS;
    this.maxPendingCommandsPerPane =
      options.maxPendingCommandsPerPane ?? DEFAULT_MAX_PENDING_COMMANDS_PER_PANE;
    this.maxPaneBufferedBytes =
      options.maxPaneBufferedBytes ?? DEFAULT_MAX_PANE_BUFFERED_BYTES;
    this.focusBrowserApp =
      options.focusBrowserApp ?? createMacBrowserFocuser({ env });
    this.ensureOverlayApp = options.ensureOverlayApp;
    this.overlayLaunchCooldownMs = Math.max(
      0,
      options.overlayLaunchCooldownMs ?? DEFAULT_OVERLAY_LAUNCH_COOLDOWN_MS,
    );
    this.pipReturnDelayMs = Math.max(
      0,
      options.pipReturnDelayMs ?? (env.VITEST ? 0 : DEFAULT_PIP_RETURN_DELAY_MS),
    );
    this.resolvePeerPid =
      options.resolvePeerPid ??
      (process.platform === 'darwin' && !env.VITEST
        ? (peerPort, hubPort) =>
            resolveMacPeerInfo(peerPort, hubPort).then((info) => info?.appPid ?? null)
        : async () => null);
    this.now = options.now ?? (() => Date.now());

    this.httpServer = createServer((_req, res) => {
      res.writeHead(404, { Connection: 'close' });
      res.end();
    });
    this.wss = new WebSocketServer({
      noServer: true,
      maxPayload: options.maxPayloadBytes ?? DEFAULT_MAX_PAYLOAD_BYTES,
    });

    this.httpServer.on('upgrade', (req, socket, head) => {
      this.handleUpgrade(req, socket, head);
    });
    this.wss.on('error', () => undefined);
  }

  async start(bindRetries = this.bindRetries): Promise<CompanionHubAddress> {
    if (this.started && this.boundPort !== null) {
      return this.buildAddress(this.boundPort);
    }

    for (let attempt = 0; attempt <= bindRetries; attempt += 1) {
      try {
        await listenOnce(this.httpServer, this.configuredPort, '127.0.0.1');
        break;
      } catch (err) {
        if (isAddrInUseError(err) && attempt < bindRetries) {
          await delay(this.bindRetryDelayMs);
          continue;
        }
        throw err;
      }
    }

    this.httpServer.on('error', () => undefined);
    const address = this.httpServer.address();
    if (address === null || typeof address === 'string') {
      throw new Error('Failed to resolve CompanionHub TCP address');
    }
    this.boundPort = address.port;
    this.started = true;
    if (this.sessionFilePath) {
      const { port, sessionToken, wsUrl } = this.getBootstrapPayload();
      try {
        await writeCompanionSessionFile(this.sessionFilePath, {
          version: COMPANION_SESSION_FILE_VERSION,
          host: '127.0.0.1',
          port,
          pid: process.pid,
          sessionToken,
          desktopTokens: this.desktopTokens,
          wsUrl,
          startedAtEpochMs: this.now(),
        });
      } catch (err) {
        await this.stop().catch(() => undefined);
        throw err;
      }
    }
    this.updateHeartbeat();
    return this.buildAddress(this.boundPort);
  }

  async stop(): Promise<void> {
    this.stopHeartbeat();

    for (const pending of [...this.pendingCommands.values()]) {
      this.releasePending(pending);
      if (pending.responder.kind === 'local') {
        this.rejectCommand(
          pending.responder,
          pending.cmdId,
          'extension-disconnected',
        );
      }
    }
    for (const timer of this.disconnectTimers) {
      clearTimeout(timer);
    }
    this.disconnectTimers.clear();
    this.selection.stop();
    this.connections.clear();
    this.tabOwners.clear();
    this.arbitratorState = INITIAL_ARBITRATOR_STATE;
    this.cachedSnapshotTab = null;
    this.cachedSnapshotJson = null;
    this.lastPaneLayout = null;
    this.docking.disconnect();
    this.overlayConnection = null;
    this.lastOverlayControl = null;
    this.pendingPipReturn = null;
    if (this.pipReturnTimer !== null) {
      clearTimeout(this.pipReturnTimer);
      this.pipReturnTimer = null;
    }

    for (const ws of this.wss.clients) {
      ws.terminate();
    }

    if (!this.started) {
      return;
    }
    this.started = false;
    this.boundPort = null;

    await new Promise<void>((resolve) => {
      this.wss.close(() => resolve());
    });
    this.httpServer.closeAllConnections?.();
    await new Promise<void>((resolve) => {
      this.httpServer.close(() => resolve());
    });
    if (this.sessionFilePath) {
      await removeCompanionSessionFileIfOwned(this.sessionFilePath, process.pid, this.sessionToken);
    }
  }

  getAddress(): CompanionHubAddress | null {
    if (this.boundPort === null) return null;
    return this.buildAddress(this.boundPort);
  }

  getDiagnostics(): CompanionHubDiagnostics {
    let extensionConnections = 0;
    for (const connection of this.connections.values()) {
      if (connection.role === 'extension') extensionConnections += 1;
    }
    return Object.freeze({
      activeRollbacks: Object.freeze(
        ['DUETSUB_NO_FAST_PROBE', 'DUETSUB_NO_LAZY_HEARTBEAT'].filter(name => process.env[name] === '1'),
      ),
      extensionConnections,
      paneConnections: this.connections.size - extensionConnections,
      trackedTabs: this.arbitratorState.tabs.size,
      pendingCommands: this.pendingCommands.size,
      ...this.counters,
    });
  }

  getBootstrapPayload(): PaneBootstrapPayload {
    const port = this.boundPort ?? this.configuredPort;
    const activeTab = getActiveTab(this.arbitratorState);
    return bindDesktopTokens({
      wsUrl: `ws://127.0.0.1:${port}/ws?role=pane`,
      sessionToken: this.sessionToken,
      port,
      tabList: selectTabListMessage(this.arbitratorState),
      activeSnapshot:
        activeTab === null ? null : toSessionSnapshotMessage(activeTab),
      activeTick: activeTab?.lastTick ?? null,
    }, this.desktopTokens);
  }

  getAgentHubState(): AgentRuntimeState {
    const port = this.boundPort ?? this.configuredPort;
    const activeTab = getActiveTab(this.arbitratorState);
    return {
      port,
      role: 'primary',
      overlayConnected: this.overlayConnection !== null,
      tabList: selectTabListMessage(this.arbitratorState),
      activeSnapshot:
        activeTab === null ? null : toSessionSnapshotMessage(activeTab),
      activeTick: activeTab?.lastTick ?? null,
      paneLayout: this.lastPaneLayout,
      overlayControl: this.buildOverlayControlReplay(),
    };
  }

  dispatchLocalCommand(
    action: CompanionCommandAction,
    target: LocalCommandTarget = {},
  ): Promise<CommandAckMessage> {
    const cmdId = target.cmdId ?? `local-${randomBytes(8).toString('hex')}`;
    const command: CompanionCommandMessage = {
      ...action,
      version: COMPANION_PROTOCOL_VERSION,
      type: 'companion-command',
      cmdId,
      ...(target.targetTabId === undefined
        ? {}
        : { targetTabId: target.targetTabId }),
      ...(target.expectedEpisodeKey === undefined
        ? {}
        : { expectedEpisodeKey: target.expectedEpisodeKey }),
      ...(target.expectedContentGeneration === undefined
        ? {}
        : { expectedContentGeneration: target.expectedContentGeneration }),
      ...(target.expectedSelectionGeneration === undefined
        ? {}
        : { expectedSelectionGeneration: target.expectedSelectionGeneration }),
    };
    return new Promise<CommandAckMessage>((resolve) => {
      this.dispatchCommand({ kind: 'local', resolve }, command);
    });
  }

  dispatchLocalOverlayControl(control: HubOverlayControlPayload): void {
    this.applyOverlayControl(null, {
      version: COMPANION_PROTOCOL_VERSION,
      type: 'overlay-control',
      ...control,
    });
  }

  private buildAddress(port: number): CompanionHubAddress {
    return {
      host: '127.0.0.1',
      port,
      wsBaseUrl: `ws://127.0.0.1:${port}/ws`,
    };
  }

  private handleUpgrade(
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ): void {
    const role = this.authorizeUpgrade(req);
    if (role === null) {
      this.counters.rejectedUpgrades += 1;
      rejectUpgrade(socket);
      return;
    }

    let accepted = false;
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      accepted = true;
      if (role === 'selection') this.selection.accept(ws);
      else this.handleConnection(ws, role, req.socket.remotePort);
    });
    if (!accepted) this.counters.rejectedUpgrades += 1;
  }

  private authorizeUpgrade(req: IncomingMessage): ClientRole | keyof DesktopTokens | 'selection' | null {
    if (!isLoopbackAddress(req.socket.remoteAddress)) {
      return null;
    }

    let url: URL;
    try {
      url = new URL(req.url ?? '/', 'http://127.0.0.1');
    } catch {
      return null;
    }

    if (url.pathname !== '/ws') {
      return null;
    }

    const role = url.searchParams.get('role');
    if (role === 'extension') {
      const origin = req.headers.origin;
      if (
        typeof origin !== 'string' ||
        !this.allowedExtensionOrigins.has(origin)
      ) {
        return null;
      }
      return 'extension';
    }

    if (role === 'selection') {
      const token = url.searchParams.get('token');
      return req.headers.origin === undefined && token !== null &&
        safeTokenEquals(token, this.sessionToken) ? 'selection' : null;
    }

    if (role === 'pane') {
      const token = url.searchParams.get('token');
      if (token === null) return null;
      if (safeTokenEquals(token, this.sessionToken)) return 'pane';
      for (const role of ['helper', 'antigravity', 'codex'] as const) {
        if (safeTokenEquals(token, this.desktopTokens[role])) return role;
      }
    }

    return null;
  }

  private handleConnection(ws: WebSocket, role: ClientRole | keyof DesktopTokens, peerPort?: number): void {
    const connection: ClientConnection =
      role === 'extension'
        ? { role, socket: ws, missedPongs: 0, routedTabs: new Map(), peerPort }
        : { role: 'pane', desktop: role === 'pane' ? undefined : role,
            socket: ws, missedPongs: 0, pendingIds: new Set() };
    this.connections.set(ws, connection);
    if (this.connections.size === 1) this.updateHeartbeat();

    ws.on('error', () => undefined);
    ws.on('pong', () => {
      connection.pongChannel = 'protocol';
      connection.missedPongs = 0;
    });
    ws.on('message', (data) => {
      this.handleRawMessage(connection, data);
    });
    ws.on('close', () => {
      this.handleClose(connection);
    });

    if (connection.role === 'extension') {
      this.sendJson(ws, {
        version: COMPANION_PROTOCOL_VERSION,
        type: 'request-sync',
      });
      if (peerPort !== undefined && this.boundPort !== null) {
        const hubPort = this.boundPort;
        void Promise.resolve()
          .then(() => this.resolvePeerPid(peerPort, hubPort))
          .then((pid) => {
            if (
              pid === null ||
              !Number.isSafeInteger(pid) ||
              pid <= 0 ||
              !this.connections.has(connection.socket)
            ) {
              return;
            }
            connection.browserPid = pid;
            const activeTabId = this.arbitratorState.activeTabId;
            if (
              activeTabId !== null &&
              this.tabOwners.get(activeTabId)?.extension === connection
            ) {
              this.broadcastToPanes({
                version: COMPANION_PROTOCOL_VERSION,
                type: 'overlay-control',
                browserPid: pid,
              });
            }
          })
          .catch(() => undefined);
      }
      return;
    }

    this.sendJson(ws, selectTabListMessage(this.arbitratorState));
    const activeTab = getActiveTab(this.arbitratorState);
    if (activeTab !== null) {
      this.sendActiveSnapshot(ws, activeTab);
      if (activeTab.lastTick !== undefined) {
        this.sendJson(ws, activeTab.lastTick);
      }
    }

    const overlayReplay = this.buildOverlayControlReplay();
    if (overlayReplay !== null) {
      this.sendJson(ws, overlayReplay);
    }
    if (connection.desktop === 'helper') {
      if (this.overlayConnection !== null) {
        ws.close(1008, 'helper-already-connected');
        return;
      }
      this.overlayConnection = connection;
      this.docking.capture();
    }
  }

  private handleClose(connection: ClientConnection): void {
    if (!this.connections.delete(connection.socket)) return;
    if (this.connections.size === 0) this.updateHeartbeat();
    if (connection.role === 'extension') {
      this.handleExtensionClose(connection);
    } else {
      this.selection.disconnect(connection.socket);
      for (const cmdId of connection.pendingIds) {
        const pending = this.pendingCommands.get(cmdId);
        if (pending !== undefined) this.releasePending(pending);
      }
      if (this.overlayConnection === connection) {
        this.overlayConnection = null;
        this.docking.disconnect();
      } else {
        this.docking.disconnect(connection);
      }
    }
  }

  private handleExtensionClose(extension: ExtensionConnection): void {
    if (this.pendingPipReturn && extension === this.tabOwners.get(this.pendingPipReturn.tabId)?.extension) {
      this.cancelReturn();
    }
    for (const pending of [...this.pendingCommands.values()]) {
      if (pending.extension !== extension) continue;
      this.releasePending(pending);
      this.rejectCommand(
        pending.responder,
        pending.cmdId,
        'extension-disconnected',
      );
    }

    if (extension.routedTabs.size === 0) return;
    const timer = setTimeout(() => {
      this.disconnectTimers.delete(timer);
      this.expireExtensionTabs(extension);
    }, this.extensionDisconnectGraceMs);
    this.disconnectTimers.add(timer);
    timer.unref?.();
  }

  private expireExtensionTabs(extension: ExtensionConnection): void {
    if (extension.routedTabs.size === 0) return;
    const previousActiveTabId = this.arbitratorState.activeTabId;
    for (const routedTabId of extension.routedTabs.values()) {
      if (this.pendingPipReturn?.tabId === routedTabId) {
        this.cancelReturn();
      }
      this.tabOwners.delete(routedTabId);
      const result = reduceArbitrator(this.arbitratorState, {
        type: 'tab-closed',
        tabId: routedTabId,
      });
      this.arbitratorState = result.state;
    }
    extension.routedTabs.clear();
    this.broadcastToPanes(selectTabListMessage(this.arbitratorState));
    if (previousActiveTabId !== this.arbitratorState.activeTabId) {
      this.broadcastActiveTabState();
    }
  }

  private handleRawMessage(connection: ClientConnection, data: RawData): void {
    if (!this.connections.has(connection.socket)) return;
    connection.missedPongs = 0;
    const raw = parseWireFrame(data);
    const message = parseCompanionWireMessage(raw);
    if (message === undefined) {
      if (connection.role === 'pane' && connection.desktop && connection.desktop !== 'helper') {
        this.selection.fromPane(connection.socket, connection.desktop, raw);
      }
      return;
    }

    if (message.type === 'ping') {
      this.sendJson(connection.socket, {
        version: COMPANION_PROTOCOL_VERSION,
        type: 'pong',
        sentAtEpochMs: message.sentAtEpochMs,
      });
      return;
    }
    if (message.type === 'pong') {
      connection.pongChannel = 'application';
      return;
    }

    if (connection.role === 'extension') {
      switch (message.type) {
        case 'session-snapshot':
        case 'playback-tick':
        case 'tab-closed':
          this.handleExtensionTabMessage(connection, message);
          return;
        case 'command-ack':
          this.handleExtensionCommandAck(connection, message);
          return;
      }
    } else {
      switch (message.type) {
        case 'companion-command':
          this.handlePaneCommand(connection, message);
          return;
        case 'pane-layout':
          this.handlePaneLayout(connection, message);
          return;
        case 'overlay-control':
          this.handleOverlayControl(connection, message);
          return;
      }
    }
  }

  private allocateTabId(extension: ExtensionConnection, rawTabId: number): number {
    let routedTabId = rawTabId;
    const directOwner = this.tabOwners.get(rawTabId);
    const isReclaimable = (owner: TabOwner): boolean =>
      owner.rawTabId === rawTabId &&
      !this.connections.has(owner.extension.socket) &&
      owner.extension.browserSessionId === extension.browserSessionId &&
      (extension.browserSessionId !== undefined ||
        owner.extension.routedTabs.get(rawTabId) !== this.arbitratorState.pinnedTabId);
    const previous = directOwner !== undefined && isReclaimable(directOwner)
      ? [rawTabId, directOwner] as const
      : [...this.tabOwners].find(([, owner]) => isReclaimable(owner));
    if (previous !== undefined) {
      const [reclaimedId, owner] = previous;
      owner.extension.routedTabs.delete(owner.rawTabId);
      routedTabId = reclaimedId;
    } else if (directOwner !== undefined) {
      do {
        routedTabId = this.nextRoutedTabId;
        this.nextRoutedTabId =
          routedTabId === 0 ? Number.MAX_SAFE_INTEGER : routedTabId - 1;
      } while (this.tabOwners.has(routedTabId));
    }
    extension.routedTabs.set(rawTabId, routedTabId);
    this.tabOwners.set(routedTabId, { extension, rawTabId });
    return routedTabId;
  }

  private handleExtensionTabMessage(
    extension: ExtensionConnection,
    message: SessionSnapshotMessage | PlaybackTickMessage | TabClosedMessage,
  ): void {
    if (message.type === 'session-snapshot') {
      if (extension.routedTabs.size === 0) extension.browserSessionId = message.browserSessionId;
      if (extension.browserSessionId !== message.browserSessionId) return;
    }
    const rawTabId = message.tabId;
    let routedTabId = extension.routedTabs.get(rawTabId);
    // An in-flight pre-release snapshot on an existing route is never a
    // fresh pin request. Only reconcile Chrome's intent on first ownership.
    const firstSnapshot = routedTabId === undefined;
    if (routedTabId === undefined) {
      if (message.type !== 'session-snapshot') {
        this.counters.droppedStaleMessages += 1;
        return;
      }
      routedTabId = this.allocateTabId(extension, rawTabId);
    }
    const routed = { ...message, tabId: routedTabId };
    const restorePin = firstSnapshot && message.type === 'session-snapshot' &&
      message.browserSessionId !== undefined && message.browserPinned === true &&
      this.arbitratorState.pinnedTabId === null;
    if (routed.type === 'session-snapshot') {
      // Session-scoped routing details never need to reach a pane or agent.
      delete routed.browserSessionId;
      delete routed.browserPinned;
    }
    const previousPipActive =
      routed.type === 'playback-tick' &&
      this.arbitratorState.tabs.get(routedTabId)?.lastTick?.pip?.active === true;
    const result = reduceArbitrator(
      this.arbitratorState,
      routed.type === 'session-snapshot'
        ? { type: 'snapshot', message: routed }
        : routed.type === 'playback-tick'
          ? { type: 'tick', message: routed }
          : { type: 'tab-closed', tabId: routedTabId },
    );
    if (!result.accepted) {
      this.counters.droppedStaleMessages += 1;
      return;
    }

    if (routed.type === 'tab-closed') {
      if (this.pendingPipReturn?.tabId === routedTabId) {
        this.cancelReturn();
      }
      extension.routedTabs.delete(rawTabId);
      this.tabOwners.delete(routedTabId);
    }
    this.arbitratorState = result.state;
    if (restorePin) {
      const pinned = reduceArbitrator(result.state, { type: 'pin-tab', tabId: routedTabId });
      if (pinned.accepted) this.arbitratorState = pinned.state;
      this.broadcastToPanes(selectTabListMessage(this.arbitratorState));
      this.broadcastActiveTabState();
    } else {
      this.broadcastArbitratorUpdate(result, routed);
    }

    if (
      routed.type === 'playback-tick' &&
      routed.pip?.active === true &&
      !previousPipActive
    ) {
      this.maybeLaunchOverlayApp(false);
    }

    const pending = this.pendingPipReturn;
    if (!pending) return;
    if (pending.tabId !== this.arbitratorState.activeTabId || pending.expiresAtMs <= this.now()) {
      this.cancelReturn();
    } else if (routed.type === 'playback-tick' && routed.tabId === pending.tabId) {
      if (!previousPipActive && routed.pip?.active) {
        pending.activated = true;
        this.scheduleHostReturn(pending);
      } else if (pending.activated && routed.pip?.active === false) this.cancelReturn();
    }
  }

  private cancelReturn(): void {
    this.pendingPipReturn = null;
    if (this.pipReturnTimer) clearTimeout(this.pipReturnTimer);
    this.pipReturnTimer = null;
  }

  private scheduleHostReturn(pending: PendingPipReturn): void {
    if (!pending.activated || !pending.acknowledged || this.pipReturnTimer) return;
    const { claim, tabId, marker, browserPid } = pending;
    this.pipReturnTimer = setTimeout(() => {
      if (this.pendingPipReturn !== pending) return;
      this.cancelReturn();
      const active = getActiveTab(this.arbitratorState);
      if (this.docking.current?.claim === claim && pending.expiresAtMs > this.now() &&
          active?.tabId === tabId && active.lastTick?.pip?.active &&
          this.getActiveBrowserPid() === browserPid) {
        this.sendToHelper({ kind: 'restore', claim, marker, browserPid, tabId });
      }
    }, this.pipReturnDelayMs);
    this.pipReturnTimer.unref?.();
  }

  private handlePaneCommand(
    pane: PaneConnection,
    command: CompanionCommandMessage,
  ): void {
    this.dispatchCommand({ kind: 'pane', pane }, command);
  }

  private dispatchCommand(
    responder: CommandResponder,
    command: CompanionCommandMessage,
  ): void {
    if (this.pendingCommands.has(command.cmdId)) {
      this.rejectCommand(responder, command.cmdId, 'duplicate-cmd-id');
      return;
    }

    if (command.action === 'pin-tab') {
      const result = reduceArbitrator(this.arbitratorState, {
        type: 'pin-tab',
        tabId: command.tabId,
      });
      if (!result.accepted) {
        this.rejectCommand(responder, command.cmdId, result.reason);
        return;
      }

      const previousId = this.arbitratorState.pinnedTabId;
      const before = previousId === null ? undefined : this.tabOwners.get(previousId);
      const after = command.tabId === null ? undefined : this.tabOwners.get(command.tabId);
      if (after && !this.connections.has(after.extension.socket)) {
        this.rejectCommand(responder, command.cmdId, 'extension-disconnected');
        return;
      }
      if (before?.extension.browserSessionId && before.extension !== after?.extension) {
        this.sendJson(before.extension.socket, { ...command, tabId: null });
      }
      if (after?.extension.browserSessionId) {
        this.sendJson(after.extension.socket, { ...command, tabId: after.rawTabId });
      }
      this.arbitratorState = result.state;
      this.broadcastToPanes(selectTabListMessage(this.arbitratorState));
      if (result.activeTabChanged) {
        this.broadcastActiveTabState();
      }
      this.deliverCommandAck(responder, {
        version: COMPANION_PROTOCOL_VERSION,
        type: 'command-ack',
        cmdId: command.cmdId,
        ok: true,
        handledAtEpochMs: this.now(),
      });
      return;
    }

    if (
      responder.kind === 'pane' &&
      responder.pane.pendingIds.size >= this.maxPendingCommandsPerPane
    ) {
      this.counters.rateLimitedCommands += 1;
      this.rejectCommand(responder, command.cmdId, 'too-many-pending-commands');
      return;
    }

    const targetTabId =
      command.targetTabId ??
      (command.action === 'focus-tab' ? command.tabId : undefined) ??
      this.arbitratorState.activeTabId;

    if (targetTabId === null) {
      const hasExtension = [...this.connections.values()].some(
        (connection) =>
          connection.role === 'extension' &&
          connection.socket.readyState === WebSocket.OPEN,
      );
      this.rejectCommand(
        responder,
        command.cmdId,
        hasExtension ? 'no-active-tab' : 'extension-disconnected',
      );
      return;
    }

    const owner = this.tabOwners.get(targetTabId);
    if (owner === undefined) {
      this.rejectCommand(responder, command.cmdId, 'unknown-tab');
      return;
    }
    const tab = this.arbitratorState.tabs.get(targetTabId);
    if (command.action !== 'focus-tab' &&
      (command.targetTabId !== this.arbitratorState.activeTabId ||
       !matchesPlaybackSource(command, tab))) {
      this.rejectCommand(responder, command.cmdId, tab?.selectionGuard ? 'stale-episode' : 'action-not-allowed');
      return;
    }
    const { extension, rawTabId } = owner;
    if (
      !this.connections.has(extension.socket) ||
      extension.socket.readyState !== WebSocket.OPEN
    ) {
      this.rejectCommand(responder, command.cmdId, 'extension-disconnected');
      return;
    }

    const timer = setTimeout(() => {
      const pending = this.pendingCommands.get(command.cmdId);
      if (pending === undefined) return;
      this.releasePending(pending);
      this.rejectCommand(pending.responder, pending.cmdId, 'command-timeout');
    }, this.commandTimeoutMs);
    timer.unref?.();

    if (responder.kind === 'pane') {
      responder.pane.pendingIds.add(command.cmdId);
    }
    this.pendingCommands.set(command.cmdId, {
      cmdId: command.cmdId,
      action: command.action,
      routedTabId: targetTabId,
      responder,
      extension,
      timer,
      phase: 'awaiting-ack',
    });

    if (command.action === 'focus-tab' || command.action === 'prompt-pip') this.cancelReturn();
    if (command.action === 'prompt-pip') {
      this.maybeLaunchOverlayApp(false);
      const owner = this.docking.current;
      const browserPid = extension.browserPid;
      if (owner && responder.kind === 'pane' && owner.view === responder.pane && browserPid &&
          this.arbitratorState.activeTabId === targetTabId &&
          !getActiveTab(this.arbitratorState)?.lastTick?.pip?.active) {
        const { claim, marker } = owner;
        this.pendingPipReturn = {
          cmdId: command.cmdId, claim, marker, browserPid, tabId: targetTabId,
          expiresAtMs: this.now() + PIP_RETURN_WINDOW_MS, activated: false, acknowledged: false,
        };
        this.sendToHelper({ kind: 'arm', claim, marker, browserPid, tabId: targetTabId });
      }
    }

    const forwarded: CompanionCommandMessage =
      command.action === 'focus-tab'
        ? { ...command, targetTabId: rawTabId, tabId: rawTabId }
        : { ...command, targetTabId: rawTabId };
    this.sendJson(extension.socket, forwarded);
  }

  private releasePending(pending: PendingCommand): void {
    clearTimeout(pending.timer);
    this.pendingCommands.delete(pending.cmdId);
    if (this.pendingPipReturn?.cmdId === pending.cmdId && !this.pendingPipReturn.acknowledged) {
      this.cancelReturn();
    }
    if (pending.responder.kind === 'pane') {
      pending.responder.pane.pendingIds.delete(pending.cmdId);
    }
  }

  private rejectCommand(
    responder: CommandResponder,
    cmdId: string,
    error: string,
  ): void {
    this.deliverCommandAck(responder, {
      version: COMPANION_PROTOCOL_VERSION,
      type: 'command-ack',
      cmdId,
      ok: false,
      handledAtEpochMs: this.now(),
      error,
    });
  }

  private deliverCommandAck(
    responder: CommandResponder,
    ack: CommandAckMessage,
  ): void {
    if (responder.kind === 'pane') {
      if (!ack.ok && (ack.error === 'stale-episode' || ack.error === 'command-timeout')) {
        const socket = responder.pane.socket;
        this.sendJson(socket, selectTabListMessage(this.arbitratorState));
        const active = getActiveTab(this.arbitratorState);
        if (active) {
          this.sendActiveSnapshot(socket, active);
          if (active.lastTick) this.sendJson(socket, active.lastTick);
        }
      }
      this.sendJson(responder.pane.socket, ack);
      return;
    }
    responder.resolve(ack);
  }

  private handleExtensionCommandAck(
    extension: ExtensionConnection,
    ack: CommandAckMessage,
  ): void {
    const pending = this.pendingCommands.get(ack.cmdId);
    if (
      pending === undefined ||
      pending.extension !== extension ||
      pending.phase !== 'awaiting-ack'
    ) {
      this.counters.droppedStaleMessages += 1;
      return;
    }

    if (
      (pending.action === 'focus-tab' || pending.action === 'prompt-pip') &&
      ack.ok
    ) {
      pending.phase = 'focusing';
      void Promise.resolve()
        .then(() => this.focusBrowserApp({
          browserHint: ack.browserHint,
          peerPort: pending.extension.peerPort,
          hubPort: this.boundPort ?? undefined,
        }))
        .then(() => ack, (err: unknown): CommandAckMessage => ({
          version: COMPANION_PROTOCOL_VERSION,
          type: 'command-ack',
          cmdId: ack.cmdId,
          ok: false,
          handledAtEpochMs: this.now(),
          error: 'browser-focus-failed: ' + (err instanceof Error ? err.message : String(err)),
        }))
        .then((focusAck) => {
          if (this.pendingCommands.get(ack.cmdId) !== pending) return;
          const handoff = this.pendingPipReturn;
          if (handoff?.cmdId === pending.cmdId && focusAck.ok) {
            handoff.acknowledged = true;
            this.scheduleHostReturn(handoff);
          }
          this.releasePending(pending);
          this.deliverCommandAck(pending.responder, focusAck);
        });
      return;
    }

    this.releasePending(pending);
    this.deliverCommandAck(pending.responder, ack);
  }

  private broadcastArbitratorUpdate(
    result: Extract<ArbitratorResult, { readonly accepted: true }>,
    source: SessionSnapshotMessage | PlaybackTickMessage | TabClosedMessage,
  ): void {
    if (result.tabListChanged) {
      this.broadcastToPanes(selectTabListMessage(this.arbitratorState));
    }
    if (result.activeTabChanged) {
      this.broadcastActiveTabState();
      return;
    }
    if (
      (source.type === 'session-snapshot' || source.type === 'playback-tick') &&
      source.tabId === this.arbitratorState.activeTabId
    ) {
      this.broadcastToPanes(source);
    }
  }

  private handlePaneLayout(
    sender: PaneConnection,
    message: PaneLayoutMessage,
  ): void {
    if (this.docking.current?.view !== sender) return;
    if (!message.dockEnabled || !message.dockSlotVisible || message.paneWidth < 280) {
      this.docking.release('slot');
      return;
    }
    this.lastPaneLayout = message;
    if (this.overlayConnection) this.sendJson(this.overlayConnection.socket, message);
  }

  private handleOverlayControl(
    sender: PaneConnection,
    message: OverlayControlMessage,
  ): void {
    this.applyOverlayControl(sender, message);
  }

  private applyOverlayControl(
    sender: PaneConnection | null,
    message: OverlayControlMessage,
  ): void {
    if (message.docking) {
      if (!sender) return;
      if (sender === this.overlayConnection) this.docking.fromHelper(message.docking, message.dockStatus);
      else if (sender.desktop !== 'helper') {
        if (sender.desktop && message.docking.kind === 'request') this.maybeLaunchOverlayApp(false);
        this.docking.fromView(sender, sender.desktop, message.docking);
      }
      return;
    }
    // Flat controls remain useful for captions, but may never claim or move PiP.
    if (sender !== this.overlayConnection || sender === null) {
      const { browserPid, dockStatus, redock, dockEnabled, ...captions } = message;
      message = captions;
    }
    if (
      message.overlayVisible === true ||
      message.visible === true ||
      message.toggleVisible === true
    ) {
      this.maybeLaunchOverlayApp(true);
    }
    if (
      message.dockStatus !== undefined ||
      message.overlayVisible !== undefined ||
      message.dockEnabled !== undefined ||
      message.displayMode !== undefined ||
      message.locked !== undefined
    ) {
      this.lastOverlayControl = {
        version: COMPANION_PROTOCOL_VERSION,
        type: 'overlay-control',
        ...(this.lastOverlayControl?.dockStatus === undefined
          ? {}
          : { dockStatus: this.lastOverlayControl.dockStatus }),
        ...(this.lastOverlayControl?.overlayVisible === undefined
          ? {}
          : { overlayVisible: this.lastOverlayControl.overlayVisible }),
        ...(this.lastOverlayControl?.dockEnabled === undefined
          ? {}
          : { dockEnabled: this.lastOverlayControl.dockEnabled }),
        ...(this.lastOverlayControl?.displayMode === undefined
          ? {}
          : { displayMode: this.lastOverlayControl.displayMode }),
        ...(this.lastOverlayControl?.locked === undefined
          ? {}
          : { locked: this.lastOverlayControl.locked }),
        ...(message.dockStatus === undefined
          ? {}
          : { dockStatus: message.dockStatus }),
        ...(message.overlayVisible === undefined
          ? {}
          : { overlayVisible: message.overlayVisible }),
        ...(message.dockEnabled === undefined
          ? {}
          : { dockEnabled: message.dockEnabled }),
        ...(message.displayMode === undefined
          ? {}
          : { displayMode: message.displayMode }),
        ...(message.locked === undefined ? {} : { locked: message.locked }),
      };
    }
    this.broadcastToPanes(message, sender?.socket);
  }

  private maybeLaunchOverlayApp(showPanel: boolean): void {
    if (this.ensureOverlayApp === undefined || this.overlayConnection !== null) {
      return;
    }
    const nowMs = this.now();
    if (nowMs - this.lastOverlayLaunchMs < this.overlayLaunchCooldownMs) {
      return;
    }
    this.lastOverlayLaunchMs = nowMs;
    this.ensureOverlayApp({ showPanel });
  }

  private getActiveBrowserPid(): number | undefined {
    const activeTabId = this.arbitratorState.activeTabId;
    if (activeTabId === null) return undefined;
    return this.tabOwners.get(activeTabId)?.extension.browserPid;
  }

  private buildOverlayControlReplay(): OverlayControlMessage | null {
    const activeBrowserPid = this.getActiveBrowserPid();
    if (this.lastOverlayControl === null && activeBrowserPid === undefined) {
      return null;
    }
    return {
      version: COMPANION_PROTOCOL_VERSION,
      type: 'overlay-control',
      ...(this.lastOverlayControl?.dockStatus === undefined
        ? {}
        : { dockStatus: this.lastOverlayControl.dockStatus }),
      ...(this.lastOverlayControl?.overlayVisible === undefined
        ? {}
        : { overlayVisible: this.lastOverlayControl.overlayVisible }),
      ...(this.lastOverlayControl?.dockEnabled === undefined
        ? {}
        : { dockEnabled: this.lastOverlayControl.dockEnabled }),
      ...(this.lastOverlayControl?.displayMode === undefined
        ? {}
        : { displayMode: this.lastOverlayControl.displayMode }),
      ...(this.lastOverlayControl?.locked === undefined
        ? {}
        : { locked: this.lastOverlayControl.locked }),
      ...(activeBrowserPid === undefined ? {} : { browserPid: activeBrowserPid }),
    };
  }

  private sendActiveSnapshot(ws: WebSocket, activeTab: ArbitratedTab): void {
    const message = toSessionSnapshotMessage(activeTab);
    if (this.cachedSnapshotTab !== activeTab || this.cachedSnapshotJson === null) {
      this.cachedSnapshotTab = activeTab;
      this.cachedSnapshotJson = JSON.stringify(message);
    }
    this.sendJson(ws, message, this.cachedSnapshotJson);
  }

  private broadcastActiveTabState(): void {
    if (this.pendingPipReturn && this.pendingPipReturn.tabId !== this.arbitratorState.activeTabId) {
      this.cancelReturn();
    }
    const activeTab = getActiveTab(this.arbitratorState);
    if (activeTab === null) return;
    this.broadcastToPanes(toSessionSnapshotMessage(activeTab));
    if (activeTab.lastTick !== undefined) {
      this.broadcastToPanes(activeTab.lastTick);
    }
    const browserPid = this.getActiveBrowserPid();
    if (browserPid !== undefined) {
      this.broadcastToPanes({
        version: COMPANION_PROTOCOL_VERSION,
        type: 'overlay-control',
        browserPid,
      });
    }
  }

  private broadcastToPanes(
    message: CompanionWireMessage,
    excludeSocket?: WebSocket,
  ): void {
    let serialized: string | undefined;
    for (const connection of this.connections.values()) {
      if (connection.role === 'pane' && connection.socket !== excludeSocket) {
        serialized ??= JSON.stringify(message);
        this.sendJson(connection.socket, message, serialized);
      }
    }
  }

  private sendJson(
    ws: WebSocket,
    message: CompanionWireMessage,
    serialized?: string,
  ): void {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (
      message.type === 'playback-tick' &&
      this.connections.get(ws)?.role === 'pane' &&
      ws.bufferedAmount > this.maxPaneBufferedBytes
    ) {
      this.counters.backpressureDroppedTicks += 1;
      return;
    }
    ws.send(serialized ?? JSON.stringify(message), () => undefined);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }

  private updateHeartbeat(): void {
    if (this.connections.size === 0 && process.env.DUETSUB_NO_LAZY_HEARTBEAT !== '1') {
      return this.stopHeartbeat();
    }
    if (this.heartbeatIntervalMs <= 0 || this.heartbeatTimer !== null) return;
    this.heartbeatTimer = setInterval(() => {
      const rollback = process.env.DUETSUB_NO_LAZY_HEARTBEAT === '1';
      if (!rollback && this.connections.size === 0) return this.stopHeartbeat();
      const probeBoth = rollback || this.maxMissedPongs === 1;
      for (const connection of this.connections.values()) {
        const ws = connection.socket;
        if (ws.readyState !== WebSocket.OPEN) continue;
        if (connection.missedPongs >= this.maxMissedPongs) {
          this.counters.reapedZombieSockets += 1;
          this.handleClose(connection);
          ws.terminate();
          continue;
        }
        // Probe both channels until a pong identifies one, and again on a miss.
        const channel = probeBoth || connection.missedPongs > 0 ? undefined : connection.pongChannel;
        connection.missedPongs += 1;
        if (channel !== 'application') ws.ping(undefined, undefined, () => undefined);
        if (channel !== 'protocol') {
          this.sendJson(ws, { version: COMPANION_PROTOCOL_VERSION, type: 'ping', sentAtEpochMs: this.now() });
        }
      }
    }, this.heartbeatIntervalMs);
    this.heartbeatTimer.unref?.();
  }
}

function getActiveTab(state: ArbitratorState): ArbitratedTab | null {
  if (state.activeTabId === null) return null;
  return state.tabs.get(state.activeTabId) ?? null;
}

function toSessionSnapshotMessage(tab: ArbitratedTab): SessionSnapshotMessage {
  return {
    version: COMPANION_PROTOCOL_VERSION,
    type: 'session-snapshot',
    tabId: tab.tabId,
    siteId: tab.siteId,
    title: tab.title,
    episodeKey: tab.episodeKey,
    episodeVerified: tab.episodeVerified,
    selectionGuard: tab.selectionGuard,
    generation: tab.generation,
    topLang: tab.topLang,
    bottomLang: tab.bottomLang,
    lines: tab.lines,
  };
}

function parsePortEnv(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return undefined;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > 65_535) {
    return undefined;
  }
  return parsed;
}

function resolveAllowedExtensionOrigins(
  options: CompanionHubOptions,
  env: NodeJS.ProcessEnv,
): ReadonlySet<string> {
  const origins = new Set<string>([
    `chrome-extension://${COMPANION_STABLE_EXTENSION_ID}`,
    `chrome-extension://${COMPANION_STORE_EXTENSION_ID}`,
  ]);

  const envIds = env.DUETSUB_ALLOWED_EXTENSION_IDS ?? '';
  for (const rawId of envIds.split(',')) {
    const id = rawId.trim();
    if (id.length > 0) {
      origins.add(`chrome-extension://${id}`);
    }
  }

  const envOrigins = env.DUETSUB_ALLOWED_ORIGINS ?? '';
  for (const rawOrigin of envOrigins.split(',')) {
    const origin = rawOrigin.trim();
    if (origin.length > 0) {
      origins.add(origin);
    }
  }

  if (options.allowedExtensionOrigins !== undefined) {
    for (const rawOrigin of options.allowedExtensionOrigins) {
      const origin = rawOrigin.trim();
      if (origin.length > 0) {
        origins.add(origin);
      }
    }
  }

  return origins;
}

function isLoopbackAddress(address: string | undefined): boolean {
  return (
    address === '127.0.0.1' ||
    address === '::1' ||
    address === '::ffff:127.0.0.1'
  );
}

function safeTokenEquals(candidate: string, expected: string): boolean {
  const left = Buffer.from(candidate, 'utf8');
  const right = Buffer.from(expected, 'utf8');
  if (left.length !== right.length) {
    return false;
  }
  return timingSafeEqual(left, right);
}

function rejectUpgrade(socket: Duplex): void {
  socket.write(FORBIDDEN_RESPONSE);
  socket.destroy();
}

function parseWireFrame(data: RawData): unknown {
  try {
    return JSON.parse(rawDataToString(data));
  } catch {
    return undefined;
  }
}

function rawDataToString(data: RawData): string {
  if (typeof data === 'string') return data;
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.from(data).toString('utf8');
}

function listenOnce(
  server: HttpServer,
  port: number,
  host: string,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const onError = (err: Error): void => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = (): void => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

export function isAddrInUseError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    err.code === 'EADDRINUSE'
  );
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
