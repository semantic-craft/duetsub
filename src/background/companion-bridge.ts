import {
  COMPANION_DEFAULT_PORT,
  COMPANION_PORT_NAME,
  COMPANION_PROTOCOL_VERSION,
  matchesPlaybackSource,
  parseCompanionPortMessage,
  parseCompanionWireMessage,
  type CommandAckMessage,
  type CompanionCommandMessage,
  type CompanionWireMessage,
  type ContentCommandPortMessage,
  type ContentSnapshotPortMessage,
  type ContentTickPortMessage,
  type PlaybackTickMessage,
  type PongMessage,
  type SessionSnapshotMessage,
  type TabClosedMessage,
} from '../companion/protocol';

const SESSION_KEY = 'duetsub:companion:session';
export const COMPANION_PORT_STORAGE_KEY = 'duetsub:companion:port';
export const BACKGROUND_RECONNECT_DELAYS_MS: readonly number[] = [
  300,
  600,
  1_200,
  2_000,
];
export const BACKGROUND_HEARTBEAT_INTERVAL_MS = 15_000;

const WS_READY_STATE_CONNECTING = 0;
const WS_READY_STATE_OPEN = 1;

export interface CompanionBackgroundPortLike {
  readonly name: string;
  readonly sender?: {
    readonly tab?: {
      readonly id?: number;
      readonly windowId?: number;
    };
  };
  postMessage(message: unknown): void;
  disconnect?(): void;
  readonly onMessage: {
    addListener(callback: (message: unknown) => void): void;
    removeListener(callback: (message: unknown) => void): void;
  };
  readonly onDisconnect: {
    addListener(callback: () => void): void;
    removeListener(callback: () => void): void;
  };
}

export interface CompanionBackgroundWebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: 'open', listener: () => void): void;
  addEventListener(
    type: 'message',
    listener: (event: { readonly data: unknown }) => void,
  ): void;
  addEventListener(type: 'error', listener: () => void): void;
  addEventListener(
    type: 'close',
    listener: (event: {
      readonly code?: number;
      readonly reason?: string;
    }) => void,
  ): void;
}

export interface CompanionBackgroundBridgeDeps {
  readonly onConnect?: {
    addListener(callback: (port: CompanionBackgroundPortLike) => void): void;
    removeListener(callback: (port: CompanionBackgroundPortLike) => void): void;
  };
  readonly sessionStorage?: {
    get(key: string): Promise<Record<string, unknown>>;
    set(items: Record<string, unknown>): Promise<void>;
  };
  readonly storage?: {
    get(key: string): Promise<Record<string, unknown>>;
  };
  readonly tabs?: {
    update(
      tabId: number,
      updateProperties: { readonly active: boolean },
    ): Promise<{ readonly windowId?: number } | undefined | void>;
  };
  readonly windows?: {
    update(
      windowId: number,
      updateInfo: { readonly focused: boolean },
    ): Promise<unknown>;
  };
  readonly createWebSocket?: (url: string) => CompanionBackgroundWebSocketLike;
  readonly now?: () => number;
  readonly userAgent?: string;
  readonly heartbeatIntervalMs?: number;
  readonly reconnectDelaysMs?: readonly number[];
}

export interface CompanionBackgroundBridge {
  readonly getTrackedTabIds: () => readonly number[];
  readonly dispose: () => void;
}

interface TrackedTab {
  readonly tabId: number;
  readonly port: CompanionBackgroundPortLike;
  readonly windowId?: number;
  readonly onMessage: (raw: unknown) => void;
  readonly onDisconnect: () => void;
  lastSnapshot?: ContentSnapshotPortMessage;
  lastTick?: ContentTickPortMessage;
}

export function detectBrowserHint(userAgent?: string): 'tabbit' | 'chrome' {
  const ua =
    userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '');
  return /tabbit/i.test(ua) ? 'tabbit' : 'chrome';
}

export function createCompanionBackgroundBridge(
  deps: CompanionBackgroundBridgeDeps = {},
): CompanionBackgroundBridge {
  const defaultChrome = readGlobalChromeDeps();
  const onConnect = deps.onConnect ?? defaultChrome.onConnect;
  const storage = deps.storage ?? defaultChrome.storage;
  const sessionStorage = deps.sessionStorage ?? defaultChrome.sessionStorage;
  const tabsApi = deps.tabs ?? defaultChrome.tabs;
  const windowsApi = deps.windows ?? defaultChrome.windows;
  const createWebSocket =
    deps.createWebSocket ??
    ((url: string): CompanionBackgroundWebSocketLike => new WebSocket(url));
  const now = deps.now ?? (() => Date.now());
  const heartbeatIntervalMs =
    deps.heartbeatIntervalMs ?? BACKGROUND_HEARTBEAT_INTERVAL_MS;
  const reconnectDelaysMs =
    deps.reconnectDelaysMs !== undefined && deps.reconnectDelaysMs.length > 0
      ? deps.reconnectDelaysMs
      : BACKGROUND_RECONNECT_DELAYS_MS;

  const tabs = new Map<number, TrackedTab>();
  const pendingPrompts = new Map<string, number>();
  // Only raw IDs from this Chrome session survive a hub handover. Session
  // storage also survives MV3 worker suspension, and clears on browser exit.
  let browserSessionId = String(crypto.randomUUID());
  let pinnedTabId: number | null = null;
  const savePin = (tabId: number | null): void => {
    pinnedTabId = tabId;
    void sessionStorage?.set({ [SESSION_KEY]: { browserSessionId, tabId } }).catch(() => {});
  };
  const sessionReady = sessionStorage?.get(SESSION_KEY).then((stored) => {
    const session = stored[SESSION_KEY];
    if (isRecord(session) && typeof session.browserSessionId === 'string' &&
        session.browserSessionId.length > 0 && session.browserSessionId.length <= 64) {
      browserSessionId = session.browserSessionId;
      pinnedTabId = isNonNegativeInteger(session.tabId) ? session.tabId : null;
    } else {
      savePin(null);
    }
  }).catch(() => {});
  const sendSnapshot = (tabId: number, snapshot: ContentSnapshotPortMessage): void => {
    sendWire({
      ...toSessionSnapshotMessage(tabId, snapshot),
      browserSessionId,
      browserPinned: pinnedTabId === tabId,
    });
  };
  let socket: CompanionBackgroundWebSocketLike | null = null;
  let connectingEpoch: number | null = null;
  let connectionEpoch = 0;
  let reconnectAttempt = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let disposed = false;

  const clearReconnectTimer = (): void => {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  };

  const stopHeartbeat = (): void => {
    if (heartbeatTimer !== null) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  };

  const sendWire = (message: CompanionWireMessage): boolean => {
    if (socket === null || socket.readyState !== WS_READY_STATE_OPEN) {
      return false;
    }
    try {
      socket.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  };

  const startHeartbeat = (sock: CompanionBackgroundWebSocketLike): void => {
    stopHeartbeat();
    if (heartbeatIntervalMs <= 0) return;
    heartbeatTimer = setInterval(() => {
      if (
        disposed ||
        socket !== sock ||
        sock.readyState !== WS_READY_STATE_OPEN ||
        tabs.size === 0
      ) {
        stopHeartbeat();
        return;
      }
      sendWire({
        version: COMPANION_PROTOCOL_VERSION,
        type: 'ping',
        sentAtEpochMs: normalizeNonNegativeMs(now()),
      });
    }, heartbeatIntervalMs);
  };

  const closeSocket = (code?: number, reason?: string): void => {
    connectionEpoch += 1;
    connectingEpoch = null;
    reconnectAttempt = 0;
    clearReconnectTimer();
    pendingPrompts.clear();
    stopHeartbeat();
    const previous = socket;
    socket = null;
    if (previous === null) return;
    try {
      previous.close(code, reason);
    } catch {
      return;
    }
  };

  const scheduleReconnect = (): void => {
    if (disposed || tabs.size === 0 || reconnectTimer !== null) return;
    const delayIndex = Math.min(reconnectAttempt, reconnectDelaysMs.length - 1);
    const delayMs = reconnectDelaysMs[delayIndex];
    reconnectAttempt += 1;
    const scheduledEpoch = connectionEpoch;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (disposed || scheduledEpoch !== connectionEpoch || tabs.size === 0) {
        return;
      }
      void openSocket();
    }, delayMs);
  };

  const handleSocketDisconnect = (
    sock: CompanionBackgroundWebSocketLike,
  ): void => {
    if (socket !== sock) return;
    socket = null;
    pendingPrompts.clear();
    stopHeartbeat();
    try {
      if (
        sock.readyState === WS_READY_STATE_CONNECTING ||
        sock.readyState === WS_READY_STATE_OPEN
      ) {
        sock.close();
      }
    } catch {
      socket = null;
    }
    if (!disposed && tabs.size > 0) {
      scheduleReconnect();
    }
  };

  const replayAllTabs = (): void => {
    for (const tab of tabs.values()) {
      if (tab.lastSnapshot !== undefined) {
        sendSnapshot(tab.tabId, tab.lastSnapshot);
      }
      if (tab.lastTick !== undefined) {
        sendWire(toPlaybackTickMessage(tab.tabId, tab.lastTick));
      }
    }
  };

  const activateTabAndAck = async (
    cmdId: string,
    targetTabId: number | undefined,
  ): Promise<void> => {
    if (targetTabId === undefined) {
      sendWire({
        version: COMPANION_PROTOCOL_VERSION,
        type: 'command-ack',
        cmdId,
        ok: false,
        handledAtEpochMs: normalizeNonNegativeMs(now()),
        error: 'tab-not-found',
      });
      return;
    }

    if (tabsApi === undefined) {
      sendWire({
        version: COMPANION_PROTOCOL_VERSION,
        type: 'command-ack',
        cmdId,
        ok: false,
        handledAtEpochMs: normalizeNonNegativeMs(now()),
        error: 'tabs-api-unavailable',
      });
      return;
    }

    try {
      const updated = await tabsApi.update(targetTabId, { active: true });
      const trackedWindowId = tabs.get(targetTabId)?.windowId;
      const updatedWindowId =
        isRecord(updated) && isNonNegativeInteger(updated.windowId)
          ? updated.windowId
          : undefined;
      const windowId = updatedWindowId ?? trackedWindowId;
      if (windowId !== undefined && windowsApi !== undefined) {
        await windowsApi.update(windowId, { focused: true });
      }
      if (disposed) return;
      sendWire({
        version: COMPANION_PROTOCOL_VERSION,
        type: 'command-ack',
        cmdId,
        ok: true,
        browserHint: detectBrowserHint(deps.userAgent),
        handledAtEpochMs: normalizeNonNegativeMs(now()),
      });
    } catch (error) {
      if (disposed) return;
      sendWire({
        version: COMPANION_PROTOCOL_VERSION,
        type: 'command-ack',
        cmdId,
        ok: false,
        handledAtEpochMs: normalizeNonNegativeMs(now()),
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const handleFocusTab = async (
    command: Extract<CompanionCommandMessage, { readonly action: 'focus-tab' }>,
  ): Promise<void> => {
    await activateTabAndAck(command.cmdId, command.targetTabId ?? command.tabId);
  };

  const handleCompanionCommand = (command: CompanionCommandMessage): void => {
    if (command.action === 'pin-tab') {
      if (command.tabId === null || tabs.has(command.tabId)) savePin(command.tabId);
      return;
    }
    if (command.action === 'focus-tab') {
      void handleFocusTab(command);
      return;
    }

    const targetTabId = command.targetTabId;
    const tracked = targetTabId !== undefined ? tabs.get(targetTabId) : undefined;
    if (tracked === undefined) {
      sendWire({
        version: COMPANION_PROTOCOL_VERSION,
        type: 'command-ack',
        cmdId: command.cmdId,
        ok: false,
        handledAtEpochMs: normalizeNonNegativeMs(now()),
        error: 'tab-not-found',
      });
      return;
    }

    if (!matchesPlaybackSource(command, tracked.lastSnapshot)) {
      sendWire({
        version: COMPANION_PROTOCOL_VERSION,
        type: 'command-ack',
        cmdId: command.cmdId,
        ok: false,
        handledAtEpochMs: normalizeNonNegativeMs(now()),
        error: 'stale-episode',
      });
      return;
    }
    if (command.action === 'prompt-pip') {
      // Never focus the browser if the content script rejected a stale prompt.
      if (pendingPrompts.size >= 64) {
        const oldest = pendingPrompts.keys().next().value;
        if (oldest !== undefined) pendingPrompts.delete(oldest);
      }
      pendingPrompts.set(command.cmdId, tracked.tabId);
    }
    const forwarded = toContentCommandPortMessage(command);
    try {
      tracked.port.postMessage(forwarded);
    } catch (error) {
      pendingPrompts.delete(command.cmdId);
      sendWire({
        version: COMPANION_PROTOCOL_VERSION,
        type: 'command-ack',
        cmdId: command.cmdId,
        ok: false,
        handledAtEpochMs: normalizeNonNegativeMs(now()),
        error: error instanceof Error ? error.message : String(error),
      });
    }
  };

  const handleSocketMessage = (
    rawData: unknown,
    sock: CompanionBackgroundWebSocketLike,
  ): void => {
    if (typeof rawData !== 'string') return;
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawData);
    } catch {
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
        sendWire(pong);
        return;
      }
      case 'request-sync':
        replayAllTabs();
        return;
      case 'companion-command':
        handleCompanionCommand(message);
        return;
      case 'pong':
      case 'session-snapshot':
      case 'playback-tick':
      case 'tab-list':
      case 'tab-closed':
      case 'command-ack':
      case 'pane-layout':
      case 'overlay-control':
        return;
      default: {
        const exhaustive: never = message;
        return exhaustive;
      }
    }
  };

  const readConfiguredPort = async (): Promise<number> => {
    if (storage === undefined) return COMPANION_DEFAULT_PORT;
    try {
      const stored = await storage.get(COMPANION_PORT_STORAGE_KEY);
      return parseStoredPort(stored[COMPANION_PORT_STORAGE_KEY]);
    } catch {
      return COMPANION_DEFAULT_PORT;
    }
  };

  const openSocket = async (): Promise<void> => {
    if (
      disposed ||
      tabs.size === 0 ||
      socket !== null ||
      connectingEpoch !== null
    ) return;
    const epoch = connectionEpoch;
    connectingEpoch = epoch;
    clearReconnectTimer();
    const port = await readConfiguredPort();
    if (sessionReady) await sessionReady;
    if (epoch !== connectionEpoch) return;
    if (disposed || tabs.size === 0 || socket !== null) {
      connectingEpoch = null;
      return;
    }

    const url = `ws://127.0.0.1:${port}/ws?role=extension`;
    let sock: CompanionBackgroundWebSocketLike;
    try {
      sock = createWebSocket(url);
    } catch {
      connectingEpoch = null;
      scheduleReconnect();
      return;
    }

    socket = sock;
    connectingEpoch = null;

    sock.addEventListener('open', () => {
      if (disposed || socket !== sock) return;
      reconnectAttempt = 0;
      startHeartbeat(sock);
    });

    sock.addEventListener('message', (event) => {
      if (disposed || socket !== sock) return;
      handleSocketMessage(event.data, sock);
    });

    sock.addEventListener('error', () => {
      if (disposed || socket !== sock) return;
      handleSocketDisconnect(sock);
    });

    sock.addEventListener('close', () => {
      if (disposed || socket !== sock) return;
      handleSocketDisconnect(sock);
    });
  };

  const ensureSocket = (): void => {
    if (disposed || tabs.size === 0) return;
    if (
      socket !== null ||
      connectingEpoch !== null ||
      reconnectTimer !== null
    ) return;
    void openSocket();
  };

  const detachTabListeners = (tab: TrackedTab): void => {
    tab.port.onMessage.removeListener(tab.onMessage);
    tab.port.onDisconnect.removeListener(tab.onDisconnect);
  };

  const handlePortConnect = (port: CompanionBackgroundPortLike): void => {
    if (disposed || port.name !== COMPANION_PORT_NAME) return;
    const tabId = port.sender?.tab?.id;
    if (!isNonNegativeInteger(tabId)) return;

    const rawWindowId = port.sender?.tab?.windowId;
    const windowId = isNonNegativeInteger(rawWindowId) ? rawWindowId : undefined;

    const previous = tabs.get(tabId);
    if (previous !== undefined) {
      detachTabListeners(previous);
    }

    const tracked: TrackedTab = {
      tabId,
      port,
      ...(windowId === undefined ? {} : { windowId }),
      onMessage: (raw: unknown): void => {
        if (disposed || tabs.get(tabId)?.port !== port) return;
        const message = parseCompanionPortMessage(raw);
        if (message === undefined) return;

        switch (message.type) {
          case 'content-snapshot': {
            tracked.lastSnapshot = message;
            ensureSocket();
            sendSnapshot(tabId, message);
            return;
          }
          case 'content-tick': {
            tracked.lastTick = message;
            ensureSocket();
            sendWire(toPlaybackTickMessage(tabId, message));
            return;
          }
          case 'content-command-ack': {
            if (pendingPrompts.get(message.cmdId) === tabId) {
              pendingPrompts.delete(message.cmdId);
              if (message.ok) {
                void activateTabAndAck(message.cmdId, tabId);
                return;
              }
            }
            const ack: CommandAckMessage = {
              version: COMPANION_PROTOCOL_VERSION,
              type: 'command-ack',
              cmdId: message.cmdId,
              ok: message.ok,
              handledAtEpochMs: message.handledAtEpochMs,
              ...(message.appliedTimeMs === undefined
                ? {}
                : { appliedTimeMs: message.appliedTimeMs }),
              ...(message.paused === undefined ? {} : { paused: message.paused }),
              ...(message.error === undefined ? {} : { error: message.error }),
            };
            sendWire(ack);
            return;
          }
          case 'content-command':
            return;
          default: {
            const exhaustive: never = message;
            return exhaustive;
          }
        }
      },
      onDisconnect: (): void => {
        if (tabs.get(tabId)?.port !== port) return;
        detachTabListeners(tracked);
        tabs.delete(tabId);
        if (pinnedTabId === tabId) savePin(null);
        const closedMessage: TabClosedMessage = {
          version: COMPANION_PROTOCOL_VERSION,
          type: 'tab-closed',
          tabId,
        };
        sendWire(closedMessage);
        if (tabs.size === 0) {
          closeSocket(1000, 'no-active-tabs');
        }
      },
    };

    tabs.set(tabId, tracked);
    port.onMessage.addListener(tracked.onMessage);
    port.onDisconnect.addListener(tracked.onDisconnect);
  };

  onConnect?.addListener(handlePortConnect);

  return {
    getTrackedTabIds: () => [...tabs.keys()].sort((left, right) => left - right),
    dispose: () => {
      if (disposed) return;
      disposed = true;
      onConnect?.removeListener(handlePortConnect);
      for (const tab of tabs.values()) {
        detachTabListeners(tab);
      }
      tabs.clear();
      closeSocket(1000, 'disposed');
    },
  };
}

export function startCompanionBackgroundBridge(): CompanionBackgroundBridge {
  return createCompanionBackgroundBridge();
}

function toSessionSnapshotMessage(
  tabId: number,
  message: ContentSnapshotPortMessage,
): SessionSnapshotMessage {
  return {
    version: COMPANION_PROTOCOL_VERSION,
    type: 'session-snapshot',
    tabId,
    siteId: message.siteId,
    title: message.title,
    episodeKey: message.episodeKey,
    episodeVerified: message.episodeVerified,
    selectionGuard: message.selectionGuard,
    generation: message.generation,
    topLang: message.topLang,
    bottomLang: message.bottomLang,
    lines: message.lines,
  };
}

function toPlaybackTickMessage(
  tabId: number,
  message: ContentTickPortMessage,
): PlaybackTickMessage {
  return {
    version: COMPANION_PROTOCOL_VERSION,
    type: 'playback-tick',
    tabId,
    generation: message.generation,
    timeMs: message.timeMs,
    paused: message.paused,
    playbackRate: message.playbackRate,
    sentAtEpochMs: message.sentAtEpochMs,
    ...(message.pip === undefined ? {} : { pip: message.pip }),
  };
}

function toContentCommandPortMessage(
  command: Extract<
    CompanionCommandMessage,
    {
      readonly action:
        | 'toggle-play'
        | 'seek-relative'
        | 'seek-to'
        | 'exit-pip'
        | 'prompt-pip';
    }
  >,
): ContentCommandPortMessage {
  const base: Omit<ContentCommandPortMessage, 'action'> = {
    version: COMPANION_PROTOCOL_VERSION,
    type: 'content-command',
    cmdId: command.cmdId,
    ...(command.expectedEpisodeKey === undefined
      ? {}
      : { expectedEpisodeKey: command.expectedEpisodeKey }),
    ...(command.expectedContentGeneration === undefined
      ? {}
      : { expectedContentGeneration: command.expectedContentGeneration }),
    ...(command.expectedSelectionGeneration === undefined
      ? {}
      : { expectedSelectionGeneration: command.expectedSelectionGeneration }),
  };
  switch (command.action) {
    case 'toggle-play':
      return { ...base, action: 'toggle-play' };
    case 'seek-relative':
      return { ...base, action: 'seek-relative', deltaMs: command.deltaMs };
    case 'seek-to':
      return { ...base, action: 'seek-to', timeMs: command.timeMs };
    case 'exit-pip':
      return { ...base, action: 'exit-pip' };
    case 'prompt-pip':
      return { ...base, action: 'prompt-pip' };
    default: {
      const exhaustive: never = command;
      return exhaustive;
    }
  }
}

function parseStoredPort(value: unknown): number {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 1 && value <= 65_535
      ? value
      : COMPANION_DEFAULT_PORT;
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const parsed = Number.parseInt(value.trim(), 10);
    return Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= 65_535
      ? parsed
      : COMPANION_DEFAULT_PORT;
  }
  return COMPANION_DEFAULT_PORT;
}

function normalizeNonNegativeMs(value: number): number {
  return Number.isFinite(value) && value >= 0 ? value : 0;
}

function isNonNegativeInteger(value: unknown): value is number {
  return (
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readGlobalChromeDeps(): Pick<
  CompanionBackgroundBridgeDeps,
  'onConnect' | 'storage' | 'sessionStorage' | 'tabs' | 'windows'
> {
  const root: unknown = globalThis;
  if (!isRecord(root) || !isRecord(root.chrome)) {
    return {};
  }
  const chromeObj = root.chrome;

  let onConnect: CompanionBackgroundBridgeDeps['onConnect'];
  if (isRecord(chromeObj.runtime) && isRecord(chromeObj.runtime.onConnect)) {
    const target = chromeObj.runtime.onConnect;
    const addFn = target.addListener;
    const removeFn = target.removeListener;
    if (typeof addFn === 'function' && typeof removeFn === 'function') {
      onConnect = {
        addListener: (cb) => {
          Reflect.apply(addFn, target, [cb]);
        },
        removeListener: (cb) => {
          Reflect.apply(removeFn, target, [cb]);
        },
      };
    }
  }

  let storage: CompanionBackgroundBridgeDeps['storage'];
  if (isRecord(chromeObj.storage) && isRecord(chromeObj.storage.local)) {
    const localStorage = chromeObj.storage.local;
    const getFn = localStorage.get;
    if (typeof getFn === 'function') {
      storage = {
        get: async (key: string): Promise<Record<string, unknown>> => {
          const result: unknown = await Promise.resolve(
            Reflect.apply(getFn, localStorage, [key]),
          );
          return isRecord(result) ? result : {};
        },
      };
    }
  }

  let tabs: CompanionBackgroundBridgeDeps['tabs'];
  if (isRecord(chromeObj.tabs)) {
    const tabsObj = chromeObj.tabs;
    const updateFn = tabsObj.update;
    if (typeof updateFn === 'function') {
      tabs = {
        update: async (tabId, updateProperties) => {
          const result: unknown = await Promise.resolve(
            Reflect.apply(updateFn, tabsObj, [tabId, updateProperties]),
          );
          if (!isRecord(result)) return undefined;
          return isNonNegativeInteger(result.windowId)
            ? { windowId: result.windowId }
            : {};
        },
      };
    }
  }

  let windows: CompanionBackgroundBridgeDeps['windows'];
  if (isRecord(chromeObj.windows)) {
    const windowsObj = chromeObj.windows;
    const updateFn = windowsObj.update;
    if (typeof updateFn === 'function') {
      windows = {
        update: async (windowId, updateInfo) =>
          Promise.resolve(
            Reflect.apply(updateFn, windowsObj, [windowId, updateInfo]),
          ),
      };
    }
  }

  let sessionStorage: CompanionBackgroundBridgeDeps['sessionStorage'];
  if (isRecord(chromeObj.storage) && isRecord(chromeObj.storage.session)) {
    const session = chromeObj.storage.session;
    const { get, set } = session;
    if (typeof get === 'function' && typeof set === 'function') {
      sessionStorage = {
        get: async (key) => {
          const items: unknown = await Reflect.apply(get, session, [key]);
          return isRecord(items) ? items : {};
        },
        set: async (items) => { await Reflect.apply(set, session, [items]); },
      };
    }
  }
  return { onConnect, storage, sessionStorage, tabs, windows };
}
