import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket, type RawData } from 'ws';

import {
  COMPANION_PROTOCOL_VERSION,
  COMPANION_STABLE_EXTENSION_ID,
  COMPANION_STORE_EXTENSION_ID,
  parseCompanionWireMessage,
  type CommandAckMessage,
  type CompanionCommandMessage,
  type CompanionWireMessage,
  type OverlayControlMessage,
  type PaneLayoutMessage,
  type PlaybackTickMessage,
  type SessionSnapshotMessage,
  type TabListMessage,
} from '../../src/companion/protocol';
import {
  createMacBrowserFocuser,
  createMacHostFocuser,
  extractOutermostAppBundlePath,
  parseLsofPeerPid,
  type BrowserFocusRequest,
} from '../server/browser-focus';
import { parsePaneBootstrapPayload } from '../ui/state';
import {
  CompanionClientError,
  dispatchCompanionCommand,
  dispatchCompanionOverlayControl,
  fetchCompanionRuntimeState,
} from '../server/companion-client';
import {
  CompanionHub,
  type CompanionHubOptions,
} from '../server/hub';
import { probeCompanionSession, resolveDefaultSessionFilePath } from '../server/session-file';
import {
  PANE_RESOURCE_URI,
  createCompanionMcpServer,
} from '../server/mcp-server';

const VALID_EXTENSION_ORIGIN = `chrome-extension://${COMPANION_STABLE_EXTENSION_ID}`;

function rawDataToText(data: RawData): string {
  if (typeof data === 'string') return data;
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.from(data).toString('utf8');
}

class TestWsClient {
  readonly ws: WebSocket;
  peerPort?: number;
  private readonly queue: CompanionWireMessage[] = [];
  private readonly waiters: Array<{
    predicate: (msg: CompanionWireMessage) => boolean;
    resolve: (msg: CompanionWireMessage) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.once('upgrade', (response) => {
      this.peerPort = response.socket.localPort;
    });
    ws.on('message', (data) => {
      const raw: unknown = JSON.parse(rawDataToText(data));
      const parsed = parseCompanionWireMessage(raw);
      if (parsed === undefined) return;
      const waiterIndex = this.waiters.findIndex((w) => w.predicate(parsed));
      if (waiterIndex >= 0) {
        const [waiter] = this.waiters.splice(waiterIndex, 1);
        clearTimeout(waiter.timer);
        waiter.resolve(parsed);
        return;
      }
      this.queue.push(parsed);
    });
  }

  static connect(
    url: string,
    headers?: Record<string, string>,
  ): Promise<TestWsClient> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url, headers ? { headers } : undefined);
      const client = new TestWsClient(ws);
      const onOpen = (): void => {
        ws.off('error', onError);
        ws.off('unexpected-response', onUnexpected);
        resolve(client);
      };
      const onError = (err: Error): void => {
        ws.off('open', onOpen);
        ws.off('unexpected-response', onUnexpected);
        reject(err);
      };
      const onUnexpected = (
        _req: unknown,
        res: { statusCode?: number },
      ): void => {
        ws.off('open', onOpen);
        ws.off('error', onError);
        ws.terminate();
        reject(new Error(`Unexpected HTTP status: ${res.statusCode ?? 0}`));
      };
      ws.once('open', onOpen);
      ws.once('error', onError);
      ws.once('unexpected-response', onUnexpected);
    });
  }

  send(message: CompanionWireMessage): void {
    this.ws.send(JSON.stringify(message));
  }

  clearQueue(): void {
    this.queue.length = 0;
  }

  nextMessage<T extends CompanionWireMessage>(
    predicate: (msg: CompanionWireMessage) => msg is T,
    timeoutMs = 2_000,
  ): Promise<T> {
    const found = this.queue.find(predicate);
    if (found !== undefined) {
      this.queue.splice(this.queue.indexOf(found), 1);
      return Promise.resolve(found);
    }

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.findIndex((w) => w.timer === timer);
        if (idx >= 0) this.waiters.splice(idx, 1);
        reject(new Error(`Timed out waiting for WS message (${timeoutMs}ms)`));
      }, timeoutMs);
      this.waiters.push({
        predicate,
        resolve: (message) => {
          if (predicate(message)) resolve(message);
          else reject(new Error('Message did not match predicate'));
        },
        reject,
        timer,
      });
    });
  }

  close(): Promise<void> {
    for (const waiter of this.waiters.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error('Client closed'));
    }
    if (
      this.ws.readyState === WebSocket.CLOSED ||
      this.ws.readyState === WebSocket.CLOSING
    ) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.ws.once('close', () => resolve());
      this.ws.close();
    });
  }
}

function expectUpgradeStatus(
  url: string,
  headers?: Record<string, string>,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, headers ? { headers } : undefined);
    ws.once('open', () => {
      ws.terminate();
      reject(new Error(`Expected HTTP rejection, but WS opened for ${url}`));
    });
    ws.once('unexpected-response', (_req, res) => {
      const status = res.statusCode ?? 0;
      ws.terminate();
      resolve(status);
    });
    ws.once('error', (err) => {
      reject(err);
    });
  });
}

function target(targetTabId: number, rawTabId = targetTabId) {
  return {
    targetTabId,
    expectedEpisodeKey: `ep-${rawTabId}`,
    expectedContentGeneration: 1,
    expectedSelectionGeneration: 0,
  };
}

function makeSnapshot(
  tabId: number,
  overrides: Partial<SessionSnapshotMessage> = {},
): SessionSnapshotMessage {
  return {
    version: COMPANION_PROTOCOL_VERSION,
    type: 'session-snapshot',
    tabId,
    siteId: 'netflix',
    title: `Show ${tabId}`,
    episodeKey: `ep-${tabId}`,
    selectionGuard: true,
    generation: {
      contentGeneration: 1,
      selectionGeneration: 0,
      clockGeneration: 0,
    },
    topLang: 'en',
    bottomLang: 'zh-Hans',
    lines: [
      {
        id: `line-${tabId}-0`,
        startMs: 1_000,
        endMs: 3_500,
        topText: 'Hello world',
        bottomText: '你好世界',
        machineTranslated: false,
      },
      {
        id: `line-${tabId}-1`,
        startMs: 4_000,
        endMs: 7_000,
        topText: 'Second cue',
        bottomText: '第二句台词',
        machineTranslated: true,
      },
    ],
    ...overrides,
  };
}

function makeTick(
  tabId: number,
  overrides: Partial<PlaybackTickMessage> = {},
): PlaybackTickMessage {
  return {
    version: COMPANION_PROTOCOL_VERSION,
    type: 'playback-tick',
    tabId,
    generation: {
      contentGeneration: 1,
      selectionGeneration: 0,
      clockGeneration: 0,
    },
    timeMs: 1_500,
    paused: false,
    playbackRate: 1,
    sentAtEpochMs: Date.now(),
    ...overrides,
  };
}

function percentile(values: readonly number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return sorted[index];
}

describe('CompanionHub and MCP App server', () => {
  const hubs: CompanionHub[] = [];
  const clients: TestWsClient[] = [];
  const closers: Array<() => Promise<void>> = [];

  async function startHub(
    options: CompanionHubOptions = {},
  ): Promise<{ hub: CompanionHub; port: number; wsBaseUrl: string }> {
    const hub = new CompanionHub({
      port: 0,
      heartbeatIntervalMs: 0,
      focusBrowserApp: async () => undefined,
      ...options,
    });
    hubs.push(hub);
    const addr = await hub.start();
    return { hub, port: addr.port, wsBaseUrl: addr.wsBaseUrl };
  }

  async function openClient(
    url: string,
    headers?: Record<string, string>,
  ): Promise<TestWsClient> {
    const client = await TestWsClient.connect(url, headers);
    clients.push(client);
    return client;
  }

  afterEach(async () => {
    for (const closer of closers.splice(0).reverse()) {
      await closer().catch(() => undefined);
    }
    for (const client of clients.splice(0).reverse()) {
      await client.close().catch(() => undefined);
    }
    for (const hub of hubs.splice(0).reverse()) {
      await hub.stop().catch(() => undefined);
    }
  });

  it('publishes a private session file and removes it on owned shutdown', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'duetsub-session-'));
    const dir = path.join(root, 'runtime');
    const sessionFilePath = path.join(dir, 'session.json');
    closers.push(() => rm(root, { recursive: true, force: true }));
    const { hub, port } = await startHub({ sessionFilePath, now: () => 12345 });
    const { sessionToken, wsUrl } = hub.getBootstrapPayload();
    expect((await stat(dir)).mode & 0o777).toBe(0o700);
    expect((await stat(sessionFilePath)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(sessionFilePath, 'utf8'))).toEqual({
      version: 1, host: '127.0.0.1', port, pid: process.pid,
      sessionToken, wsUrl, startedAtEpochMs: 12345,
    });
    await hub.stop();
    await expect(stat(sessionFilePath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('closes a successful session probe without terminating the socket', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'duetsub-session-'));
    const sessionFilePath = path.join(root, 'session.json');
    closers.push(() => rm(root, { recursive: true, force: true }));
    const { hub, port } = await startHub({ sessionFilePath });
    const close = vi.spyOn(WebSocket.prototype, 'close');
    const terminate = vi.spyOn(WebSocket.prototype, 'terminate');
    try {
      expect(await probeCompanionSession(sessionFilePath, port)).toEqual(hub.getBootstrapPayload());
      expect(close).toHaveBeenCalledTimes(1);
      const probe = close.mock.contexts[0];
      if (!(probe instanceof WebSocket)) throw new Error('Missing probe socket');
      if (probe.readyState !== WebSocket.CLOSED) await once(probe, 'close');
      expect(terminate).not.toHaveBeenCalled();
    } finally {
      close.mockRestore();
      terminate.mockRestore();
    }
  });

  it('resolves the default path without enabling discovery for ordinary Hub instances', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'duetsub-session-'));
    const sessionFilePath = path.join(root, 'session.json');
    closers.push(() => rm(root, { recursive: true, force: true }));
    const env = { DUETSUB_SESSION_FILE: ` ${sessionFilePath} ` };
    expect(resolveDefaultSessionFilePath(env, root)).toBe(sessionFilePath);
    expect(resolveDefaultSessionFilePath({ DUETSUB_SESSION_FILE: ' ' }, root))
      .toBe(path.join(root, '.cache', 'duetsub-companion', 'session.json'));
    expect(resolveDefaultSessionFilePath({ DUETSUB_COMPANION_PORT: '48999' }, root)).toBeNull();
    expect(resolveDefaultSessionFilePath({ VITEST: 'true' }, root)).toBeNull();
    expect(
      resolveDefaultSessionFilePath(
        { DUETSUB_COMPANION_PORT: '48999', DUETSUB_SESSION_FILE: sessionFilePath },
        root,
      ),
    ).toBe(sessionFilePath);
    const { hub } = await startHub({ env });
    await expect(stat(sessionFilePath)).rejects.toMatchObject({ code: 'ENOENT' });
    await hub.stop();
  });

  it('replaces the discovery inode on restart and preserves a newer owner', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'duetsub-session-'));
    const sessionFilePath = path.join(root, 'session.json');
    closers.push(() => rm(root, { recursive: true, force: true }));
    const older = await startHub({ sessionFilePath, now: () => 100 });
    const oldInode = (await stat(sessionFilePath)).ino;
    const newer = await startHub({ sessionFilePath, now: () => 200 });
    const { sessionToken, wsUrl, port } = newer.hub.getBootstrapPayload();
    expect((await stat(sessionFilePath)).ino).not.toBe(oldInode);
    const expected = {
      version: 1, host: '127.0.0.1', port, pid: process.pid,
      sessionToken, wsUrl, startedAtEpochMs: 200,
    };
    expect(JSON.parse(await readFile(sessionFilePath, 'utf8'))).toEqual(expected);
    await older.hub.stop();
    expect(JSON.parse(await readFile(sessionFilePath, 'utf8'))).toEqual(expected);
    await newer.hub.stop();
    await expect(stat(sessionFilePath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('keeps the startup bind retry timer referenced and binds after the occupied port is released', async () => {
    const occupied = await startHub();
    const timeout = vi.spyOn(globalThis, 'setTimeout');
    try {
      const startup = startHub({ port: occupied.port, bindRetries: 3, bindRetryDelayMs: 150 });
      await vi.waitFor(() => {
        expect(timeout.mock.calls.some((args) => args[1] === 150)).toBe(true);
      });
      const retryIndex = timeout.mock.calls.findIndex((args) => args[1] === 150);
      const retryTimer = timeout.mock.results[retryIndex].value;
      const referenced = retryTimer.hasRef();
      await occupied.hub.stop();
      const resumed = await startup;
      expect(resumed.port).toBe(occupied.port);
      expect(referenced).toBe(true);
    } finally {
      timeout.mockRestore();
    }
  });

  it('V3: rejects 100% of invalid WS handshakes with HTTP 403 and accepts valid extension & pane credentials', async () => {
    const { hub, port, wsBaseUrl } = await startHub();
    const bootstrap = hub.getBootstrapPayload();
    expect(bootstrap.sessionToken).toMatch(/^[0-9a-f]{64}$/);
    expect(bootstrap.wsUrl).toBe(`ws://127.0.0.1:${port}/ws?role=pane`);

    const sameLengthWrongToken =
      (bootstrap.sessionToken[0] === 'a' ? 'b' : 'a') +
      bootstrap.sessionToken.slice(1);

    const invalidCases: Array<{
      label: string;
      url: string;
      headers?: Record<string, string>;
    }> = [
      {
        label: 'evil web origin',
        url: `${wsBaseUrl}?role=extension`,
        headers: { Origin: 'https://evil.example' },
      },
      {
        label: 'missing extension origin',
        url: `${wsBaseUrl}?role=extension`,
      },
      {
        label: 'unknown extension ID',
        url: `${wsBaseUrl}?role=extension`,
        headers: { Origin: 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' },
      },
      {
        label: 'wrong pane token',
        url: `${wsBaseUrl}?role=pane&token=wrong-token`,
      },
      {
        label: 'same-length wrong pane token',
        url: `${wsBaseUrl}?role=pane&token=${sameLengthWrongToken}`,
      },
      {
        label: 'missing pane token',
        url: `${wsBaseUrl}?role=pane`,
      },
      {
        label: 'unknown role',
        url: `${wsBaseUrl}?role=admin&token=${bootstrap.sessionToken}`,
      },
      {
        label: 'missing role',
        url: wsBaseUrl,
      },
      {
        label: 'wrong path',
        url: `ws://127.0.0.1:${port}/other?role=extension`,
        headers: { Origin: VALID_EXTENSION_ORIGIN },
      },
    ];

    const statuses = await Promise.all(
      invalidCases.map((testCase) =>
        expectUpgradeStatus(testCase.url, testCase.headers),
      ),
    );
    expect(statuses).toEqual(invalidCases.map(() => 403));

    const ext = await openClient(`${wsBaseUrl}?role=extension`, {
      Origin: VALID_EXTENSION_ORIGIN,
    });
    const syncRequest = await ext.nextMessage(
      (msg): msg is Extract<CompanionWireMessage, { type: 'request-sync' }> =>
        msg.type === 'request-sync',
    );
    expect(syncRequest).toEqual({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'request-sync',
    });

    const storeExt = await openClient(`${wsBaseUrl}?role=extension`, {
      Origin: `chrome-extension://${COMPANION_STORE_EXTENSION_ID}`,
    });
    expect(
      await storeExt.nextMessage(
        (msg): msg is Extract<CompanionWireMessage, { type: 'request-sync' }> =>
          msg.type === 'request-sync',
      ),
    ).toEqual({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'request-sync',
    });
    await storeExt.close();
    await vi.waitFor(() => expect(hub.getDiagnostics().extensionConnections).toBe(1));

    const pane = await openClient(
      `${bootstrap.wsUrl}&token=${bootstrap.sessionToken}`,
    );
    const initialTabList = await pane.nextMessage(
      (msg): msg is TabListMessage => msg.type === 'tab-list',
    );
    expect(initialTabList.tabs).toEqual([]);
    expect(initialTabList.activeTabId).toBeNull();
    const diagnostics = hub.getDiagnostics();
    expect(diagnostics).toEqual({
      extensionConnections: 1,
      paneConnections: 1,
      trackedTabs: 0,
      pendingCommands: 0,
      rejectedUpgrades: invalidCases.length,
      droppedStaleMessages: 0,
      reapedZombieSockets: 0,
      backpressureDroppedTicks: 0,
      rateLimitedCommands: 0,
    });
    expect(Object.isFrozen(diagnostics)).toBe(true);
    expect(JSON.stringify(diagnostics)).not.toContain(bootstrap.sessionToken);

    ext.send(makeSnapshot(1));
    await pane.nextMessage((msg): msg is SessionSnapshotMessage => msg.type === 'session-snapshot');
    expect(hub.getDiagnostics().trackedTabs).toBe(1);
    expect(diagnostics.trackedTabs).toBe(0);
  });

  it('V3 env allowlist: accepts extra extension IDs and origins from environment variables', async () => {
    const devExtId = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
    const extraOrigin = 'chrome-extension://cccccccccccccccccccccccccccccccc';
    const { wsBaseUrl } = await startHub({
      env: {
        DUETSUB_ALLOWED_EXTENSION_IDS: devExtId,
        DUETSUB_ALLOWED_ORIGINS: extraOrigin,
      },
    });

    const extById = await openClient(`${wsBaseUrl}?role=extension`, {
      Origin: `chrome-extension://${devExtId}`,
    });
    const sync1 = await extById.nextMessage(
      (msg): msg is Extract<CompanionWireMessage, { type: 'request-sync' }> =>
        msg.type === 'request-sync',
    );
    expect(sync1.type).toBe('request-sync');

    const extByOrigin = await openClient(`${wsBaseUrl}?role=extension`, {
      Origin: extraOrigin,
    });
    const sync2 = await extByOrigin.nextMessage(
      (msg): msg is Extract<CompanionWireMessage, { type: 'request-sync' }> =>
        msg.type === 'request-sync',
    );
    expect(sync2.type).toBe('request-sync');
  });

  it('V5: completes 50 end-to-end playback commands with 100% ok and P95 RTT < 100ms', async () => {
    const { hub, wsBaseUrl } = await startHub();
    const bootstrap = hub.getBootstrapPayload();

    const ext = await openClient(`${wsBaseUrl}?role=extension`, {
      Origin: VALID_EXTENSION_ORIGIN,
    });
    await ext.nextMessage((msg): msg is CompanionWireMessage => msg.type === 'request-sync');

    const pane = await openClient(
      `${bootstrap.wsUrl}&token=${bootstrap.sessionToken}`,
    );
    await pane.nextMessage((msg): msg is TabListMessage => msg.type === 'tab-list');

    ext.send(makeSnapshot(101));
    ext.send(makeTick(101, { timeMs: 1_200, paused: false }));
    await pane.nextMessage(
      (msg): msg is PlaybackTickMessage =>
        msg.type === 'playback-tick' && msg.tabId === 101,
    );

    let simulatedTimeMs = 1_200;
    let simulatedPaused = false;
    ext.ws.on('message', (data) => {
      const raw: unknown = JSON.parse(rawDataToText(data));
      const parsed = parseCompanionWireMessage(raw);
      if (parsed?.type !== 'companion-command') return;
      expect(parsed.targetTabId).toBe(101);
      if (parsed.action === 'toggle-play') {
        simulatedPaused = !simulatedPaused;
      } else if (parsed.action === 'seek-relative') {
        simulatedTimeMs = Math.max(0, simulatedTimeMs + parsed.deltaMs);
      } else if (parsed.action === 'seek-to') {
        simulatedTimeMs = parsed.timeMs;
      }
      ext.send({
        version: COMPANION_PROTOCOL_VERSION,
        type: 'command-ack',
        cmdId: parsed.cmdId,
        ok: true,
        appliedTimeMs: simulatedTimeMs,
        paused: simulatedPaused,
        handledAtEpochMs: Date.now(),
      });
    });

    const rtts: number[] = [];
    let okCount = 0;

    for (let i = 0; i < 50; i += 1) {
      const cmdId = `cmd-${i}`;
      const mod = i % 3;
      const command: CompanionCommandMessage =
        mod === 0
          ? {
              version: COMPANION_PROTOCOL_VERSION,
              type: 'companion-command',
              cmdId,
              action: 'toggle-play',
            }
          : mod === 1
            ? {
                version: COMPANION_PROTOCOL_VERSION,
                type: 'companion-command',
                cmdId,
                action: 'seek-relative',
                deltaMs: 5_000,
              }
            : {
                version: COMPANION_PROTOCOL_VERSION,
                type: 'companion-command',
                cmdId,
                action: 'seek-to',
                timeMs: i * 1_000,
              };

      const start = performance.now();
      pane.send({ ...command, ...target(101) });
      const ack = await pane.nextMessage(
        (msg): msg is CommandAckMessage =>
          msg.type === 'command-ack' && msg.cmdId === cmdId,
      );
      const elapsed = performance.now() - start;
      rtts.push(elapsed);
      if (ack.ok) okCount += 1;
    }

    const p95 = percentile(rtts, 95);
    expect(okCount).toBe(50);
    expect(p95).toBeLessThan(100);
  });

  it('handles command failures cleanly for disconnected extension, no active tab, and command timeout', async () => {
    const { hub, wsBaseUrl } = await startHub({ commandTimeoutMs: 60 });
    const bootstrap = hub.getBootstrapPayload();
    const pane = await openClient(
      `${bootstrap.wsUrl}&token=${bootstrap.sessionToken}`,
    );
    await pane.nextMessage((msg): msg is TabListMessage => msg.type === 'tab-list');

    pane.send({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'companion-command',
      cmdId: 'cmd-no-ext',
      action: 'toggle-play',
    });
    const noExtAck = await pane.nextMessage(
      (msg): msg is CommandAckMessage =>
        msg.type === 'command-ack' && msg.cmdId === 'cmd-no-ext',
    );
    expect(noExtAck.ok).toBe(false);
    expect(noExtAck.error).toBe('extension-disconnected');

    const ext = await openClient(`${wsBaseUrl}?role=extension`, {
      Origin: VALID_EXTENSION_ORIGIN,
    });
    await ext.nextMessage((msg): msg is CompanionWireMessage => msg.type === 'request-sync');

    pane.send({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'companion-command',
      cmdId: 'cmd-no-tab',
      action: 'toggle-play',
    });
    const noTabAck = await pane.nextMessage(
      (msg): msg is CommandAckMessage =>
        msg.type === 'command-ack' && msg.cmdId === 'cmd-no-tab',
    );
    expect(noTabAck.ok).toBe(false);
    expect(noTabAck.error).toBe('no-active-tab');

    ext.send(makeSnapshot(5));
    await pane.nextMessage(
      (msg): msg is SessionSnapshotMessage =>
        msg.type === 'session-snapshot' && msg.tabId === 5,
    );

    pane.send({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'companion-command',
      cmdId: 'cmd-timeout',
      ...target(5),
      action: 'toggle-play',
    });
    const timeoutAck = await pane.nextMessage(
      (msg): msg is CommandAckMessage =>
        msg.type === 'command-ack' && msg.cmdId === 'cmd-timeout',
    );
    expect(timeoutAck.ok).toBe(false);
    expect(timeoutAck.error).toBe('command-timeout');

    ext.send({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'command-ack',
      cmdId: 'cmd-timeout',
      ok: true,
      handledAtEpochMs: Date.now(),
    });
    ext.send(makeTick(5, {
      generation: {
        contentGeneration: 0,
        selectionGeneration: 0,
        clockGeneration: 0,
      },
    }));
    ext.send(makeTick(999));
    ext.send({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'ping',
      sentAtEpochMs: 42,
    });
    await ext.nextMessage(
      (msg): msg is Extract<CompanionWireMessage, { type: 'pong' }> =>
        msg.type === 'pong' && msg.sentAtEpochMs === 42,
    );
    expect(hub.getDiagnostics()).toMatchObject({
      trackedTabs: 1,
      pendingCommands: 0,
      droppedStaleMessages: 3,
    });
    expect(hub.getBootstrapPayload().activeTick).toBeNull();
  });

  it('V6: recovers after hub restart on the same port with rotated sessionToken in < 3000ms', async () => {
    const first = await startHub();
    const fixedPort = first.port;
    const firstBootstrap = first.hub.getBootstrapPayload();

    const ext1 = await openClient(`${first.wsBaseUrl}?role=extension`, {
      Origin: VALID_EXTENSION_ORIGIN,
    });
    await ext1.nextMessage((msg): msg is CompanionWireMessage => msg.type === 'request-sync');

    const pane1 = await openClient(
      `${firstBootstrap.wsUrl}&token=${firstBootstrap.sessionToken}`,
    );
    await pane1.nextMessage((msg): msg is TabListMessage => msg.type === 'tab-list');

    const snapshot = makeSnapshot(77, { title: 'Severance S02E01' });
    const tick = makeTick(77, { timeMs: 4_500, paused: false });
    ext1.send(snapshot);
    ext1.send(tick);
    await pane1.nextMessage(
      (msg): msg is PlaybackTickMessage =>
        msg.type === 'playback-tick' && msg.tabId === 77,
    );

    const restartStartMs = performance.now();
    await first.hub.stop();

    const second = await startHub({ port: fixedPort, bindRetries: 5 });
    expect(second.port).toBe(fixedPort);
    const secondBootstrap = second.hub.getBootstrapPayload();
    expect(secondBootstrap.sessionToken).not.toBe(firstBootstrap.sessionToken);
    expect(secondBootstrap.sessionToken).toMatch(/^[0-9a-f]{64}$/);

    const staleTokenStatus = await expectUpgradeStatus(
      `${secondBootstrap.wsUrl}&token=${firstBootstrap.sessionToken}`,
    );
    expect(staleTokenStatus).toBe(403);

    const ext2 = await openClient(`${second.wsBaseUrl}?role=extension`, {
      Origin: VALID_EXTENSION_ORIGIN,
    });
    const requestSync = await ext2.nextMessage(
      (msg): msg is Extract<CompanionWireMessage, { type: 'request-sync' }> =>
        msg.type === 'request-sync',
    );
    expect(requestSync.type).toBe('request-sync');
    ext2.send(snapshot);
    ext2.send(tick);

    const pane2 = await openClient(
      `${secondBootstrap.wsUrl}&token=${secondBootstrap.sessionToken}`,
    );
    const replayedSnapshot = await pane2.nextMessage(
      (msg): msg is SessionSnapshotMessage =>
        msg.type === 'session-snapshot' && msg.tabId === 77,
    );
    const replayedTick = await pane2.nextMessage(
      (msg): msg is PlaybackTickMessage =>
        msg.type === 'playback-tick' && msg.tabId === 77,
    );
    const recoveryMs = performance.now() - restartStartMs;

    expect(replayedSnapshot.title).toBe('Severance S02E01');
    expect(replayedTick.timeMs).toBe(4_500);
    expect(recoveryMs).toBeLessThan(3_000);
  });

  it.each([false, true])('reclaims a pinned route after worker disconnect (collision: %s)', async (collision) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { hub, wsBaseUrl } = await startHub();
      const { wsUrl, sessionToken } = hub.getBootstrapPayload();
      const pane = await openClient(`${wsUrl}&token=${sessionToken}`);
      const connect = async () => {
        const client = await openClient(`${wsBaseUrl}?role=extension`, { Origin: VALID_EXTENSION_ORIGIN });
        await client.nextMessage((msg): msg is CompanionWireMessage => msg.type === 'request-sync');
        return client;
      };
      if (collision) {
        const other = await connect();
        other.send(makeSnapshot(42, { title: 'Other browser' }));
        await pane.nextMessage((msg): msg is CompanionWireMessage => msg.type === 'tab-list' && msg.tabs.length === 1);
      }
      const worker = await connect();
      worker.send(makeSnapshot(42, { browserSessionId: 'session A' }));
      const list = await pane.nextMessage(
        (msg): msg is TabListMessage => msg.type === 'tab-list' && msg.tabs.length === (collision ? 2 : 1),
      );
      const route = list.tabs.find((tab) => tab.title === 'Show 42')?.tabId;
      expect(route).toBe(collision ? Number.MAX_SAFE_INTEGER : 42);
      if (route === undefined) throw new Error('Missing route');

      pane.send({ version: COMPANION_PROTOCOL_VERSION, type: 'companion-command', cmdId: 'pin', action: 'pin-tab', tabId: route });
      await pane.nextMessage((msg): msg is CompanionWireMessage => msg.type === 'command-ack' && msg.cmdId === 'pin' && msg.ok);
      await worker.close();
      await vi.waitFor(() => expect(hub.getDiagnostics().extensionConnections).toBe(collision ? 1 : 0));

      const restarted = await connect();
      restarted.send(makeSnapshot(42, { browserSessionId: 'session A', browserPinned: true, topLang: 'ja' }));
      restarted.send({ version: COMPANION_PROTOCOL_VERSION, type: 'ping', sentAtEpochMs: 1 });
      await restarted.nextMessage((msg): msg is CompanionWireMessage => msg.type === 'pong');
      expect(hub.getBootstrapPayload()).toMatchObject({
        activeSnapshot: { topLang: 'ja' },
        tabList: { activeTabId: route, pinnedTabId: route, tabs: list.tabs },
      });

      pane.send({ version: COMPANION_PROTOCOL_VERSION, type: 'companion-command', cmdId: 'resumed', action: 'toggle-play', ...target(route, 42) });
      const command = await restarted.nextMessage((msg): msg is CompanionWireMessage => msg.type === 'companion-command');
      expect(command).toMatchObject({ cmdId: 'resumed', targetTabId: 42 });
      restarted.send({
        version: COMPANION_PROTOCOL_VERSION, type: 'command-ack', cmdId: 'resumed', ok: true, handledAtEpochMs: Date.now(),
      });
      await pane.nextMessage((msg): msg is CompanionWireMessage => msg.type === 'command-ack' && msg.cmdId === 'resumed' && msg.ok);

      const broadcast = vi.fn((data: RawData) => JSON.parse(rawDataToText(data)).type);
      pane.ws.on('message', broadcast);
      await vi.advanceTimersByTimeAsync(5_000);
      pane.send({ version: COMPANION_PROTOCOL_VERSION, type: 'ping', sentAtEpochMs: 2 });
      await pane.nextMessage((msg): msg is CompanionWireMessage => msg.type === 'pong');
      expect(hub.getBootstrapPayload().tabList).toMatchObject({
        activeTabId: route, pinnedTabId: route, tabs: list.tabs,
      });
      expect(broadcast.mock.results.map(({ value }) => value)).toEqual(['pong']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('handles pin-tab locally, switches active snapshot, and focuses the owning extension peer', async () => {
    const focusSpy = vi.fn(async (_request?: BrowserFocusRequest) => undefined);
    const { hub, port, wsBaseUrl } = await startHub({ focusBrowserApp: focusSpy });
    const bootstrap = hub.getBootstrapPayload();

    const ext = await openClient(`${wsBaseUrl}?role=extension`, {
      Origin: VALID_EXTENSION_ORIGIN,
    });
    await ext.nextMessage((msg): msg is CompanionWireMessage => msg.type === 'request-sync');

    const pane = await openClient(
      `${bootstrap.wsUrl}&token=${bootstrap.sessionToken}`,
    );
    await pane.nextMessage((msg): msg is TabListMessage => msg.type === 'tab-list');

    const extReceivedCommands: CompanionCommandMessage[] = [];
    ext.ws.on('message', (data) => {
      const raw: unknown = JSON.parse(rawDataToText(data));
      const parsed = parseCompanionWireMessage(raw);
      if (parsed?.type !== 'companion-command') return;
      extReceivedCommands.push(parsed);
      if (parsed.action === 'focus-tab') {
        ext.send({
          version: COMPANION_PROTOCOL_VERSION,
          type: 'command-ack',
          cmdId: parsed.cmdId,
          ok: true,
          browserHint: 'tabbit',
          handledAtEpochMs: Date.now(),
        });
      }
    });

    ext.send(makeSnapshot(10, { siteId: 'netflix', title: 'Netflix Ep' }));
    ext.send(makeTick(10, { timeMs: 2_000, paused: false }));
    await pane.nextMessage(
      (msg): msg is PlaybackTickMessage =>
        msg.type === 'playback-tick' && msg.tabId === 10,
    );

    ext.send(makeSnapshot(20, { siteId: 'youtube', title: 'YouTube Talk' }));
    ext.send(makeTick(20, { timeMs: 3_000, paused: false }));
    await pane.nextMessage(
      (msg): msg is PlaybackTickMessage =>
        msg.type === 'playback-tick' && msg.tabId === 20,
    );

    pane.clearQueue();
    pane.send({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'companion-command',
      cmdId: 'pin-10',
      action: 'pin-tab',
      tabId: 10,
    });
    const pinnedTabList = await pane.nextMessage(
      (msg): msg is TabListMessage =>
        msg.type === 'tab-list' && msg.pinnedTabId === 10,
    );
    expect(pinnedTabList.activeTabId).toBe(10);

    const switchedSnapshot = await pane.nextMessage(
      (msg): msg is SessionSnapshotMessage =>
        msg.type === 'session-snapshot' && msg.tabId === 10,
    );
    expect(switchedSnapshot.title).toBe('Netflix Ep');

    const switchedTick = await pane.nextMessage(
      (msg): msg is PlaybackTickMessage =>
        msg.type === 'playback-tick' && msg.tabId === 10,
    );
    expect(switchedTick.timeMs).toBe(2_000);

    const pinAck = await pane.nextMessage(
      (msg): msg is CommandAckMessage =>
        msg.type === 'command-ack' && msg.cmdId === 'pin-10',
    );
    expect(pinAck.ok).toBe(true);
    expect(extReceivedCommands).toHaveLength(0);

    pane.send({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'companion-command',
      cmdId: 'pin-missing',
      action: 'pin-tab',
      tabId: 999,
    });
    const unknownPinAck = await pane.nextMessage(
      (msg): msg is CommandAckMessage =>
        msg.type === 'command-ack' && msg.cmdId === 'pin-missing',
    );
    expect(unknownPinAck.ok).toBe(false);
    expect(unknownPinAck.error).toBe('unknown-tab');

    pane.send({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'companion-command',
      cmdId: 'focus-10',
      action: 'focus-tab',
      tabId: 10,
    });
    const focusAck = await pane.nextMessage(
      (msg): msg is CommandAckMessage =>
        msg.type === 'command-ack' && msg.cmdId === 'focus-10',
    );
    expect(focusAck.ok).toBe(true);
    expect(focusAck.browserHint).toBe('tabbit');
    expect(extReceivedCommands).toHaveLength(1);
    expect(extReceivedCommands[0]).toMatchObject({
      cmdId: 'focus-10',
      action: 'focus-tab',
      targetTabId: 10,
    });
    expect(focusSpy).toHaveBeenCalledTimes(1);
    expect(ext.peerPort).toEqual(expect.any(Number));
    expect(focusSpy).toHaveBeenCalledWith({
      browserHint: 'tabbit',
      peerPort: ext.peerPort,
      hubPort: port,
    });

    pane.clearQueue();
    ext.send({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'tab-closed',
      tabId: 10,
    });
    const afterCloseList = await pane.nextMessage(
      (msg): msg is TabListMessage =>
        msg.type === 'tab-list' &&
        msg.tabs.length === 1 &&
        msg.tabs[0].tabId === 20,
    );
    expect(afterCloseList.activeTabId).toBe(20);
    expect(afterCloseList.pinnedTabId).toBeNull();

    const fallbackSnapshot = await pane.nextMessage(
      (msg): msg is SessionSnapshotMessage =>
        msg.type === 'session-snapshot' && msg.tabId === 20,
    );
    expect(fallbackSnapshot.title).toBe('YouTube Talk');

    pane.send({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'ping',
      sentAtEpochMs: 9999,
    });
    const panePong = await pane.nextMessage(
      (msg): msg is Extract<CompanionWireMessage, { type: 'pong' }> =>
        msg.type === 'pong',
    );
    expect(panePong.sentAtEpochMs).toBe(9999);
  });

  it.each([new Error('OS focus unavailable'), 'OS focus unavailable'])(
    'reports an OS focus failure to the pane (%s)',
    async (error) => {
      const focusBrowserApp = vi.fn(async () => { throw error; });
      const { hub, wsBaseUrl } = await startHub({
        focusBrowserApp,
        now: () => 1234,
      });
      const bootstrap = hub.getBootstrapPayload();
      const ext = await openClient(`${wsBaseUrl}?role=extension`, {
        Origin: VALID_EXTENSION_ORIGIN,
      });
      const pane = await openClient(`${bootstrap.wsUrl}&token=${bootstrap.sessionToken}`);
      ext.send(makeSnapshot(10));
      await pane.nextMessage(
        (msg): msg is SessionSnapshotMessage => msg.type === 'session-snapshot',
      );
      pane.send({
        version: COMPANION_PROTOCOL_VERSION,
        type: 'companion-command',
        cmdId: 'focus-failure',
        action: 'focus-tab',
        tabId: 10,
      });
      const command = await ext.nextMessage(
        (msg): msg is CompanionCommandMessage => msg.type === 'companion-command',
      );
      ext.send({
        version: COMPANION_PROTOCOL_VERSION,
        type: 'command-ack',
        cmdId: command.cmdId,
        ok: true,
        handledAtEpochMs: 1000,
        browserHint: 'chrome',
      });
      expect(await pane.nextMessage(
        (msg): msg is CommandAckMessage => msg.type === 'command-ack',
      )).toEqual({
        version: COMPANION_PROTOCOL_VERSION,
        type: 'command-ack',
        cmdId: command.cmdId,
        ok: false,
        handledAtEpochMs: 1234,
        error: 'browser-focus-failed: OS focus unavailable',
      });
      expect(hub.getDiagnostics().pendingCommands).toBe(0);
    },
  );

  it('exposes MCP App tools, aux_pane metadata, dynamic CSP connectDomains, and confines bootstrap details to the app-only tool', async () => {
    const { hub, port, wsBaseUrl } = await startHub();
    const ext = await openClient(`${wsBaseUrl}?role=extension`, {
      Origin: VALID_EXTENSION_ORIGIN,
    });
    await ext.nextMessage((msg): msg is CompanionWireMessage => msg.type === 'request-sync');
    ext.send(makeSnapshot(33, { title: 'Andor S02E03' }));
    ext.send(makeTick(33, { timeMs: 6_200, paused: false }));
    ext.send({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'ping',
      sentAtEpochMs: 1234,
    });
    const pong = await ext.nextMessage(
      (msg): msg is Extract<CompanionWireMessage, { type: 'pong' }> =>
        msg.type === 'pong',
    );
    expect(pong.sentAtEpochMs).toBe(1234);

    const paneHtml = '<!doctype html><html><body><div id="app"></div></body></html>';
    const mcpServer = createCompanionMcpServer({
      hub,
      loadPaneHtml: async () => paneHtml,
    });
    const mcpClient = new Client({
      name: 'duetsub-test-client',
      version: '0.0.1',
    });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();

    closers.push(async () => {
      await mcpClient.close();
      await mcpServer.close();
    });

    await mcpServer.connect(serverTransport);
    await mcpClient.connect(clientTransport);

    const { tools } = await mcpClient.listTools();
    const openTool = tools.find((tool) => tool.name === 'open_duetsub_pane');
    expect(openTool).toBeDefined();
    expect(openTool?._meta).toMatchObject({
      ui: { resourceUri: PANE_RESOURCE_URI },
      'com.google.antigravity/ui': {
        entrypoints: [{ type: 'aux_pane', title: 'DuetSub' }],
      },
    });

    const bootstrapTool = tools.find(
      (tool) => tool.name === 'duetsub_bootstrap',
    );
    expect(bootstrapTool).toBeDefined();
    expect(bootstrapTool?._meta).toMatchObject({
      ui: { visibility: ['app'] },
    });

    const { resources } = await mcpClient.listResources();
    const paneResource = resources.find((r) => r.uri === PANE_RESOURCE_URI);
    expect(paneResource?.mimeType).toBe('text/html;profile=mcp-app');

    const resource = await mcpClient.readResource({ uri: PANE_RESOURCE_URI });
    expect(resource.contents).toHaveLength(1);
    const contentItem = resource.contents[0];
    expect(contentItem.mimeType).toBe('text/html;profile=mcp-app');
    expect('text' in contentItem ? contentItem.text : '').toBe(paneHtml);
    expect(contentItem._meta).toMatchObject({
      ui: {
        prefersBorder: false,
        csp: {
          connectDomains: [
            `ws://127.0.0.1:${port}`,
            `http://127.0.0.1:${port}`,
          ],
        },
      },
    });

    const openResult = await mcpClient.callTool({
      name: 'open_duetsub_pane',
      arguments: {},
    });
    const sessionToken = hub.getBootstrapPayload().sessionToken;
    expect(sessionToken).toMatch(/^[0-9a-f]{64}$/);
    expect(Object.keys(openResult.structuredContent ?? {}).sort()).toEqual([
      'activeTabId', 'port', 'tabCount',
    ]);
    expect(openResult.structuredContent).toEqual({ port, tabCount: 1, activeTabId: 33 });
    expect(JSON.stringify(openResult.structuredContent).includes(sessionToken)).toBe(false);

    const openContentText = JSON.stringify(openResult.content);
    expect(openContentText).toContain('Andor S02E03');
    expect(openContentText.includes(sessionToken)).toBe(false);
    expect(openContentText).not.toContain('Hello world');

    const bootstrapResult = await mcpClient.callTool({
      name: 'duetsub_bootstrap',
      arguments: {},
    });
    expect(bootstrapResult.structuredContent).toEqual(hub.getBootstrapPayload());
    expect(parsePaneBootstrapPayload(openResult.structuredContent)).toBeUndefined();
    expect(parsePaneBootstrapPayload(bootstrapResult.structuredContent)).toEqual(hub.getBootstrapPayload());
    expect(JSON.stringify(bootstrapResult.content)).not.toContain(sessionToken);
  });

  it('arms one-shot 15s auto-return to host app on prompt-pip and respects expiry and error isolation', async () => {
    let nowMs = 100_000;
    const focusBrowserApp = vi.fn(async () => undefined);
    let hostFocusBehavior: 'ok' | 'throw' = 'ok';
    const focusHostApp = vi.fn(async () => {
      if (hostFocusBehavior === 'throw') {
        throw new Error('host focus unavailable');
      }
    });

    const { hub, wsBaseUrl } = await startHub({
      now: () => nowMs,
      focusBrowserApp,
      focusHostApp,
    });
    const bootstrap = hub.getBootstrapPayload();
    const ext = await openClient(`${wsBaseUrl}?role=extension`, {
      Origin: VALID_EXTENSION_ORIGIN,
    });
    await ext.nextMessage((msg): msg is CompanionWireMessage => msg.type === 'request-sync');
    const pane = await openClient(`${bootstrap.wsUrl}&token=${bootstrap.sessionToken}`);
    await pane.nextMessage((msg): msg is TabListMessage => msg.type === 'tab-list');

    ext.send(makeSnapshot(11));
    ext.send(makeSnapshot(22));
    await pane.nextMessage(
      (msg): msg is SessionSnapshotMessage => msg.type === 'session-snapshot' && msg.tabId === 11,
    );

    ext.ws.on('message', (data) => {
      const parsed = parseCompanionWireMessage(JSON.parse(rawDataToText(data)));
      if (parsed?.type === 'companion-command' && parsed.action === 'prompt-pip') {
        ext.send({
          version: COMPANION_PROTOCOL_VERSION,
          type: 'command-ack',
          cmdId: parsed.cmdId,
          ok: true,
          browserHint: 'chrome',
          handledAtEpochMs: nowMs,
        });
      }
    });

    pane.send({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'companion-command',
      cmdId: 'pip-1',
      ...target(11),
      action: 'prompt-pip',
    });
    const ack1 = await pane.nextMessage(
      (msg): msg is CommandAckMessage => msg.type === 'command-ack' && msg.cmdId === 'pip-1',
    );
    expect(ack1.ok).toBe(true);
    expect(focusBrowserApp).toHaveBeenCalledTimes(1);

    // Other tab or pip.active=false must not trigger host focus.
    ext.send(makeTick(22, { pip: { active: true, aspectRatio: 16 / 9 } }));
    ext.send(makeTick(11, { timeMs: 1_600, pip: { active: false } }));
    await pane.nextMessage(
      (msg): msg is PlaybackTickMessage => msg.type === 'playback-tick' && msg.timeMs === 1_600,
    );
    expect(focusHostApp).not.toHaveBeenCalled();

    // Matching tab with pip.active=true before 15s triggers one-shot return.
    nowMs += 5_000;
    ext.send(makeTick(11, { timeMs: 1_700, pip: { active: true, aspectRatio: 16 / 9 } }));
    await vi.waitFor(() => expect(focusHostApp).toHaveBeenCalledTimes(1));

    // Subsequent tick must not trigger again (one-shot consumed).
    nowMs += 1_000;
    ext.send(makeTick(11, { timeMs: 1_800, pip: { active: true, aspectRatio: 16 / 9 } }));
    await pane.nextMessage(
      (msg): msg is PlaybackTickMessage => msg.type === 'playback-tick' && msg.timeMs === 1_800,
    );
    expect(focusHostApp).toHaveBeenCalledTimes(1);

    // Expiry after 15s must not trigger focusHostApp.
    pane.send({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'companion-command',
      cmdId: 'pip-expired',
      ...target(11),
      action: 'prompt-pip',
    });
    await pane.nextMessage(
      (msg): msg is CommandAckMessage => msg.type === 'command-ack' && msg.cmdId === 'pip-expired',
    );
    nowMs += 15_000;
    ext.send(makeTick(11, { timeMs: 1_900, pip: { active: true } }));
    await pane.nextMessage(
      (msg): msg is PlaybackTickMessage => msg.type === 'playback-tick' && msg.timeMs === 1_900,
    );
    expect(focusHostApp).toHaveBeenCalledTimes(1);

    // focusHostApp rejection must be caught cleanly without crashing Hub.
    hostFocusBehavior = 'throw';
    pane.send({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'companion-command',
      cmdId: 'pip-throw',
      ...target(11),
      action: 'prompt-pip',
    });
    await pane.nextMessage(
      (msg): msg is CommandAckMessage => msg.type === 'command-ack' && msg.cmdId === 'pip-throw',
    );
    nowMs += 1_000;
    ext.send(makeTick(11, { timeMs: 2_000, pip: { active: true } }));
    await vi.waitFor(() => expect(focusHostApp).toHaveBeenCalledTimes(2));

    ext.send({ version: COMPANION_PROTOCOL_VERSION, type: 'ping', sentAtEpochMs: 999 });
    await ext.nextMessage((msg): msg is CompanionWireMessage => msg.type === 'pong');
  });

  it('delays host focus return by pipReturnDelayMs and cancels pending timer on stop', async () => {
    const focusBrowserApp = vi.fn(async () => undefined);
    const focusHostApp = vi.fn(async () => undefined);
    const { hub, wsBaseUrl } = await startHub({
      focusBrowserApp,
      focusHostApp,
      pipReturnDelayMs: 60,
    });
    const bootstrap = hub.getBootstrapPayload();
    const ext = await openClient(`${wsBaseUrl}?role=extension`, {
      Origin: VALID_EXTENSION_ORIGIN,
    });
    await ext.nextMessage((msg): msg is CompanionWireMessage => msg.type === 'request-sync');
    const pane = await openClient(`${bootstrap.wsUrl}&token=${bootstrap.sessionToken}`);
    await pane.nextMessage((msg): msg is TabListMessage => msg.type === 'tab-list');

    ext.send(makeSnapshot(11));
    await pane.nextMessage(
      (msg): msg is SessionSnapshotMessage => msg.type === 'session-snapshot' && msg.tabId === 11,
    );
    ext.ws.on('message', (data) => {
      const parsed = parseCompanionWireMessage(JSON.parse(rawDataToText(data)));
      if (parsed?.type === 'companion-command' && parsed.action === 'prompt-pip') {
        ext.send({
          version: COMPANION_PROTOCOL_VERSION,
          type: 'command-ack',
          cmdId: parsed.cmdId,
          ok: true,
          browserHint: 'chrome',
          handledAtEpochMs: Date.now(),
        });
      }
    });

    pane.send({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'companion-command',
      cmdId: 'pip-delay-1',
      ...target(11),
      action: 'prompt-pip',
    });
    await pane.nextMessage(
      (msg): msg is CommandAckMessage => msg.type === 'command-ack' && msg.cmdId === 'pip-delay-1',
    );
    ext.send(makeTick(11, { timeMs: 1_700, pip: { active: true, aspectRatio: 16 / 9 } }));
    await pane.nextMessage(
      (msg): msg is PlaybackTickMessage => msg.type === 'playback-tick' && msg.timeMs === 1_700,
    );

    // Must not fire immediately before Chrome finishes opening its native PiP window.
    expect(focusHostApp).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(focusHostApp).toHaveBeenCalledTimes(1));
  });

  it('fans out pane-layout and overlay-control without self-echo, replays state to new panes, and broadcasts browserPid', async () => {
    const resolvePeerPid = vi.fn(async () => 4242);
    const { hub, wsBaseUrl } = await startHub({ resolvePeerPid });
    const bootstrap = hub.getBootstrapPayload();

    const paneA = await openClient(`${bootstrap.wsUrl}&token=${bootstrap.sessionToken}`);
    await paneA.nextMessage((msg): msg is TabListMessage => msg.type === 'tab-list');

    const paneB = await openClient(`${bootstrap.wsUrl}&token=${bootstrap.sessionToken}`);
    await paneB.nextMessage((msg): msg is TabListMessage => msg.type === 'tab-list');

    const ext = await openClient(`${wsBaseUrl}?role=extension`, {
      Origin: VALID_EXTENSION_ORIGIN,
    });
    await ext.nextMessage((msg): msg is CompanionWireMessage => msg.type === 'request-sync');
    ext.send(makeSnapshot(10));

    const pidMsgA = await paneA.nextMessage(
      (msg): msg is OverlayControlMessage =>
        msg.type === 'overlay-control' && msg.browserPid === 4242,
    );
    const pidMsgB = await paneB.nextMessage(
      (msg): msg is OverlayControlMessage =>
        msg.type === 'overlay-control' && msg.browserPid === 4242,
    );
    expect(pidMsgA.browserPid).toBe(4242);
    expect(pidMsgB.browserPid).toBe(4242);

    const layout: PaneLayoutMessage = {
      version: COMPANION_PROTOCOL_VERSION,
      type: 'pane-layout',
      dockSlotVisible: true,
      dockEnabled: true,
      paneWidth: 340,
      slotTopOffset: 62,
      slotInsetX: 8,
    };
    paneA.send(layout);
    expect(
      await paneB.nextMessage((msg): msg is PaneLayoutMessage => msg.type === 'pane-layout'),
    ).toEqual(layout);

    // Send transient toggleVisible + persistent dockStatus/overlayVisible from paneB.
    paneB.send({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'overlay-control',
      toggleVisible: true,
      dockStatus: 'docked',
      overlayVisible: true,
      dockEnabled: true,
    });
    expect(
      await paneA.nextMessage(
        (msg): msg is OverlayControlMessage =>
          msg.type === 'overlay-control' && msg.dockStatus === 'docked',
      ),
    ).toEqual({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'overlay-control',
      toggleVisible: true,
      dockStatus: 'docked',
      overlayVisible: true,
      dockEnabled: true,
    });

    // Verify no self-echo back to paneA for pane-layout or paneB for overlay-control.
    paneA.send({ version: COMPANION_PROTOCOL_VERSION, type: 'ping', sentAtEpochMs: 1 });
    await paneA.nextMessage((msg): msg is CompanionWireMessage => msg.type === 'pong');
    await expect(
      paneA.nextMessage((msg): msg is PaneLayoutMessage => msg.type === 'pane-layout', 40),
    ).rejects.toThrow(/Timed out/);

    paneB.send({ version: COMPANION_PROTOCOL_VERSION, type: 'ping', sentAtEpochMs: 2 });
    await paneB.nextMessage((msg): msg is CompanionWireMessage => msg.type === 'pong');
    await expect(
      paneB.nextMessage(
        (msg): msg is OverlayControlMessage =>
          msg.type === 'overlay-control' && msg.dockStatus === 'docked',
        40,
      ),
    ).rejects.toThrow(/Timed out/);

    // New paneC receives replayed pane-layout and merged persistent overlay-control + browserPid (no transient toggleVisible).
    const paneC = await openClient(`${bootstrap.wsUrl}&token=${bootstrap.sessionToken}`);
    expect(
      await paneC.nextMessage((msg): msg is PaneLayoutMessage => msg.type === 'pane-layout'),
    ).toEqual(layout);
    expect(
      await paneC.nextMessage((msg): msg is OverlayControlMessage => msg.type === 'overlay-control'),
    ).toEqual({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'overlay-control',
      dockStatus: 'docked',
      overlayVisible: true,
      dockEnabled: true,
      browserPid: 4242,
    });

    // When the pane that owns the dock slot disconnects, remaining panes (e.g. overlay) get dockSlotVisible: false.
    paneA.close();
    const hiddenLayout = await paneB.nextMessage(
      (msg): msg is PaneLayoutMessage => msg.type === 'pane-layout',
    );
    expect(hiddenLayout.dockSlotVisible).toBe(false);
  });

  it('auto-launches the native overlay helper on demand when missing and skips while connected', async () => {
    let clockMs = 10_000;
    const launches: Array<{ showPanel: boolean }> = [];
    const { hub } = await startHub({
      now: () => clockMs,
      overlayLaunchCooldownMs: 5_000,
      ensureOverlayApp: (opts) => {
        launches.push(opts);
      },
    });
    const bootstrap = hub.getBootstrapPayload();

    const pane = await openClient(`${bootstrap.wsUrl}&token=${bootstrap.sessionToken}`);
    await pane.nextMessage((msg): msg is TabListMessage => msg.type === 'tab-list');

    // Dock slot becomes visible while no overlay helper is connected -> launches silently (--hidden).
    pane.send({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'pane-layout',
      dockSlotVisible: true,
      dockEnabled: true,
      paneWidth: 360,
      slotTopOffset: 60,
      slotInsetX: 8,
    });
    await vi.waitFor(() => expect(launches).toEqual([{ showPanel: false }]));

    // Within cooldown, another explicit request does not spam launches.
    pane.send({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'overlay-control',
      overlayVisible: true,
    });
    pane.send({ version: COMPANION_PROTOCOL_VERSION, type: 'ping', sentAtEpochMs: 1 });
    await pane.nextMessage((msg): msg is CompanionWireMessage => msg.type === 'pong');
    expect(launches).toHaveLength(1);

    // After cooldown expires, explicit overlayVisible: true launches with showPanel: true.
    clockMs += 6_000;
    pane.send({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'overlay-control',
      overlayVisible: true,
    });
    await vi.waitFor(() =>
      expect(launches).toEqual([{ showPanel: false }, { showPanel: true }]),
    );

    // Once overlay connects and reports dockStatus, further requests do not re-launch it.
    const overlay = await openClient(`${bootstrap.wsUrl}&token=${bootstrap.sessionToken}`);
    await overlay.nextMessage((msg): msg is TabListMessage => msg.type === 'tab-list');
    overlay.send({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'overlay-control',
      dockStatus: 'docked',
      overlayVisible: true,
    });
    await pane.nextMessage(
      (msg): msg is OverlayControlMessage =>
        msg.type === 'overlay-control' && msg.dockStatus === 'docked',
    );

    clockMs += 20_000;
    pane.send({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'overlay-control',
      redock: true,
    });
    pane.send({ version: COMPANION_PROTOCOL_VERSION, type: 'ping', sentAtEpochMs: 2 });
    await pane.nextMessage((msg): msg is CompanionWireMessage => msg.type === 'pong');
    expect(launches).toHaveLength(2);
  });

  it('auto-launches the native overlay helper silently when browser enters PiP directly', async () => {
    const launches: Array<{ showPanel: boolean }> = [];
    const { wsBaseUrl } = await startHub({
      ensureOverlayApp: (opts) => {
        launches.push(opts);
      },
    });
    const ext = await openClient(`${wsBaseUrl}?role=extension`, {
      Origin: VALID_EXTENSION_ORIGIN,
    });
    await ext.nextMessage((msg): msg is CompanionWireMessage => msg.type === 'request-sync');
    ext.send(makeSnapshot(21));
    ext.send(makeTick(21, { timeMs: 1_000, pip: { active: true, aspectRatio: 16 / 9 } }));

    await vi.waitFor(() => expect(launches).toEqual([{ showPanel: false }]));
  });

  it('persists displayMode and locked in overlay-control and replays them to late-joining panes', async () => {
    const { hub } = await startHub();
    const bootstrap = hub.getBootstrapPayload();

    const paneA = await openClient(`${bootstrap.wsUrl}&token=${bootstrap.sessionToken}`);
    await paneA.nextMessage((msg): msg is TabListMessage => msg.type === 'tab-list');

    const paneB = await openClient(`${bootstrap.wsUrl}&token=${bootstrap.sessionToken}`);
    await paneB.nextMessage((msg): msg is TabListMessage => msg.type === 'tab-list');

    paneA.send({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'overlay-control',
      visible: true,
      toggleVisible: true,
      overlayVisible: true,
      dockEnabled: true,
      displayMode: 'top-only',
      locked: true,
    });

    expect(
      await paneB.nextMessage(
        (msg): msg is OverlayControlMessage => msg.type === 'overlay-control',
      ),
    ).toMatchObject({
      overlayVisible: true,
      dockEnabled: true,
      displayMode: 'top-only',
      locked: true,
    });

    const paneC = await openClient(`${bootstrap.wsUrl}&token=${bootstrap.sessionToken}`);
    await paneC.nextMessage((msg): msg is TabListMessage => msg.type === 'tab-list');
    expect(
      await paneC.nextMessage(
        (msg): msg is OverlayControlMessage => msg.type === 'overlay-control',
      ),
    ).toEqual({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'overlay-control',
      overlayVisible: true,
      dockEnabled: true,
      displayMode: 'top-only',
      locked: true,
    });

    paneA.send({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'overlay-control',
      locked: false,
    });
    await paneB.nextMessage(
      (msg): msg is OverlayControlMessage =>
        msg.type === 'overlay-control' && msg.locked === false,
    );

    const paneD = await openClient(`${bootstrap.wsUrl}&token=${bootstrap.sessionToken}`);
    await paneD.nextMessage((msg): msg is TabListMessage => msg.type === 'tab-list');
    expect(
      await paneD.nextMessage(
        (msg): msg is OverlayControlMessage => msg.type === 'overlay-control',
      ),
    ).toEqual({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'overlay-control',
      overlayVisible: true,
      dockEnabled: true,
      displayMode: 'top-only',
      locked: false,
    });
  });

  it('exposes live primary state via getAgentHubState and routes dispatchLocalCommand and dispatchLocalOverlayControl', async () => {
    const focusSpy = vi.fn(async (_request?: BrowserFocusRequest) => undefined);
    const launches: Array<{ showPanel: boolean }> = [];
    const { hub, port, wsBaseUrl } = await startHub({
      commandTimeoutMs: 80,
      focusBrowserApp: focusSpy,
      ensureOverlayApp: (opts) => {
        launches.push(opts);
      },
    });
    const bootstrap = hub.getBootstrapPayload();

    const initialState = hub.getAgentHubState();
    expect(initialState).toMatchObject({
      port,
      role: 'primary',
      overlayConnected: false,
      activeSnapshot: null,
      activeTick: null,
      paneLayout: null,
      overlayControl: null,
    });
    expect(JSON.stringify(initialState)).not.toContain(bootstrap.sessionToken);

    const ext = await openClient(`${wsBaseUrl}?role=extension`, {
      Origin: VALID_EXTENSION_ORIGIN,
    });
    await ext.nextMessage((msg): msg is CompanionWireMessage => msg.type === 'request-sync');

    let respondToCommands = true;
    ext.ws.on('message', (data) => {
      const parsed = parseCompanionWireMessage(JSON.parse(rawDataToText(data)));
      if (parsed?.type !== 'companion-command' || !respondToCommands) return;
      ext.send({
        version: COMPANION_PROTOCOL_VERSION,
        type: 'command-ack',
        cmdId: parsed.cmdId,
        ok: true,
        appliedTimeMs: parsed.action === 'seek-to' ? parsed.timeMs : 2_000,
        browserHint: 'chrome',
        handledAtEpochMs: Date.now(),
      });
    });

    const pane = await openClient(`${bootstrap.wsUrl}&token=${bootstrap.sessionToken}`);
    await pane.nextMessage((msg): msg is TabListMessage => msg.type === 'tab-list');

    const overlay = await openClient(`${bootstrap.wsUrl}&token=${bootstrap.sessionToken}`);
    await overlay.nextMessage((msg): msg is TabListMessage => msg.type === 'tab-list');
    overlay.send({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'overlay-control',
      dockStatus: 'docked',
      overlayVisible: true,
    });
    await pane.nextMessage(
      (msg): msg is OverlayControlMessage =>
        msg.type === 'overlay-control' && msg.dockStatus === 'docked',
    );
    expect(hub.getAgentHubState().overlayConnected).toBe(true);

    hub.dispatchLocalOverlayControl({ displayMode: 'bottom-only', locked: true });
    expect(
      await pane.nextMessage(
        (msg): msg is OverlayControlMessage =>
          msg.type === 'overlay-control' && msg.displayMode === 'bottom-only',
      ),
    ).toMatchObject({ displayMode: 'bottom-only', locked: true });
    expect(hub.getAgentHubState().overlayControl).toMatchObject({
      dockStatus: 'docked',
      overlayVisible: true,
      displayMode: 'bottom-only',
      locked: true,
    });

    await overlay.close();
    await vi.waitFor(() => expect(hub.getAgentHubState().overlayConnected).toBe(false));

    hub.dispatchLocalOverlayControl({ visible: true, overlayVisible: true });
    expect(launches).toEqual([{ showPanel: true }]);

    ext.send(makeSnapshot(10, { title: 'Tab 10' }));
    ext.send(makeSnapshot(20, { title: 'Tab 20' }));
    ext.send(makeTick(20, { timeMs: 3_000, paused: false }));
    await pane.nextMessage(
      (msg): msg is PlaybackTickMessage =>
        msg.type === 'playback-tick' && msg.tabId === 20,
    );

    const pinAck = await hub.dispatchLocalCommand({ action: 'pin-tab', tabId: 10 });
    expect(pinAck.ok).toBe(true);
    expect(hub.getAgentHubState().tabList.activeTabId).toBe(10);

    const focusAck = await hub.dispatchLocalCommand({ action: 'focus-tab', tabId: 10 });
    expect(focusAck.ok).toBe(true);
    expect(focusSpy).toHaveBeenCalledTimes(1);

    const seekAck = await hub.dispatchLocalCommand({ action: 'seek-to', timeMs: 9_000 }, target(10));
    expect(seekAck).toMatchObject({ ok: true, appliedTimeMs: 9_000 });

    respondToCommands = false;
    const timeoutAck = await hub.dispatchLocalCommand({ action: 'toggle-play' }, target(10));
    expect(timeoutAck).toMatchObject({ ok: false, error: 'command-timeout' });

    const pendingBeforeStop = hub.dispatchLocalCommand({ action: 'toggle-play' }, target(10));
    await hub.stop();
    expect(await pendingBeforeStop).toMatchObject({
      ok: false,
      error: 'extension-disconnected',
    });
  });

  it('supports concurrent companion-client loopback read/write round-trips and enforces strict 127.0.0.1 validation', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'duetsub-client-'));
    const sessionFilePath = path.join(root, 'session.json');
    closers.push(() => rm(root, { recursive: true, force: true }));

    const { hub, port, wsBaseUrl } = await startHub({ sessionFilePath });
    const bootstrap = hub.getBootstrapPayload();

    const ext = await openClient(`${wsBaseUrl}?role=extension`, {
      Origin: VALID_EXTENSION_ORIGIN,
    });
    await ext.nextMessage((msg): msg is CompanionWireMessage => msg.type === 'request-sync');
    ext.send(makeSnapshot(7, { title: 'Concurrent Show' }));
    ext.send(makeTick(7, { timeMs: 4_000, paused: false }));
    ext.send({ version: COMPANION_PROTOCOL_VERSION, type: 'ping', sentAtEpochMs: 11 });
    await ext.nextMessage((msg): msg is CompanionWireMessage => msg.type === 'pong');

    ext.ws.on('message', (data) => {
      const parsed = parseCompanionWireMessage(JSON.parse(rawDataToText(data)));
      if (parsed?.type !== 'companion-command') return;
      ext.send({
        version: COMPANION_PROTOCOL_VERSION,
        type: 'command-ack',
        cmdId: parsed.cmdId,
        ok: true,
        appliedTimeMs: parsed.action === 'seek-to' ? parsed.timeMs : 4_500,
        handledAtEpochMs: Date.now(),
      });
    });

    const initial = await fetchCompanionRuntimeState({ sessionFilePath });
    expect(initial).toMatchObject({
      port,
      role: 'follower',
      overlayConnected: null,
      activeSnapshot: { tabId: 7, title: 'Concurrent Show' },
      activeTick: { tabId: 7, timeMs: 4_000 },
    });

    const results = await Promise.all([
      fetchCompanionRuntimeState({ sessionFilePath }),
      fetchCompanionRuntimeState({ credentials: bootstrap }),
      dispatchCompanionOverlayControl(
        { sessionFilePath },
        { displayMode: 'top-only', locked: true },
      ),
      dispatchCompanionCommand(
        { sessionFilePath },
        { action: 'seek-to', timeMs: 6_500, ...target(7) },
      ),
      dispatchCompanionCommand(
        { credentials: bootstrap },
        { action: 'toggle-play', ...target(7) },
      ),
      fetchCompanionRuntimeState({ sessionFilePath }),
    ]);

    expect(results[3]).toMatchObject({ ok: true, appliedTimeMs: 6_500 });
    expect(results[4]).toMatchObject({ ok: true });

    const after = await fetchCompanionRuntimeState({ sessionFilePath });
    expect(after.overlayControl).toMatchObject({
      displayMode: 'top-only',
      locked: true,
    });
    await vi.waitFor(() => expect(hub.getDiagnostics().paneConnections).toBe(0));

    for (const badWsUrl of [
      `ws://localhost:${port}/ws?role=pane`,
      `ws://evil.example:${port}/ws?role=pane`,
      `ws://user@127.0.0.1:${port}/ws?role=pane`,
      `wss://127.0.0.1:${port}/ws?role=pane`,
      `ws://127.0.0.1:${port}/other?role=pane`,
    ]) {
      await expect(
        fetchCompanionRuntimeState({
          credentials: { port, wsUrl: badWsUrl, sessionToken: bootstrap.sessionToken },
        }),
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof CompanionClientError &&
          err.code === 'HUB_UNREACHABLE' &&
          !err.message.includes(bootstrap.sessionToken),
      );
    }

    await expect(
      fetchCompanionRuntimeState({
        credentials: {
          port,
          wsUrl: bootstrap.wsUrl,
          sessionToken: 'wrong-token-value',
        },
      }),
    ).rejects.toMatchObject({ code: 'HUB_UNREACHABLE' });
  });
});

describe('macOS browser focus', () => {
  const chromeApp = '/Applications/Google Chrome.app';
  const tabbitApp = '/Applications/Tabbit Browser.app';

  it.each([
    [`${chromeApp}/Contents/Frameworks/Google Chrome Framework.framework/Versions/158.0.8127.37/Helpers/Google Chrome Helper (Aperitif).app/Contents/MacOS/Google Chrome Helper (Aperitif)`, chromeApp],
    [`${tabbitApp}/Contents/Frameworks/Tabbit Framework.framework/Helpers/Tabbit Helper.app/Contents/MacOS/Tabbit Helper`, tabbitApp],
    [`${tabbitApp}/Contents/MacOS/Tabbit Browser`, tabbitApp],
    ['/usr/bin/node', null],
    ['/opt/browser.app-support/bin/browser', null],
  ])('extracts the outer app from %s', (executablePath, expected) => {
    expect(extractOutermostAppBundlePath(executablePath)).toBe(expected);
  });

  it('matches the exact peer-to-hub endpoint and skips self and malformed PIDs', () => {
    const output = [
      'p101', 'n127.0.0.1:40001->127.0.0.1:9000',
      'p102', 'n127.0.0.1:9000->127.0.0.1:40001',
      'p103', 'n127.0.0.1:40001->127.0.0.1:9001',
      'p104', 'n127.0.0.1:400010->127.0.0.1:9000',
      'p105bad', 'n127.0.0.1:40001->127.0.0.1:9000',
      'p106', 'n127.0.0.1:40001->127.0.0.1:90000',
      'p107', 'n127.0.0.1:40001->127.0.0.1:9000',
      'p108', 'n127.0.0.1:40001->127.0.0.1:9000',
    ].join('\n');
    expect(parseLsofPeerPid(output, 40001, 9000, 101)).toBe(107);
  });

  it('matches IPv6 loopback peer endpoints', () => {
    const output = 'p201\nn[::1]:40001->[::1]:9000\n';
    expect(parseLsofPeerPid(output, 40001, 9000, 101)).toBe(201);
  });

  it.each([
    '',
    'n127.0.0.1:40001->127.0.0.1:9000',
    'p101\nn127.0.0.1:40001->127.0.0.1:9000',
    'p202\nn127.0.0.1:40001',
    'p203\nn192.168.1.2:40001->127.0.0.1:9000',
    'p204\nn127.0.0.1:40002->127.0.0.1:9000',
  ])('returns null when no eligible peer PID exists (%s)', (output) => {
    expect(parseLsofPeerPid(output, 40001, 9000, 101)).toBeNull();
  });

  it('uses the explicit override before resolving a peer or probing installed apps', async () => {
    const resolvePeerApp = vi.fn(async () => tabbitApp);
    const runFocus = vi.fn(async () => undefined);
    const existsSync = vi.fn(() => false);
    const focus = createMacBrowserFocuser({
      platform: 'darwin',
      env: { DUETSUB_BROWSER_APP: ' Arc ' },
      existsSync,
      runFocus,
      resolvePeerApp,
    });
    await focus({ browserHint: 'tabbit', peerPort: 40001, hubPort: 9000 });
    expect(runFocus.mock.calls).toEqual([['Arc']]);
    expect(resolvePeerApp).not.toHaveBeenCalled();
    expect(existsSync).not.toHaveBeenCalled();
  });

  it.each([
    ['chrome', tabbitApp],
    ['tabbit', chromeApp],
  ])('focuses the peer app even when the hint is %s', async (browserHint, appPath) => {
    const resolvePeerApp = vi.fn(async () => appPath);
    const runFocus = vi.fn(async () => undefined);
    const focus = createMacBrowserFocuser({
      platform: 'darwin', env: {}, existsSync: () => true, runFocus, resolvePeerApp,
    });
    await focus({ browserHint, peerPort: 40001, hubPort: 9000 });
    expect(resolvePeerApp).toHaveBeenCalledExactlyOnceWith(40001, 9000);
    expect(runFocus.mock.calls).toEqual([[appPath]]);
  });

  it.each([
    [undefined, 'Google Chrome'],
    ['unknown', 'Google Chrome'],
    [' CHROME ', 'Google Chrome'],
    [' TaBbIt ', 'Tabbit Browser'],
  ])('prioritizes the installed fallback for hint %s when the peer is unavailable', async (browserHint, expected) => {
    const resolvePeerApp = vi.fn(async () => null);
    const runFocus = vi.fn(async () => undefined);
    const focus = createMacBrowserFocuser({
      platform: 'darwin', env: {}, existsSync: () => true, runFocus, resolvePeerApp,
    });
    await focus({ browserHint, peerPort: 40001, hubPort: 9000 });
    expect(runFocus.mock.calls).toEqual([[expected]]);
  });

  it('skips an uninstalled hinted browser and an unavailable resolved app', async () => {
    const runFocus = vi.fn(async () => undefined);
    const focus = createMacBrowserFocuser({
      platform: 'darwin',
      env: {},
      existsSync: (path) => path === chromeApp,
      runFocus,
      resolvePeerApp: async () => tabbitApp,
    });
    await focus({ browserHint: 'tabbit', peerPort: 40001, hubPort: 9000 });
    expect(runFocus.mock.calls).toEqual([['Google Chrome']]);
  });

  it('tries the next installed fallback if Chrome activation fails', async () => {
    const runFocus = vi.fn(async (app: string) => {
      if (app === 'Google Chrome') throw new Error('Chrome activation failed');
    });
    const focus = createMacBrowserFocuser({
      platform: 'darwin', env: {}, existsSync: () => true, runFocus,
    });
    await focus();
    expect(runFocus.mock.calls).toEqual([['Google Chrome'], ['Tabbit Browser']]);
  });

  it.each([true, false])('rejects when no installed browser can be focused (installed=%s)', async (installed) => {
    const runFocus = vi.fn(async () => { throw new Error('Activation failed'); });
    const focus = createMacBrowserFocuser({
      platform: 'darwin', env: {}, existsSync: () => installed, runFocus,
    });
    await expect(focus()).rejects.toThrow(/DUETSUB_BROWSER_APP/);
    expect(runFocus.mock.calls).toEqual(
      installed ? [['Google Chrome'], ['Tabbit Browser']] : [],
    );
  });

  it.each([
    ['Arc', 'Arc'],
    [undefined, chromeApp],
  ])('propagates authoritative focus errors without opening fallback apps (override=%s)', async (override, expected) => {
    const runFocus = vi.fn(async () => { throw new Error('Activation failed'); });
    const focus = createMacBrowserFocuser({
      platform: 'darwin',
      env: { DUETSUB_BROWSER_APP: override },
      existsSync: () => true,
      runFocus,
      resolvePeerApp: async () => chromeApp,
    });
    await expect(focus({ peerPort: 40001, hubPort: 9000 })).rejects.toThrow('Activation failed');
    expect(runFocus.mock.calls).toEqual([[expected]]);
  });

  it.each([
    [undefined, 9000],
    [0, 9000],
    [40001, 65536],
    [40001.5, 9000],
  ])('skips peer lookup for invalid ports (%s, %s)', async (peerPort, hubPort) => {
    const resolvePeerApp = vi.fn(async () => tabbitApp);
    const runFocus = vi.fn(async () => undefined);
    const focus = createMacBrowserFocuser({
      platform: 'darwin', env: {}, existsSync: () => true, runFocus, resolvePeerApp,
    });
    await focus({ peerPort, hubPort });
    expect(resolvePeerApp).not.toHaveBeenCalled();
    expect(runFocus.mock.calls).toEqual([['Google Chrome']]);
  });

  it('does not focus or resolve peer apps on non-macOS platforms', async () => {
    const resolvePeerApp = vi.fn(async () => tabbitApp);
    const runFocus = vi.fn(async () => undefined);
    const focus = createMacBrowserFocuser({
      platform: 'linux',
      env: { DUETSUB_BROWSER_APP: 'Google Chrome' },
      existsSync: () => true,
      runFocus,
      resolvePeerApp,
    });
    await focus({ browserHint: 'chrome', peerPort: 40001, hubPort: 9000 });
    expect(runFocus).not.toHaveBeenCalled();
    expect(resolvePeerApp).not.toHaveBeenCalled();
  });

  it('focuses Antigravity by default on darwin, honors DUETSUB_HOST_APP, and no-ops on non-darwin', async () => {
    const runFocus = vi.fn(async () => undefined);
    const defaultHostFocus = createMacHostFocuser({
      platform: 'darwin',
      env: {},
      runFocus,
    });
    await defaultHostFocus();
    expect(runFocus.mock.calls).toEqual([['Antigravity']]);

    runFocus.mockClear();
    const overrideHostFocus = createMacHostFocuser({
      platform: 'darwin',
      env: { DUETSUB_HOST_APP: ' Antigravity Beta ' },
      runFocus,
    });
    await overrideHostFocus();
    expect(runFocus.mock.calls).toEqual([['Antigravity Beta']]);

    runFocus.mockClear();
    const linuxHostFocus = createMacHostFocuser({
      platform: 'linux',
      env: {},
      runFocus,
    });
    await linuxHostFocus();
    expect(runFocus).not.toHaveBeenCalled();
  });
});
