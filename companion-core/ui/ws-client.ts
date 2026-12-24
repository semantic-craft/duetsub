import type { SelectionPaneMessage, SelectionReply } from '../selection-protocol';
import {
  COMPANION_PROTOCOL_VERSION,
  parseCompanionWireMessage,
  type CommandAckMessage,
  type CommandEpisodeExpectation,
  type CompanionCommandAction,
  type CompanionCommandMessage,
  type OverlayControlMessage,
  type PaneLayoutMessage,
  type PlaybackTickMessage,
  type PongMessage,
  type SessionSnapshotMessage,
  type TabClosedMessage,
  type TabListMessage,
} from '../../src/companion/protocol';
import { buildPaneWsUrl, type PaneBootstrapPayload } from './state';

export type PaneConnectionStatus =
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'disconnected';

export const WS_READY_STATE_CONNECTING = 0;
export const WS_READY_STATE_OPEN = 1;
export const WS_READY_STATE_CLOSING = 2;
export const WS_READY_STATE_CLOSED = 3;

export const PANE_RECONNECT_DELAYS_MS: readonly number[] = [
  200,
  400,
  800,
  1_500,
];

export const PANE_COMMAND_TIMEOUT_MS = 5_000;

export interface WebSocketMessageEventLike {
  readonly data: unknown;
}

export interface WebSocketCloseEventLike {
  readonly code?: number;
  readonly reason?: string;
}

export interface WebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: 'open', listener: () => void): void;
  addEventListener(
    type: 'message',
    listener: (event: WebSocketMessageEventLike) => void,
  ): void;
  addEventListener(type: 'error', listener: () => void): void;
  addEventListener(
    type: 'close',
    listener: (event: WebSocketCloseEventLike) => void,
  ): void;
}

export interface CommandAckResult {
  readonly ack: CommandAckMessage;
  readonly rttMs: number;
}

export interface CompanionPaneWsClientOptions {
  readonly createWebSocket?: (url: string) => WebSocketLike;
  readonly fetchBootstrap?: () => Promise<PaneBootstrapPayload | undefined>;
  readonly nowMs?: () => number;
  readonly commandTimeoutMs?: number;
  readonly reconnectDelaysMs?: readonly number[];
  readonly onStatusChange?: (status: PaneConnectionStatus) => void;
  readonly onSelection?: (message: SelectionPaneMessage) => void;
  readonly onTabList?: (message: TabListMessage) => void;
  readonly onSnapshot?: (message: SessionSnapshotMessage) => void;
  readonly onTick?: (message: PlaybackTickMessage) => void;
  readonly onTabClosed?: (message: TabClosedMessage) => void;
  readonly onCommandAck?: (message: CommandAckMessage) => void;
  readonly onPaneLayout?: (message: PaneLayoutMessage) => void;
  readonly onOverlayControl?: (message: OverlayControlMessage) => void;
}

interface PendingCommand {
  readonly sentAtMs: number;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly resolve: (result: CommandAckResult) => void;
  readonly reject: (error: Error) => void;
}

export class CompanionPaneWsClient {
  private readonly createWebSocket: (url: string) => WebSocketLike;
  private readonly fetchBootstrap?: () => Promise<
    PaneBootstrapPayload | undefined
  >;
  private readonly nowMs: () => number;
  private readonly commandTimeoutMs: number;
  private readonly reconnectDelaysMs: readonly number[];
  private readonly onStatusChange?: (status: PaneConnectionStatus) => void;
  private readonly onTabList?: (message: TabListMessage) => void;
  private readonly onSnapshot?: (message: SessionSnapshotMessage) => void;
  private readonly onTick?: (message: PlaybackTickMessage) => void;
  private readonly onTabClosed?: (message: TabClosedMessage) => void;
  private readonly onCommandAck?: (message: CommandAckMessage) => void;
  private readonly onPaneLayout?: (message: PaneLayoutMessage) => void;
  private readonly onOverlayControl?: (message: OverlayControlMessage) => void;

  private wsUrl: string | null = null;
  private sessionToken: string | null = null;
  private socket: WebSocketLike | null = null;
  private status: PaneConnectionStatus = 'disconnected';
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private connectionEpoch = 0;
  private disposed = false;
  private commandSeq = 0;
  private readonly pendingCommands = new Map<string, PendingCommand>();

  private readonly onSelection?: CompanionPaneWsClientOptions['onSelection'];

  sendSelection(message:
    | { type: 'selection-suspend' }
    | { type: 'selection-ready'; proof?: string }
    | { type: 'selection-confirm' | 'selection-cancel'; challenge: string }
    | { type: 'selection-result'; requestId: string; result: SelectionReply }
  ) {
    if (this.socket?.readyState !== WS_READY_STATE_OPEN) return;
    this.socket.send(JSON.stringify(message));
  }

  constructor(options: CompanionPaneWsClientOptions = {}) {
    this.onSelection = options.onSelection;
    this.createWebSocket =
      options.createWebSocket ?? ((url: string): WebSocketLike => new WebSocket(url));
    this.fetchBootstrap = options.fetchBootstrap;
    this.nowMs = options.nowMs ?? defaultNowMs;
    this.commandTimeoutMs =
      options.commandTimeoutMs ?? PANE_COMMAND_TIMEOUT_MS;
    this.reconnectDelaysMs =
      options.reconnectDelaysMs !== undefined &&
      options.reconnectDelaysMs.length > 0
        ? options.reconnectDelaysMs
        : PANE_RECONNECT_DELAYS_MS;
    this.onStatusChange = options.onStatusChange;
    this.onTabList = options.onTabList;
    this.onSnapshot = options.onSnapshot;
    this.onTick = options.onTick;
    this.onTabClosed = options.onTabClosed;
    this.onCommandAck = options.onCommandAck;
    this.onPaneLayout = options.onPaneLayout;
    this.onOverlayControl = options.onOverlayControl;
  }

  getStatus(): PaneConnectionStatus {
    return this.status;
  }

  updateBootstrap(payload: PaneBootstrapPayload): void {
    if (this.disposed) return;

    const prevUrl =
      this.wsUrl !== null && this.sessionToken !== null
        ? buildPaneWsUrl(this.wsUrl, this.sessionToken)
        : null;
    const nextUrl = buildPaneWsUrl(payload.wsUrl, payload.sessionToken);
    const targetChanged = prevUrl !== nextUrl;

    this.wsUrl = payload.wsUrl;
    this.sessionToken = payload.sessionToken;

    if (!targetChanged && this.socket !== null) {
      return;
    }

    this.connectionEpoch += 1;
    this.clearReconnectTimer();
    this.reconnectAttempt = 0;
    this.detachAndCloseSocket();
    this.openSocket(false);
  }

  sendCommand(
    action: CompanionCommandAction,
    targetTabId?: number,
    expectation: CommandEpisodeExpectation = {},
  ): Promise<CommandAckResult> {
    if (this.disposed) {
      return Promise.reject(new Error('Companion WebSocket client is disposed'));
    }
    if (
      this.socket === null ||
      this.socket.readyState !== WS_READY_STATE_OPEN
    ) {
      return Promise.reject(
        new Error('Companion WebSocket is not connected'),
      );
    }

    const cmdId = `pane-${++this.commandSeq}-${Math.floor(this.nowMs())}`;
    const message: CompanionCommandMessage = {
      version: COMPANION_PROTOCOL_VERSION,
      type: 'companion-command',
      cmdId,
      ...(targetTabId === undefined ? {} : { targetTabId }),
      ...(expectation.expectedEpisodeKey === undefined
        ? {}
        : { expectedEpisodeKey: expectation.expectedEpisodeKey }),
      ...(expectation.expectedContentGeneration === undefined
        ? {}
        : { expectedContentGeneration: expectation.expectedContentGeneration }),
      ...(expectation.expectedSelectionGeneration === undefined ? {} : { expectedSelectionGeneration: expectation.expectedSelectionGeneration }),
      ...action,
    };

    return new Promise<CommandAckResult>((resolve, reject) => {
      const sentAtMs = this.nowMs();
      const timer = setTimeout(() => {
        this.pendingCommands.delete(cmdId);
        reject(
          new Error(
            `Command ${action.action} (${cmdId}) timed out after ${this.commandTimeoutMs}ms`,
          ),
        );
      }, this.commandTimeoutMs);

      this.pendingCommands.set(cmdId, {
        sentAtMs,
        timer,
        resolve,
        reject,
      });

      try {
        this.socket?.send(JSON.stringify(message));
      } catch (error) {
        clearTimeout(timer);
        this.pendingCommands.delete(cmdId);
        reject(
          error instanceof Error
            ? error
            : new Error('Failed to send companion command'),
        );
      }
    });
  }

  sendPaneLayout(
    layout: Omit<PaneLayoutMessage, 'version' | 'type'>,
  ): boolean {
    if (
      this.disposed ||
      this.socket === null ||
      this.socket.readyState !== WS_READY_STATE_OPEN
    ) {
      return false;
    }
    const message: PaneLayoutMessage = {
      version: COMPANION_PROTOCOL_VERSION,
      type: 'pane-layout',
      dockSlotVisible: layout.dockSlotVisible,
      dockEnabled: layout.dockEnabled,
      paneWidth: layout.paneWidth,
      slotTopOffset: layout.slotTopOffset,
      slotInsetX: layout.slotInsetX,
    };
    try {
      this.socket.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }

  sendOverlayControl(
    control: Omit<OverlayControlMessage, 'version' | 'type'>,
  ): boolean {
    if (
      this.disposed ||
      this.socket === null ||
      this.socket.readyState !== WS_READY_STATE_OPEN
    ) {
      return false;
    }
    const message: OverlayControlMessage = {
      version: COMPANION_PROTOCOL_VERSION,
      type: 'overlay-control',
      ...(control.docking === undefined ? {} : { docking: control.docking }),
      ...(control.visible === undefined ? {} : { visible: control.visible }),
      ...(control.toggleVisible === undefined
        ? {}
        : { toggleVisible: control.toggleVisible }),
      ...(control.dockEnabled === undefined
        ? {}
        : { dockEnabled: control.dockEnabled }),
      ...(control.redock === undefined ? {} : { redock: control.redock }),
      ...(control.browserPid === undefined
        ? {}
        : { browserPid: control.browserPid }),
      ...(control.dockStatus === undefined
        ? {}
        : { dockStatus: control.dockStatus }),
      ...(control.overlayVisible === undefined
        ? {}
        : { overlayVisible: control.overlayVisible }),
    };
    try {
      this.socket.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.connectionEpoch += 1;
    this.clearReconnectTimer();
    this.rejectPendingCommands(
      new Error('Companion WebSocket client disposed'),
    );
    this.detachAndCloseSocket();
    this.setStatus('disconnected');
  }

  private openSocket(isReconnect: boolean): void {
    if (
      this.disposed ||
      this.wsUrl === null ||
      this.sessionToken === null
    ) {
      return;
    }

    this.clearReconnectTimer();
    this.detachAndCloseSocket();
    this.setStatus(isReconnect ? 'reconnecting' : 'connecting');

    let fullUrl: string;
    try {
      fullUrl = buildPaneWsUrl(this.wsUrl, this.sessionToken);
    } catch {
      this.scheduleReconnect();
      return;
    }

    let sock: WebSocketLike;
    try {
      sock = this.createWebSocket(fullUrl);
    } catch {
      this.scheduleReconnect();
      return;
    }

    this.socket = sock;

    sock.addEventListener('open', () => {
      if (this.disposed || this.socket !== sock) return;
      this.reconnectAttempt = 0;
      this.setStatus('connected');
    });

    sock.addEventListener('message', (event) => {
      if (this.disposed || this.socket !== sock) return;
      this.handleMessage(event, sock);
    });

    sock.addEventListener('error', () => {
      if (this.disposed || this.socket !== sock) return;
      this.handleDisconnect(sock);
    });

    sock.addEventListener('close', () => {
      if (this.disposed || this.socket !== sock) return;
      this.handleDisconnect(sock);
    });
  }

  private handleMessage(
    event: WebSocketMessageEventLike,
    sock: WebSocketLike,
  ): void {
    if (typeof event.data !== 'string') return;
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(event.data);
    } catch {
      return;
    }

    if (parsedJson && typeof parsedJson === 'object' && 'type' in parsedJson &&
        (parsedJson.type === 'selection-prompt' || parsedJson.type === 'selection-command')) {
      this.onSelection?.(parsedJson as SelectionPaneMessage);
      return;
    }
    const message = parseCompanionWireMessage(parsedJson);
    if (message === undefined) return;

    switch (message.type) {
      case 'ping': {
        if (sock.readyState !== WS_READY_STATE_OPEN) return;
        const pong: PongMessage = {
          version: COMPANION_PROTOCOL_VERSION,
          type: 'pong',
          sentAtEpochMs: message.sentAtEpochMs,
        };
        try {
          sock.send(JSON.stringify(pong));
        } catch {
          return;
        }
        return;
      }
      case 'tab-list':
        this.onTabList?.(message);
        return;
      case 'session-snapshot':
        this.onSnapshot?.(message);
        return;
      case 'playback-tick':
        this.onTick?.(message);
        return;
      case 'tab-closed':
        this.onTabClosed?.(message);
        return;
      case 'command-ack': {
        const pending = this.pendingCommands.get(message.cmdId);
        if (pending !== undefined) {
          clearTimeout(pending.timer);
          this.pendingCommands.delete(message.cmdId);
          const rttMs = Math.max(0, this.nowMs() - pending.sentAtMs);
          pending.resolve({ ack: message, rttMs });
        }
        this.onCommandAck?.(message);
        return;
      }
      case 'pane-layout':
        this.onPaneLayout?.(message);
        return;
      case 'overlay-control':
        this.onOverlayControl?.(message);
        return;
      case 'companion-command':
      case 'request-sync':
      case 'pong':
        return;
      default: {
        const exhaustive: never = message;
        return exhaustive;
      }
    }
  }

  private handleDisconnect(sock: WebSocketLike): void {
    if (this.socket !== sock) return;
    this.socket = null;
    try {
      if (
        sock.readyState === WS_READY_STATE_CONNECTING ||
        sock.readyState === WS_READY_STATE_OPEN
      ) {
        sock.close();
      }
    } catch {
      this.socket = null;
    }
    this.rejectPendingCommands(new Error('Companion WebSocket disconnected'));
    if (!this.disposed) {
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.reconnectTimer !== null) return;
    if (this.reconnectAttempt >= this.reconnectDelaysMs.length + 1) {
      this.setStatus('disconnected');
      return;
    }
    const delayIndex = Math.min(
      this.reconnectAttempt,
      this.reconnectDelaysMs.length - 1,
    );
    const delayMs = this.reconnectDelaysMs[delayIndex];
    this.reconnectAttempt += 1;
    this.setStatus('reconnecting');

    const scheduledEpoch = this.connectionEpoch;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.runReconnect(scheduledEpoch);
    }, delayMs);
  }

  private async runReconnect(scheduledEpoch: number): Promise<void> {
    if (this.disposed || scheduledEpoch !== this.connectionEpoch) return;

    if (this.fetchBootstrap !== undefined) {
      try {
        const refreshed = await this.fetchBootstrap();
        if (this.disposed || scheduledEpoch !== this.connectionEpoch) return;
        if (refreshed !== undefined) {
          this.wsUrl = refreshed.wsUrl;
          this.sessionToken = refreshed.sessionToken;
        }
      } catch {
        if (this.disposed || scheduledEpoch !== this.connectionEpoch) return;
      }
    }

    this.openSocket(true);
  }

  private detachAndCloseSocket(): void {
    const previous = this.socket;
    this.socket = null;
    if (previous === null) return;
    try {
      previous.close();
    } catch {
      return;
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private rejectPendingCommands(error: Error): void {
    if (this.pendingCommands.size === 0) return;
    const entries = [...this.pendingCommands.values()];
    this.pendingCommands.clear();
    for (const pending of entries) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
  }

  private setStatus(next: PaneConnectionStatus): void {
    if (this.status === next) return;
    this.status = next;
    this.onStatusChange?.(next);
  }
}

function defaultNowMs(): number {
  return typeof performance !== 'undefined' &&
    typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}
