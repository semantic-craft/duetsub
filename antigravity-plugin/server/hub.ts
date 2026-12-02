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
  parseCompanionWireMessage,
  type CommandAckMessage,
  type CompanionCommandMessage,
  type CompanionWireMessage,
  type PlaybackTickMessage,
  type SessionSnapshotMessage,
  type TabClosedMessage,
  type TabListMessage,
} from '../../src/companion/protocol';
import { createMacBrowserFocuser, type BrowserFocuser } from './browser-focus';

const DEFAULT_BIND_RETRY_DELAY_MS = 150;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 15_000;
const DEFAULT_COMMAND_TIMEOUT_MS = 5_000;
const FORBIDDEN_RESPONSE =
  'HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n';

type ClientRole = 'extension' | 'pane';

export interface PaneBootstrapPayload {
  readonly wsUrl: string;
  readonly sessionToken: string;
  readonly port: number;
  readonly tabList: TabListMessage;
  readonly activeSnapshot: SessionSnapshotMessage | null;
  readonly activeTick: PlaybackTickMessage | null;
}

export interface CompanionHubAddress {
  readonly host: '127.0.0.1';
  readonly port: number;
  readonly wsBaseUrl: string;
}

export interface CompanionHubOptions {
  readonly port?: number;
  readonly sessionToken?: string;
  readonly allowedExtensionOrigins?: readonly string[];
  readonly env?: NodeJS.ProcessEnv;
  readonly bindRetries?: number;
  readonly bindRetryDelayMs?: number;
  readonly heartbeatIntervalMs?: number;
  readonly commandTimeoutMs?: number;
  readonly focusBrowserApp?: BrowserFocuser;
  readonly now?: () => number;
}

interface PendingCommand {
  readonly cmdId: string;
  readonly action: CompanionCommandMessage['action'];
  readonly paneSocket: WebSocket;
  readonly extensionSocket: WebSocket;
  readonly timer: ReturnType<typeof setTimeout>;
}

export class CompanionHub {
  private readonly configuredPort: number;
  private readonly sessionToken: string;
  private readonly allowedExtensionOrigins: ReadonlySet<string>;
  private readonly bindRetries: number;
  private readonly bindRetryDelayMs: number;
  private readonly heartbeatIntervalMs: number;
  private readonly commandTimeoutMs: number;
  private readonly focusBrowserApp: BrowserFocuser;
  private readonly now: () => number;

  private readonly httpServer: HttpServer;
  private readonly wss: WebSocketServer;
  private readonly extensionSockets = new Set<WebSocket>();
  private readonly paneSockets = new Set<WebSocket>();
  private readonly pendingCommands = new Map<string, PendingCommand>();

  private activeExtensionSocket: WebSocket | null = null;
  private arbitratorState: ArbitratorState = INITIAL_ARBITRATOR_STATE;
  private boundPort: number | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private started = false;

  constructor(options: CompanionHubOptions = {}) {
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
    this.focusBrowserApp =
      options.focusBrowserApp ?? createMacBrowserFocuser({ env });
    this.now = options.now ?? (() => Date.now());

    this.httpServer = createServer((_req, res) => {
      res.writeHead(404, { Connection: 'close' });
      res.end();
    });
    this.wss = new WebSocketServer({ noServer: true });

    this.httpServer.on('upgrade', (req, socket, head) => {
      this.handleUpgrade(req, socket, head);
    });
    this.wss.on('error', () => undefined);
  }

  async start(): Promise<CompanionHubAddress> {
    if (this.started && this.boundPort !== null) {
      return this.buildAddress(this.boundPort);
    }

    for (let attempt = 0; attempt <= this.bindRetries; attempt += 1) {
      try {
        await listenOnce(this.httpServer, this.configuredPort, '127.0.0.1');
        break;
      } catch (err) {
        if (isAddrInUseError(err) && attempt < this.bindRetries) {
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
    this.startHeartbeat();
    return this.buildAddress(this.boundPort);
  }

  async stop(): Promise<void> {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }

    for (const pending of this.pendingCommands.values()) {
      clearTimeout(pending.timer);
    }
    this.pendingCommands.clear();

    for (const ws of this.extensionSockets) {
      ws.terminate();
    }
    this.extensionSockets.clear();
    this.activeExtensionSocket = null;

    for (const ws of this.paneSockets) {
      ws.terminate();
    }
    this.paneSockets.clear();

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
  }

  getAddress(): CompanionHubAddress | null {
    if (this.boundPort === null) return null;
    return this.buildAddress(this.boundPort);
  }

  getBootstrapPayload(): PaneBootstrapPayload {
    const port = this.boundPort ?? this.configuredPort;
    const activeTab = getActiveTab(this.arbitratorState);
    return {
      wsUrl: `ws://127.0.0.1:${port}/ws?role=pane`,
      sessionToken: this.sessionToken,
      port,
      tabList: selectTabListMessage(this.arbitratorState),
      activeSnapshot:
        activeTab === null ? null : toSessionSnapshotMessage(activeTab),
      activeTick: activeTab?.lastTick ?? null,
    };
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
      rejectUpgrade(socket);
      return;
    }

    this.wss.handleUpgrade(req, socket, head, (ws) => {
      this.handleConnection(ws, role);
    });
  }

  private authorizeUpgrade(req: IncomingMessage): ClientRole | null {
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

    if (role === 'pane') {
      const token = url.searchParams.get('token');
      if (token === null || !safeTokenEquals(token, this.sessionToken)) {
        return null;
      }
      return 'pane';
    }

    return null;
  }

  private handleConnection(ws: WebSocket, role: ClientRole): void {
    ws.on('error', () => undefined);

    if (role === 'extension') {
      this.extensionSockets.add(ws);
      this.activeExtensionSocket = ws;

      ws.on('message', (data) => {
        this.handleExtensionRawMessage(ws, data);
      });
      ws.on('close', () => {
        this.handleExtensionClose(ws);
      });

      this.sendJson(ws, {
        version: COMPANION_PROTOCOL_VERSION,
        type: 'request-sync',
      });
      return;
    }

    this.paneSockets.add(ws);
    ws.on('message', (data) => {
      this.handlePaneRawMessage(ws, data);
    });
    ws.on('close', () => {
      this.handlePaneClose(ws);
    });

    this.sendJson(ws, selectTabListMessage(this.arbitratorState));
    const activeTab = getActiveTab(this.arbitratorState);
    if (activeTab !== null) {
      this.sendJson(ws, toSessionSnapshotMessage(activeTab));
      if (activeTab.lastTick !== undefined) {
        this.sendJson(ws, activeTab.lastTick);
      }
    }
  }

  private handleExtensionClose(ws: WebSocket): void {
    this.extensionSockets.delete(ws);
    if (this.activeExtensionSocket === ws) {
      this.activeExtensionSocket = this.findFallbackExtensionSocket();
    }

    for (const [cmdId, pending] of this.pendingCommands.entries()) {
      if (pending.extensionSocket !== ws) continue;
      clearTimeout(pending.timer);
      this.pendingCommands.delete(cmdId);
      this.sendJson(pending.paneSocket, {
        version: COMPANION_PROTOCOL_VERSION,
        type: 'command-ack',
        cmdId,
        ok: false,
        handledAtEpochMs: this.now(),
        error: 'extension-disconnected',
      });
    }
  }

  private handlePaneClose(ws: WebSocket): void {
    this.paneSockets.delete(ws);
    for (const [cmdId, pending] of this.pendingCommands.entries()) {
      if (pending.paneSocket !== ws) continue;
      clearTimeout(pending.timer);
      this.pendingCommands.delete(cmdId);
    }
  }

  private handleExtensionRawMessage(ws: WebSocket, data: RawData): void {
    const message = parseWireFrame(data);
    if (message === undefined) return;

    switch (message.type) {
      case 'ping':
        this.sendJson(ws, {
          version: COMPANION_PROTOCOL_VERSION,
          type: 'pong',
          sentAtEpochMs: message.sentAtEpochMs,
        });
        return;
      case 'pong':
        return;
      case 'session-snapshot': {
        const result = reduceArbitrator(this.arbitratorState, {
          type: 'snapshot',
          message,
        });
        if (!result.accepted) return;
        this.arbitratorState = result.state;
        this.broadcastArbitratorUpdate(result, message);
        return;
      }
      case 'playback-tick': {
        const result = reduceArbitrator(this.arbitratorState, {
          type: 'tick',
          message,
        });
        if (!result.accepted) return;
        this.arbitratorState = result.state;
        this.broadcastArbitratorUpdate(result, message);
        return;
      }
      case 'tab-closed': {
        const result = reduceArbitrator(this.arbitratorState, {
          type: 'tab-closed',
          tabId: message.tabId,
        });
        if (!result.accepted) return;
        this.arbitratorState = result.state;
        this.broadcastArbitratorUpdate(result, message);
        return;
      }
      case 'command-ack':
        this.handleExtensionCommandAck(message);
        return;
      default:
        return;
    }
  }

  private handlePaneRawMessage(ws: WebSocket, data: RawData): void {
    const message = parseWireFrame(data);
    if (message === undefined) return;

    switch (message.type) {
      case 'ping':
        this.sendJson(ws, {
          version: COMPANION_PROTOCOL_VERSION,
          type: 'pong',
          sentAtEpochMs: message.sentAtEpochMs,
        });
        return;
      case 'pong':
        return;
      case 'companion-command':
        this.handlePaneCommand(ws, message);
        return;
      default:
        return;
    }
  }

  private handlePaneCommand(
    paneSocket: WebSocket,
    command: CompanionCommandMessage,
  ): void {
    if (command.action === 'pin-tab') {
      const result = reduceArbitrator(this.arbitratorState, {
        type: 'pin-tab',
        tabId: command.tabId,
      });
      if (!result.accepted) {
        this.sendJson(paneSocket, {
          version: COMPANION_PROTOCOL_VERSION,
          type: 'command-ack',
          cmdId: command.cmdId,
          ok: false,
          handledAtEpochMs: this.now(),
          error: result.reason,
        });
        return;
      }

      this.arbitratorState = result.state;
      this.broadcastToPanes(selectTabListMessage(this.arbitratorState));
      if (result.activeTabChanged) {
        this.broadcastActiveTabState();
      }
      this.sendJson(paneSocket, {
        version: COMPANION_PROTOCOL_VERSION,
        type: 'command-ack',
        cmdId: command.cmdId,
        ok: true,
        handledAtEpochMs: this.now(),
      });
      return;
    }

    const targetTabId =
      command.targetTabId ??
      (command.action === 'focus-tab' ? command.tabId : undefined) ??
      this.arbitratorState.activeTabId;

    const extensionSocket = this.getOpenExtensionSocket();
    if (extensionSocket === null) {
      this.sendJson(paneSocket, {
        version: COMPANION_PROTOCOL_VERSION,
        type: 'command-ack',
        cmdId: command.cmdId,
        ok: false,
        handledAtEpochMs: this.now(),
        error: 'extension-disconnected',
      });
      return;
    }

    if (targetTabId === null) {
      this.sendJson(paneSocket, {
        version: COMPANION_PROTOCOL_VERSION,
        type: 'command-ack',
        cmdId: command.cmdId,
        ok: false,
        handledAtEpochMs: this.now(),
        error: 'no-active-tab',
      });
      return;
    }

    if (this.pendingCommands.has(command.cmdId)) {
      this.sendJson(paneSocket, {
        version: COMPANION_PROTOCOL_VERSION,
        type: 'command-ack',
        cmdId: command.cmdId,
        ok: false,
        handledAtEpochMs: this.now(),
        error: 'duplicate-cmd-id',
      });
      return;
    }

    const timer = setTimeout(() => {
      const pending = this.pendingCommands.get(command.cmdId);
      if (pending === undefined) return;
      this.pendingCommands.delete(command.cmdId);
      this.sendJson(pending.paneSocket, {
        version: COMPANION_PROTOCOL_VERSION,
        type: 'command-ack',
        cmdId: command.cmdId,
        ok: false,
        handledAtEpochMs: this.now(),
        error: 'command-timeout',
      });
    }, this.commandTimeoutMs);
    timer.unref?.();

    this.pendingCommands.set(command.cmdId, {
      cmdId: command.cmdId,
      action: command.action,
      paneSocket,
      extensionSocket,
      timer,
    });

    const forwarded: CompanionCommandMessage = {
      ...command,
      targetTabId,
    };
    this.sendJson(extensionSocket, forwarded);
  }

  private handleExtensionCommandAck(ack: CommandAckMessage): void {
    const pending = this.pendingCommands.get(ack.cmdId);
    if (pending === undefined) return;
    clearTimeout(pending.timer);
    this.pendingCommands.delete(ack.cmdId);

    if (pending.action === 'focus-tab' && ack.ok) {
      void Promise.resolve()
        .then(() => this.focusBrowserApp(ack.browserHint))
        .catch(() => undefined)
        .finally(() => {
          this.sendJson(pending.paneSocket, ack);
        });
      return;
    }

    this.sendJson(pending.paneSocket, ack);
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

  private broadcastActiveTabState(): void {
    const activeTab = getActiveTab(this.arbitratorState);
    if (activeTab === null) return;
    this.broadcastToPanes(toSessionSnapshotMessage(activeTab));
    if (activeTab.lastTick !== undefined) {
      this.broadcastToPanes(activeTab.lastTick);
    }
  }

  private broadcastToPanes(message: CompanionWireMessage): void {
    if (this.paneSockets.size === 0) return;
    const serialized = JSON.stringify(message);
    for (const ws of this.paneSockets) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(serialized, () => undefined);
      }
    }
  }

  private sendJson(ws: WebSocket, message: CompanionWireMessage): void {
    if (ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify(message), () => undefined);
  }

  private getOpenExtensionSocket(): WebSocket | null {
    if (
      this.activeExtensionSocket !== null &&
      this.activeExtensionSocket.readyState === WebSocket.OPEN
    ) {
      return this.activeExtensionSocket;
    }
    const fallback = this.findFallbackExtensionSocket();
    this.activeExtensionSocket = fallback;
    return fallback;
  }

  private findFallbackExtensionSocket(): WebSocket | null {
    for (const ws of this.extensionSockets) {
      if (ws.readyState === WebSocket.OPEN) {
        return ws;
      }
    }
    return null;
  }

  private startHeartbeat(): void {
    if (this.heartbeatIntervalMs <= 0) return;
    this.heartbeatTimer = setInterval(() => {
      const ping: CompanionWireMessage = {
        version: COMPANION_PROTOCOL_VERSION,
        type: 'ping',
        sentAtEpochMs: this.now(),
      };
      const serialized = JSON.stringify(ping);
      for (const ws of this.extensionSockets) {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(serialized, () => undefined);
        }
      }
      for (const ws of this.paneSockets) {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(serialized, () => undefined);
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

function parseWireFrame(data: RawData): CompanionWireMessage | undefined {
  try {
    const parsed: unknown = JSON.parse(rawDataToString(data));
    return parseCompanionWireMessage(parsed);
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

function isAddrInUseError(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    err.code === 'EADDRINUSE'
  );
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}
