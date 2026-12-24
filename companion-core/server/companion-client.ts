import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { WebSocket, type RawData } from 'ws';

import {
  COMPANION_PROTOCOL_VERSION,
  parseCompanionWireMessage,
  type CommandAckMessage,
  type CommandEpisodeExpectation,
  type CompanionCommandAction,
  type CompanionCommandMessage,
  type CompanionWireMessage,
  type OverlayControlMessage,
  type PaneLayoutMessage,
  type PlaybackTickMessage,
  type SessionSnapshotMessage,
  type TabListMessage,
} from '../../src/companion/protocol';
import {
  createOverlayControlWireMessage,
  type AgentErrorCode,
  type AgentHubRole,
  type AgentRuntimeState,
  type HubOverlayControlPayload,
} from './agent-domain';
import {
  COMPANION_SESSION_FILE_VERSION,
  resolveDefaultSessionFilePath,
} from './session-file';

const DEFAULT_STATE_TIMEOUT_MS = 2_000;
const DEFAULT_COMMAND_TIMEOUT_MS = 6_000;
const DEFAULT_OVERLAY_CONTROL_TIMEOUT_MS = 2_000;

export interface CompanionEndpointCredentials {
  readonly port: number;
  readonly wsUrl: string;
  readonly sessionToken: string;
}

export interface CompanionClientOptions {
  readonly credentials?: CompanionEndpointCredentials;
  readonly sessionFilePath?: string | null;
  readonly env?: NodeJS.ProcessEnv;
  readonly timeoutMs?: number;
  readonly role?: AgentHubRole;
  /** A follower can reacquire the owner for a fresh read after a lost reply. */
  readonly refreshState?: () => Promise<AgentRuntimeState>;
}

export type CompanionCommandInput = CompanionCommandAction &
  CommandEpisodeExpectation & {
    readonly targetTabId?: number;
    readonly cmdId?: string;
  };

export class CompanionClientError extends Error {
  readonly code: AgentErrorCode;

  constructor(code: AgentErrorCode, message: string) {
    super(message);
    this.name = 'CompanionClientError';
    this.code = code;
  }
}

export async function fetchCompanionRuntimeState(
  options: CompanionClientOptions = {},
): Promise<AgentRuntimeState> {
  const credentials = await resolveEndpointCredentials(options);
  const timeoutMs = normalizeTimeoutMs(
    options.timeoutMs,
    DEFAULT_STATE_TIMEOUT_MS,
  );
  const role: AgentHubRole = options.role ?? 'follower';
  const socketUrl = buildValidatedPaneWsUrl(credentials);
  const barrierId = Math.max(1, Date.now());

  return runLoopbackSession<AgentRuntimeState>(
    socketUrl,
    timeoutMs,
    'HUB_UNREACHABLE',
    ({ socket, resolve, reject }) => {
      let tabList: TabListMessage | undefined;
      let activeSnapshot: SessionSnapshotMessage | null = null;
      let activeTick: PlaybackTickMessage | null = null;
      let paneLayout: PaneLayoutMessage | null = null;
      let overlayControl: OverlayControlMessage | null = null;

      return {
        onOpen() {
          socket.send(
            JSON.stringify({
              version: COMPANION_PROTOCOL_VERSION,
              type: 'ping',
              sentAtEpochMs: barrierId,
            }),
          );
        },
        onMessage(message) {
          switch (message.type) {
            case 'tab-list':
              tabList = message;
              return;
            case 'session-snapshot':
              activeSnapshot = message;
              return;
            case 'playback-tick':
              activeTick = message;
              return;
            case 'pane-layout':
              paneLayout = message;
              return;
            case 'overlay-control':
              overlayControl = mergeOverlayControl(overlayControl, message);
              return;
            case 'pong': {
              if (message.sentAtEpochMs !== barrierId) return;
              if (tabList === undefined) {
                reject(
                  new CompanionClientError(
                    'HUB_UNREACHABLE',
                    'Companion Hub closed sync barrier without tab-list.',
                  ),
                );
                return;
              }
              const { activeTabId } = tabList;
              resolve({
                port: credentials.port,
                role,
                overlayConnected: null,
                tabList,
                activeSnapshot:
                  activeSnapshot?.tabId === activeTabId ? activeSnapshot : null,
                activeTick:
                  activeTick?.tabId === activeTabId ? activeTick : null,
                paneLayout,
                overlayControl,
              });
            }
          }
        },
      };
    },
  );
}

export async function dispatchCompanionCommand(
  options: CompanionClientOptions,
  command: CompanionCommandInput,
): Promise<CommandAckMessage> {
  const credentials = await resolveEndpointCredentials(options);
  const timeoutMs = normalizeTimeoutMs(
    options.timeoutMs,
    DEFAULT_COMMAND_TIMEOUT_MS,
  );
  const socketUrl = buildValidatedPaneWsUrl(credentials);
  const cmdId = command.cmdId ?? `agent-${randomUUID()}`;
  const wireMessage: CompanionCommandMessage = {
    ...command,
    version: COMPANION_PROTOCOL_VERSION,
    type: 'companion-command',
    cmdId,
  };

  const pending = runLoopbackSession<CommandAckMessage>(
    socketUrl,
    timeoutMs,
    'COMMAND_TIMEOUT',
    ({ socket, resolve }) => ({
      onOpen() {
        socket.send(JSON.stringify(wireMessage));
      },
      onMessage(message) {
        if (message.type === 'command-ack' && message.cmdId === cmdId) {
          resolve(message);
        }
      },
    }),
  );
  return confirmMutation(options, pending);
}

export async function dispatchCompanionOverlayControl(
  options: CompanionClientOptions,
  control: HubOverlayControlPayload,
): Promise<void> {
  const credentials = await resolveEndpointCredentials(options);
  const timeoutMs = normalizeTimeoutMs(
    options.timeoutMs,
    DEFAULT_OVERLAY_CONTROL_TIMEOUT_MS,
  );
  const socketUrl = buildValidatedPaneWsUrl(credentials);
  const barrierId = Math.max(1, Date.now());
  const wireMessage = createOverlayControlWireMessage(control);

  const pending = runLoopbackSession<void>(
    socketUrl,
    timeoutMs,
    'COMMAND_TIMEOUT',
    ({ socket, resolve }) => ({
      onOpen() {
        socket.send(JSON.stringify(wireMessage));
        socket.send(
          JSON.stringify({
            version: COMPANION_PROTOCOL_VERSION,
            type: 'ping',
            sentAtEpochMs: barrierId,
          }),
        );
      },
      onMessage(message) {
        if (message.type === 'pong' && message.sentAtEpochMs === barrierId) {
          resolve(undefined);
        }
      },
    }),
  );
  return confirmMutation(options, pending);
}

// A socket close can race with a successful seek. Refresh over a read-only
// connection without ever handing the original message to recovery logic.
async function confirmMutation<T extends CommandAckMessage | void>(
  options: CompanionClientOptions,
  pending: Promise<T>,
): Promise<T> {
  let uncertain = false;
  try {
    const ack = await pending;
    uncertain = ack?.error === 'command-timeout' || ack?.error === 'extension-disconnected';
    return ack;
  } catch (error) {
    uncertain = error instanceof CompanionClientError && error.code === 'COMMAND_TIMEOUT';
    throw error;
  } finally {
    if (uncertain) {
      const refresh = options.refreshState ?? (() => fetchCompanionRuntimeState(options));
      await refresh().catch(() => undefined);
    }
  }
}

interface SessionCallbacks {
  readonly onOpen: () => void;
  readonly onMessage: (message: CompanionWireMessage) => void;
}

interface SessionContext<T> {
  readonly socket: WebSocket;
  readonly resolve: (value: T) => void;
  readonly reject: (err: CompanionClientError) => void;
}

async function runLoopbackSession<T>(
  socketUrl: string,
  timeoutMs: number,
  postOpenFailureCode: 'HUB_UNREACHABLE' | 'COMMAND_TIMEOUT',
  setup: (context: SessionContext<T>) => SessionCallbacks,
): Promise<T> {
  const socket = new WebSocket(socketUrl);
  // Once onOpen begins the first send may already have been applied.
  // Reads remain safe to retry regardless of when the connection failed.
  let opened = false;
  const failureCode = (): AgentErrorCode => opened ? postOpenFailureCode : 'HUB_UNREACHABLE';
  let settled = false;
  let cleanClose = false;

  try {
    return await new Promise<T>((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        const code = failureCode();
        const message = opened
          ? `Companion Hub operation timed out after ${timeoutMs}ms.`
          : `Companion Hub connection timed out after ${timeoutMs}ms.`;
        finishError(new CompanionClientError(code, message));
      }, timeoutMs);
      timer.unref?.();

      const finishOk = (value: T): void => {
        if (settled) return;
        settled = true;
        cleanClose = true;
        clearTimeout(timer);
        resolvePromise(value);
      };

      const finishError = (err: CompanionClientError): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        rejectPromise(err);
      };

      const callbacks = setup({
        socket,
        resolve: finishOk,
        reject: finishError,
      });

      socket.once('open', () => {
        if (settled) return;
        opened = true;
        try {
          callbacks.onOpen();
        } catch {
          finishError(new CompanionClientError(failureCode(), 'Companion request could not be confirmed.'));
        }
      });

      socket.on('message', (data: RawData) => {
        if (settled) return;
        const parsed = parseWireFrame(data);
        if (parsed === undefined) return;
        callbacks.onMessage(parsed);
      });

      socket.once('unexpected-response', (_req, res) => {
        res.resume();
        finishError(
          new CompanionClientError(
            'HUB_UNREACHABLE',
            `Companion Hub rejected WebSocket upgrade (HTTP ${res.statusCode ?? 0}).`,
          ),
        );
      });

      const disconnected = (): void => {
        const code = failureCode();
        finishError(new CompanionClientError(code, code === 'COMMAND_TIMEOUT'
          ? 'Connection lost after dispatch. Check playback before trying again.'
          : 'Unable to reach Companion Hub on loopback.'));
      };
      socket.once('error', disconnected);
      socket.once('close', disconnected);
    });
  } finally {
    socket.removeAllListeners('message');
    socket.on('error', () => undefined);
    if (cleanClose && socket.readyState === WebSocket.OPEN) {
      socket.close();
    } else if (
      socket.readyState === WebSocket.CONNECTING ||
      socket.readyState === WebSocket.OPEN
    ) {
      socket.terminate();
    }
  }
}

async function resolveEndpointCredentials(
  options: CompanionClientOptions,
): Promise<CompanionEndpointCredentials> {
  if (options.credentials !== undefined) {
    validateCredentials(options.credentials);
    return options.credentials;
  }

  const filePath =
    options.sessionFilePath !== undefined
      ? options.sessionFilePath
      : resolveDefaultSessionFilePath(options.env);
  if (filePath === null || filePath.trim().length === 0) {
    throw new CompanionClientError(
      'HUB_UNREACHABLE',
      'No Companion session file path is configured.',
    );
  }

  let rawParsed: unknown;
  try {
    rawParsed = JSON.parse(await readFile(filePath, 'utf8'));
  } catch {
    throw new CompanionClientError(
      'HUB_UNREACHABLE',
      'Companion session file is missing or unreadable.',
    );
  }

  if (
    !isRecord(rawParsed) ||
    rawParsed.version !== COMPANION_SESSION_FILE_VERSION ||
    rawParsed.host !== '127.0.0.1' ||
    typeof rawParsed.port !== 'number' ||
    typeof rawParsed.wsUrl !== 'string' ||
    typeof rawParsed.sessionToken !== 'string' ||
    typeof rawParsed.pid !== 'number' ||
    !Number.isSafeInteger(rawParsed.pid) ||
    rawParsed.pid <= 0 ||
    typeof rawParsed.startedAtEpochMs !== 'number' ||
    !Number.isFinite(rawParsed.startedAtEpochMs)
  ) {
    throw new CompanionClientError(
      'HUB_UNREACHABLE',
      'Companion session file failed validation.',
    );
  }

  const credentials: CompanionEndpointCredentials = {
    port: rawParsed.port,
    wsUrl: rawParsed.wsUrl,
    sessionToken: rawParsed.sessionToken,
  };
  validateCredentials(credentials);
  return credentials;
}

function validateCredentials(credentials: CompanionEndpointCredentials): void {
  if (
    !Number.isSafeInteger(credentials.port) ||
    credentials.port < 1 ||
    credentials.port > 65_535
  ) {
    throw new CompanionClientError(
      'HUB_UNREACHABLE',
      'Companion endpoint port is invalid.',
    );
  }
  if (
    typeof credentials.sessionToken !== 'string' ||
    credentials.sessionToken.trim().length === 0
  ) {
    throw new CompanionClientError(
      'HUB_UNREACHABLE',
      'Companion session credentials are missing.',
    );
  }
  buildValidatedPaneWsUrl(credentials);
}

function buildValidatedPaneWsUrl(
  credentials: CompanionEndpointCredentials,
): string {
  let parsed: URL;
  try {
    parsed = new URL(credentials.wsUrl);
  } catch {
    throw new CompanionClientError(
      'HUB_UNREACHABLE',
      'Companion WebSocket URL is malformed.',
    );
  }

  if (
    parsed.protocol !== 'ws:' ||
    parsed.hostname !== '127.0.0.1' ||
    parsed.username.length > 0 ||
    parsed.password.length > 0 ||
    Number(parsed.port) !== credentials.port ||
    parsed.pathname !== '/ws' ||
    parsed.searchParams.get('role') !== 'pane'
  ) {
    throw new CompanionClientError(
      'HUB_UNREACHABLE',
      'Companion WebSocket URL must target loopback 127.0.0.1 /ws?role=pane.',
    );
  }

  parsed.searchParams.set('token', credentials.sessionToken);
  return parsed.toString();
}

function mergeOverlayControl(
  previous: OverlayControlMessage | null,
  incoming: OverlayControlMessage,
): OverlayControlMessage {
  if (previous === null) return incoming;
  return {
    version: COMPANION_PROTOCOL_VERSION,
    type: 'overlay-control',
    ...(previous.visible === undefined ? {} : { visible: previous.visible }),
    ...(previous.dockEnabled === undefined
      ? {}
      : { dockEnabled: previous.dockEnabled }),
    ...(previous.browserPid === undefined
      ? {}
      : { browserPid: previous.browserPid }),
    ...(previous.dockStatus === undefined
      ? {}
      : { dockStatus: previous.dockStatus }),
    ...(previous.overlayVisible === undefined
      ? {}
      : { overlayVisible: previous.overlayVisible }),
    ...(previous.displayMode === undefined
      ? {}
      : { displayMode: previous.displayMode }),
    ...(previous.locked === undefined ? {} : { locked: previous.locked }),
    ...(incoming.visible === undefined ? {} : { visible: incoming.visible }),
    ...(incoming.dockEnabled === undefined
      ? {}
      : { dockEnabled: incoming.dockEnabled }),
    ...(incoming.browserPid === undefined
      ? {}
      : { browserPid: incoming.browserPid }),
    ...(incoming.dockStatus === undefined
      ? {}
      : { dockStatus: incoming.dockStatus }),
    ...(incoming.overlayVisible === undefined
      ? {}
      : { overlayVisible: incoming.overlayVisible }),
    ...(incoming.displayMode === undefined
      ? {}
      : { displayMode: incoming.displayMode }),
    ...(incoming.locked === undefined ? {} : { locked: incoming.locked }),
  };
}

function parseWireFrame(data: RawData): CompanionWireMessage | undefined {
  try {
    const text =
      typeof data === 'string'
        ? data
        : Buffer.isBuffer(data)
          ? data.toString('utf8')
          : Array.isArray(data)
            ? Buffer.concat(data).toString('utf8')
            : Buffer.from(data).toString('utf8');
    return parseCompanionWireMessage(JSON.parse(text));
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeTimeoutMs(value: number | undefined, fallback: number): number {
  if (value !== undefined && Number.isFinite(value) && value > 0) {
    return Math.floor(value);
  }
  return fallback;
}
