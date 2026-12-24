import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket, WebSocketServer, type ClientOptions } from 'ws';

import {
  COMPANION_PROTOCOL_VERSION,
  COMPANION_STABLE_EXTENSION_ID,
  parseCompanionWireMessage,
  type CompanionWireMessage,
  type SessionSnapshotMessage,
  type PlaybackTickMessage,
} from '../../src/companion/protocol';
import {
  dispatchCompanionCommand,
  dispatchCompanionOverlayControl,
  fetchCompanionRuntimeState,
} from '../../companion-core/server/companion-client';
import { CompanionHub, type CompanionHubOptions } from '../../companion-core/server/hub';

const VERSION = COMPANION_PROTOCOL_VERSION;
const ORIGIN = `chrome-extension://${COMPANION_STABLE_EXTENSION_ID}`;

type MessageOf<T extends CompanionWireMessage['type']> = Extract<
  CompanionWireMessage,
  { type: T }
>;

class Peer {
  readonly ws: WebSocket;
  readonly opened: Promise<void>;
  readonly closed: Promise<number>;
  readonly messages: CompanionWireMessage[] = [];

  constructor(url: string, options: ClientOptions = {}) {
    this.ws = new WebSocket(url, options);
    this.opened = new Promise((resolve, reject) => {
      this.ws.once('open', resolve);
      this.ws.once('error', reject);
    });
    this.closed = new Promise((resolve) => this.ws.once('close', resolve));
    this.ws.on('message', (data) => {
      const raw: unknown = JSON.parse(data.toString());
      const message = parseCompanionWireMessage(raw);
      if (message !== undefined) this.messages.push(message);
    });
  }

  send(message: CompanionWireMessage): void {
    this.ws.send(JSON.stringify(message));
  }

  async next<T extends CompanionWireMessage['type']>(
    type: T,
    matches: (message: MessageOf<T>) => boolean = () => true,
  ): Promise<MessageOf<T>> {
    return vi.waitFor(() => {
      const found = this.messages
        .filter((candidate): candidate is MessageOf<T> => candidate.type === type)
        .find(matches);
      if (found === undefined) {
        throw new Error(`Waiting for ${type}`);
      }
      this.messages.splice(this.messages.indexOf(found), 1);
      return found;
    }, { interval: 5, timeout: 2_000 });
  }

  async barrier(): Promise<void> {
    const sentAtEpochMs = Date.now();
    this.send({ version: VERSION, type: 'ping', sentAtEpochMs });
    await this.next('pong', (message) => message.sentAtEpochMs === sentAtEpochMs);
  }
}

function snapshot(title: string, tabId = 101): SessionSnapshotMessage {
  return {
    version: VERSION,
    type: 'session-snapshot',
    tabId,
    siteId: 'youtube',
    title,
    episodeKey: title,
    selectionGuard: true,
    generation: {
      contentGeneration: 1,
      selectionGeneration: 0,
      clockGeneration: 0,
    },
    topLang: 'en',
    bottomLang: 'zh-Hans',
    lines: [],
  };
}

function tick(timeMs: number, paused = false): PlaybackTickMessage {
  return {
    version: VERSION,
    type: 'playback-tick',
    tabId: 101,
    generation: snapshot('').generation,
    timeMs,
    paused,
    playbackRate: 1,
    sentAtEpochMs: Date.now(),
  };
}

function command(pane: Peer, cmdId: string, targetTabId = 101, episodeKey = 'Browser'): void {
  pane.send({
    version: VERSION,
    type: 'companion-command',
    cmdId,
    action: 'toggle-play',
    targetTabId,
    expectedEpisodeKey: episodeKey,
    expectedContentGeneration: 1,
    expectedSelectionGeneration: 0,
  });
}

function acknowledge(extension: Peer, cmdId: string): void {
  extension.send({
    version: VERSION,
    type: 'command-ack',
    cmdId,
    ok: true,
    handledAtEpochMs: Date.now(),
  });
}

describe('CompanionHub resilience', () => {
  const hubs: CompanionHub[] = [];
  const peers: Peer[] = [];

  async function start(options: CompanionHubOptions = {}): Promise<CompanionHub> {
    const hub = new CompanionHub({
      port: 0,
      heartbeatIntervalMs: 0,
      focusBrowserApp: async () => undefined,
      ...options,
    });
    hubs.push(hub);
    await hub.start();
    return hub;
  }

  async function extension(
    hub: CompanionHub,
    options: ClientOptions = {},
  ): Promise<Peer> {
    const { port } = hub.getBootstrapPayload();
    const peer = new Peer(`ws://127.0.0.1:${port}/ws?role=extension`, {
      origin: ORIGIN,
      ...options,
    });
    peers.push(peer);
    await peer.opened;
    await peer.next('request-sync');
    return peer;
  }

  async function pane(hub: CompanionHub, options: ClientOptions = {}): Promise<Peer> {
    const bootstrap = hub.getBootstrapPayload();
    const peer = new Peer(`${bootstrap.wsUrl}&token=${bootstrap.sessionToken}`, options);
    peers.push(peer);
    await peer.opened;
    await peer.next('tab-list');
    return peer;
  }

  afterEach(async () => {
    try {
      for (const hub of hubs.splice(0)) await hub.stop();
      for (const peer of peers.splice(0)) {
        if (peer.ws.readyState !== WebSocket.CLOSED) peer.ws.terminate();
        await peer.closed;
      }
    } finally {
      vi.restoreAllMocks();
      vi.useRealTimers();
    }
  });

  it('refreshes after a lost rewind or overlay reply, without sending the mutation twice', async () => {
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const address = server.address();
    if (typeof address !== 'object' || !address) throw new Error('Expected loopback address');
    const { port } = address;
    const credentials = { port, wsUrl: `ws://127.0.0.1:${port}/ws?role=pane`, sessionToken: 'test' };
    let position = 25_000;
    let overlayToggles = 0;
    const reads: number[] = [];
    server.on('connection', (ws) => {
      ws.on('message', (data) => {
        const request = parseCompanionWireMessage(JSON.parse(data.toString()));
        if (request?.type === 'companion-command' && request.action === 'seek-relative') {
          position += request.deltaMs;
          ws.terminate();
        } else if (request?.type === 'overlay-control') {
          overlayToggles++;
          ws.terminate();
        } else if (request?.type === 'ping' && ws.readyState === WebSocket.OPEN) {
          reads.push(position);
          ws.send(JSON.stringify({ version: VERSION, type: 'tab-list', tabs: [],
            activeTabId: null, pinnedTabId: null }));
          ws.send(JSON.stringify({ ...request, type: 'pong' }));
        }
      });
    });
    const options = { credentials, timeoutMs: 500 };
    try {
      await expect(dispatchCompanionCommand(options, {
        action: 'seek-relative', deltaMs: -5_000, targetTabId: 101,
        expectedEpisodeKey: 'Browser', expectedContentGeneration: 1, expectedSelectionGeneration: 0,
      })).rejects.toMatchObject({ code: 'COMMAND_TIMEOUT' });
      expect(position).toBe(20_000);
      expect(reads).toEqual([20_000]);
      await expect(dispatchCompanionOverlayControl(options, { toggleVisible: true }))
        .rejects.toMatchObject({ code: 'COMMAND_TIMEOUT' });
      expect(overlayToggles).toBe(1);
      expect(reads).toEqual([20_000, 20_000]);
    } finally {
      for (const ws of server.clients) ws.terminate();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    const refreshState = vi.fn(() => fetchCompanionRuntimeState(options));
    await expect(dispatchCompanionCommand({ ...options, refreshState }, { action: 'toggle-play' }))
      .rejects.toMatchObject({ code: 'HUB_UNREACHABLE' });
    expect(refreshState).not.toHaveBeenCalled();
  });

  it('isolates equal raw tab IDs, routes explicit and active commands, and expires only the disconnected owner', async () => {
    const hub = await start({ extensionDisconnectGraceMs: 50 });
    const chrome = await extension(hub);
    const tabbit = await extension(hub);
    const side = await pane(hub);

    chrome.send(snapshot('Chrome'));
    chrome.send(tick(100));
    await side.next('playback-tick', (message) => message.timeMs === 100);
    tabbit.send(snapshot('Tabbit'));
    tabbit.send(tick(200));
    const list = await side.next('tab-list', (message) => message.tabs.length === 2);
    const chromeId = list.tabs.find((tab) => tab.title === 'Chrome')?.tabId;
    const tabbitId = list.tabs.find((tab) => tab.title === 'Tabbit')?.tabId;
    expect(chromeId).toBe(101);
    expect(tabbitId).toBeDefined();
    if (chromeId === undefined || tabbitId === undefined) throw new Error('Missing tab');
    expect(tabbitId).not.toBe(chromeId);
    expect(Number.isSafeInteger(tabbitId) && tabbitId >= 0).toBe(true);
    const activeTick = await side.next('playback-tick', (message) => message.timeMs === 200);
    expect(activeTick.tabId).toBe(tabbitId);
    expect(hub.getDiagnostics()).toMatchObject({
      extensionConnections: 2, paneConnections: 1, trackedTabs: 2,
    });

    command(side, 'chrome', chromeId, 'Chrome');
    expect(await side.next('command-ack')).toMatchObject({
      cmdId: 'chrome', ok: false, error: 'stale-episode',
    });
    await tabbit.barrier();
    expect(tabbit.messages.filter((message) => message.type === 'companion-command')).toEqual([]);

    side.send({
      version: VERSION,
      type: 'companion-command',
      cmdId: 'focus-tabbit',
      action: 'focus-tab',
      tabId: tabbitId,
    });
    const focus = await tabbit.next('companion-command');
    expect(focus).toMatchObject({ action: 'focus-tab', targetTabId: 101, tabId: 101 });
    acknowledge(tabbit, focus.cmdId);
    expect(await side.next('command-ack')).toMatchObject({ cmdId: 'focus-tabbit', ok: true });

    side.send({
      version: VERSION, type: 'companion-command', cmdId: 'pin',
      action: 'pin-tab', tabId: tabbitId,
    });
    expect(await side.next('command-ack')).toMatchObject({ cmdId: 'pin', ok: true });
    command(side, 'active', tabbitId, 'Tabbit');
    const active = await tabbit.next('companion-command');
    expect(active).toMatchObject({ cmdId: 'active', targetTabId: 101 });
    await chrome.barrier();
    expect(chrome.messages.filter((message) => message.type === 'companion-command')).toEqual([]);

    side.messages.length = 0;
    tabbit.ws.close();
    await tabbit.closed;
    expect(await side.next('command-ack')).toMatchObject({
      cmdId: 'active', ok: false, error: 'extension-disconnected',
    });
    const remaining = await side.next('tab-list', (message) => message.tabs.length === 1 && message.pinnedTabId === null && message.tabs[0].playing);
    expect(remaining.tabs).toEqual([expect.objectContaining({ tabId: chromeId, title: 'Chrome' })]);
    await vi.waitFor(() => expect(hub.getDiagnostics()).toMatchObject({
      extensionConnections: 1, trackedTabs: 1, pendingCommands: 0,
    }));
    expect(hub.getBootstrapPayload().tabList.activeTabId).toBe(chromeId);
    command(side, 'remaining', chromeId, 'Chrome');
    const surviving = await chrome.next('companion-command');
    expect(surviving.targetTabId).toBe(101);
    acknowledge(chrome, surviving.cmdId);
    expect(await side.next('command-ack')).toMatchObject({ cmdId: 'remaining', ok: true });
  });

  it('reads legacy snapshots but refuses commands with missing or superseded guards', async () => {
    const hub = await start();
    const ext = await extension(hub);
    const side = await pane(hub);
    const base = snapshot('Repeated intro');
    ext.send({ ...base, selectionGuard: undefined });
    await side.next('session-snapshot');
    command(side, 'legacy', 101, base.episodeKey);
    expect(await side.next('command-ack')).toMatchObject({ ok: false, error: 'action-not-allowed' });
    ext.send({ ...base, generation: { ...base.generation, selectionGeneration: 1 } });
    await ext.barrier();
    command(side, 'changed', 101, base.episodeKey);
    expect(await side.next('command-ack')).toMatchObject({ ok: false, error: 'stale-episode' });
    side.send({ version: VERSION, type: 'companion-command', cmdId: 'unguarded', action: 'toggle-play' });
    expect(await side.next('command-ack')).toMatchObject({ ok: false, error: 'stale-episode' });
    await ext.barrier();
    expect(ext.messages.filter((msg) => msg.type === 'companion-command')).toEqual([]);
  });

  it('ignores an in-flight pinned snapshot after an explicit release', async () => {
    const hub = await start();
    const ext = await extension(hub);
    const saved = { ...snapshot('Show'), browserSessionId: 'session A', browserPinned: true };
    ext.send(saved);
    await ext.barrier();
    expect(hub.getAgentHubState().tabList.pinnedTabId).toBe(101);
    await hub.dispatchLocalCommand({ action: 'pin-tab', tabId: null });
    expect(await ext.next('companion-command')).toMatchObject({ action: 'pin-tab', tabId: null });
    ext.send(saved);
    await ext.barrier();
    expect(hub.getAgentHubState().tabList.pinnedTabId).toBeNull();
  });

  it('never reassigns a pinned route to an unrelated Chrome session', async () => {
    const hub = await start({ extensionDisconnectGraceMs: 200 });
    const old = await extension(hub);
    old.send({ ...snapshot('Old'), browserSessionId: 'session A', browserPinned: true });
    await old.barrier();
    old.ws.close();
    await old.closed;
    const replacement = await extension(hub);
    replacement.send({ ...snapshot('New'), browserSessionId: 'session B', browserPinned: false });
    await replacement.barrier();
    const nextRoute = hub.getAgentHubState().tabList.tabs.find((tab) => tab.title === 'New')?.tabId;
    expect(nextRoute).toBeDefined();
    expect(nextRoute).not.toBe(101);
    await vi.waitFor(() => expect(hub.getAgentHubState().tabList).toMatchObject({
      activeTabId: nextRoute, pinnedTabId: null,
    }));
  });

  it('only expires tabs the replacement did not replay during grace', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
    });
    const hub = await start({ extensionDisconnectGraceMs: 500 });
    const old = await extension(hub);
    const side = await pane(hub);
    old.send(snapshot('Old'));
    old.send({ ...snapshot('Unclaimed'), tabId: 102 });
    const initial = await side.next('session-snapshot');
    await side.next('tab-list', (message) => message.tabs.length === 2);
    old.ws.close();
    await old.closed;
    const replacement = await extension(hub);
    replacement.send(snapshot('New'));
    const replay = await side.next('session-snapshot', (message) => message.title === 'New');
    expect(replay.tabId).toBe(initial.tabId);

    await vi.advanceTimersByTimeAsync(500);
    const surviving = await side.next('tab-list', (message) =>
      message.tabs.length === 1 && message.tabs[0].title === 'New',
    );
    expect(surviving.tabs).toEqual([expect.objectContaining({ tabId: initial.tabId, title: 'New' })]);
    expect(surviving.activeTabId).toBe(initial.tabId);
  });

  it('translates explicit tab closes and ignores late ticks by socket ownership', async () => {
    const hub = await start();
    const chrome = await extension(hub);
    const tabbit = await extension(hub);
    const side = await pane(hub);
    chrome.send(snapshot('Chrome'));
    await chrome.barrier();
    tabbit.send(snapshot('Tabbit'));
    const both = await side.next('tab-list', (message) => message.tabs.length === 2);
    const tabbitId = both.tabs.find((tab) => tab.title === 'Tabbit')?.tabId;
    if (tabbitId === undefined) throw new Error('Missing Tabbit tab');
    side.messages.length = 0;
    tabbit.send({ version: VERSION, type: 'tab-closed', tabId: 101 });
    const remaining = await side.next('tab-list', (message) =>
      message.tabs.length === 1 && message.tabs[0].title === 'Chrome' &&
      message.activeTabId === 101,
    );
    expect(remaining.tabs[0].tabId).toBe(101);
    side.messages.length = 0;
    tabbit.send(tick(300));
    await tabbit.barrier();
    expect(hub.getBootstrapPayload().activeTick).toBeNull();
    expect(hub.getDiagnostics()).toMatchObject({
      trackedTabs: 1, droppedStaleMessages: 1,
    });
    command(side, 'closed-tab', tabbitId);
    expect(await side.next('command-ack')).toMatchObject({
      cmdId: 'closed-tab', ok: false, error: 'unknown-tab',
    });
  });

  it('reaps silent extensions and panes while protocol pongs keep healthy peers alive', async () => {
    const hub = await start({
      heartbeatIntervalMs: 50,
      extensionDisconnectGraceMs: 50,
      maxMissedPongs: 2,
      commandTimeoutMs: 2_000,
    });
    const deadExtension = await extension(hub, { autoPong: false });
    const side = await pane(hub);
    deadExtension.send(snapshot('Zombie'));
    await side.next('session-snapshot');
    command(side, 'pending', 101, 'Zombie');
    await deadExtension.next('companion-command');
    expect(await side.next('command-ack')).toMatchObject({
      cmdId: 'pending', ok: false, error: 'extension-disconnected',
    });
    await deadExtension.closed;
    await vi.waitFor(() => expect(hub.getDiagnostics()).toMatchObject({
      extensionConnections: 0, paneConnections: 1, trackedTabs: 0, pendingCommands: 0,
      reapedZombieSockets: 1,
    }));

    const healthy = await extension(hub);
    healthy.send(snapshot('Healthy'));
    await side.next('session-snapshot', (message) => message.title === 'Healthy');
    const deadPane = await pane(hub, { autoPong: false });
    command(deadPane, 'orphan', 101, 'Healthy');
    await healthy.next('companion-command');
    await vi.waitFor(() => expect(hub.getDiagnostics().pendingCommands).toBe(1));
    await deadPane.closed;
    expect(hub.getDiagnostics()).toMatchObject({
      paneConnections: 1, extensionConnections: 1, pendingCommands: 0, reapedZombieSockets: 2,
    });
    await side.barrier();
    await healthy.barrier();
  });

  it('accepts application pongs and other inbound messages as liveness without protocol auto-pong', async () => {
    const hub = await start({ heartbeatIntervalMs: 30, maxMissedPongs: 2 });
    const appPong = await extension(hub, { autoPong: false });
    const activity = await pane(hub, { autoPong: false });
    for (let i = 0; i < 5; i += 1) {
      const ping = await appPong.next('ping');
      appPong.send({ ...ping, type: 'pong' });
      await activity.next('ping');
      await activity.barrier();
    }
    expect(hub.getDiagnostics()).toMatchObject({
      extensionConnections: 1, paneConnections: 1, reapedZombieSockets: 0,
    });
  });

  it('closes an over-limit frame without interrupting a healthy extension and pane', async () => {
    const hub = await start({ maxPayloadBytes: 1024 });
    const healthy = await extension(hub);
    const side = await pane(hub);
    healthy.send(snapshot('Healthy'));
    await side.next('session-snapshot');
    const tooLarge = await extension(hub);
    tooLarge.ws.send('x'.repeat(1025));
    expect(await tooLarge.closed).toBe(1009);
    await vi.waitFor(() => expect(hub.getDiagnostics().extensionConnections).toBe(1));
    command(side, 'healthy', 101, 'Healthy');
    const forwarded = await healthy.next('companion-command');
    acknowledge(healthy, forwarded.cmdId);
    expect(await side.next('command-ack')).toMatchObject({ cmdId: 'healthy', ok: true });
  }, 3_000);

  it('bounds pending commands independently per pane and releases capacity after ack and timeout', async () => {
    const hub = await start({ maxPendingCommandsPerPane: 2, commandTimeoutMs: 500 });
    const ext = await extension(hub);
    const first = await pane(hub);
    const second = await pane(hub);
    ext.send(snapshot('Browser'));
    await first.next('session-snapshot');
    for (let i = 0; i < 4; i += 1) command(first, `first-${i}`);
    command(second, 'second');
    expect(await first.next('command-ack', (ack) => ack.cmdId === 'first-2')).toMatchObject({
      ok: false, error: 'too-many-pending-commands',
    });
    expect(await first.next('command-ack', (ack) => ack.cmdId === 'first-3')).toMatchObject({
      ok: false, error: 'too-many-pending-commands',
    });
    await vi.waitFor(() => expect(hub.getDiagnostics()).toMatchObject({
      pendingCommands: 3, rateLimitedCommands: 2,
    }));
    const accepted = await Promise.all([
      ext.next('companion-command', (msg) => msg.cmdId === 'first-0'),
      ext.next('companion-command', (msg) => msg.cmdId === 'first-1'),
      ext.next('companion-command', (msg) => msg.cmdId === 'second'),
    ]);
    acknowledge(ext, accepted[0].cmdId);
    acknowledge(ext, accepted[2].cmdId);
    expect(await first.next('command-ack', (ack) => ack.cmdId === 'first-0')).toMatchObject({ ok: true });
    expect(await second.next('command-ack')).toMatchObject({ cmdId: 'second', ok: true });
    command(first, 'retry');
    acknowledge(ext, (await ext.next('companion-command')).cmdId);
    expect(await first.next('command-ack', (ack) => ack.cmdId === 'retry')).toMatchObject({ ok: true });
    expect(await first.next('command-ack', (ack) => ack.cmdId === 'first-1')).toMatchObject({
      ok: false, error: 'command-timeout',
    });
    expect(hub.getDiagnostics().pendingCommands).toBe(0);
    command(first, 'after-timeout');
    const forwarded = await ext.next('companion-command');
    acknowledge(ext, forwarded.cmdId);
    expect(await first.next('command-ack')).toMatchObject({ cmdId: 'after-timeout', ok: true });
  });

  it('keeps focus work within the pane budget and releases it even if OS focus fails', async () => {
    let finishFocus: ((error: Error) => void) | undefined;
    const focusBrowserApp = vi.fn(() => new Promise<void>((_resolve, reject) => {
      finishFocus = reject;
    }));
    const hub = await start({ maxPendingCommandsPerPane: 1, focusBrowserApp });
    const ext = await extension(hub);
    const side = await pane(hub);
    ext.send(snapshot('Browser'));
    await side.next('session-snapshot');
    side.send({
      version: VERSION, type: 'companion-command', cmdId: 'focus',
      action: 'focus-tab', tabId: 101,
    });
    acknowledge(ext, (await ext.next('companion-command')).cmdId);
    await vi.waitFor(() => expect(focusBrowserApp).toHaveBeenCalledTimes(1));
    expect(hub.getDiagnostics().pendingCommands).toBe(1);
    command(side, 'over-budget');
    expect(await side.next('command-ack')).toMatchObject({
      cmdId: 'over-budget', ok: false, error: 'too-many-pending-commands',
    });
    if (finishFocus === undefined) throw new Error('Focus not started');
    finishFocus(new Error('OS focus unavailable'));
    expect(await side.next('command-ack')).toMatchObject({
      cmdId: 'focus', ok: false, error: 'browser-focus-failed: OS focus unavailable',
    });
    expect(hub.getDiagnostics().pendingCommands).toBe(0);
    command(side, 'after-focus');
    acknowledge(ext, (await ext.next('companion-command')).cmdId);
    expect(await side.next('command-ack')).toMatchObject({ cmdId: 'after-focus', ok: true });
  });

  it.each([true, false])('ignores a late OS focus completion after timeout (success=%s)', async (success) => {
    let finishFocus: (() => void) | undefined;
    const focusBrowserApp = vi.fn(() => new Promise<void>((resolve, reject) => {
      finishFocus = success ? resolve : () => reject(new Error('OS focus unavailable'));
    }));
    const hub = await start({ commandTimeoutMs: 100, focusBrowserApp });
    const ext = await extension(hub);
    const side = await pane(hub);
    ext.send(snapshot('Browser'));
    await side.next('session-snapshot');
    side.send({
      version: VERSION, type: 'companion-command', cmdId: 'late-focus',
      action: 'focus-tab', tabId: 101,
    });
    acknowledge(ext, (await ext.next('companion-command')).cmdId);
    await vi.waitFor(() => expect(focusBrowserApp).toHaveBeenCalledTimes(1));
    expect(await side.next('command-ack')).toMatchObject({
      cmdId: 'late-focus', ok: false, error: 'command-timeout',
    });

    if (finishFocus === undefined) throw new Error('Focus not started');
    finishFocus();
    await side.barrier();
    expect(side.messages.filter((msg) => msg.type === 'command-ack')).toEqual([]);
    expect(hub.getDiagnostics().pendingCommands).toBe(0);
  });

  it('drops only playback ticks when the pane buffer is above the configured limit', async () => {
    const hub = await start({ maxPaneBufferedBytes: 100 });
    const ext = await extension(hub);
    const side = await pane(hub);
    ext.send(snapshot('Browser'));
    await side.next('session-snapshot');
    const buffered = vi.spyOn(WebSocket.prototype, 'bufferedAmount', 'get').mockReturnValue(101);
    ext.send(tick(100));
    expect(await side.next('tab-list', (list) => list.tabs.some((tab) => tab.playing))).toMatchObject({
      activeTabId: 101,
    });
    command(side, 'essential');
    const forwarded = await ext.next('companion-command');
    acknowledge(ext, forwarded.cmdId);
    expect(await side.next('command-ack')).toMatchObject({ cmdId: 'essential', ok: true });
    expect(side.messages.filter((message) => message.type === 'playback-tick')).toEqual([]);
    expect(hub.getDiagnostics().backpressureDroppedTicks).toBe(1);
    buffered.mockRestore();
    ext.send(tick(200));
    expect(await side.next('playback-tick')).toMatchObject({ timeMs: 200 });
  });

  it('ignores malformed frames and leaves no timers or state after five same-port restarts', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
    });
    let port = 0;
    for (let cycle = 0; cycle < 5; cycle += 1) {
      const hub = await start({
        port, heartbeatIntervalMs: 15_000, extensionDisconnectGraceMs: 5_000,
        commandTimeoutMs: 5_000,
      });
      port = hub.getBootstrapPayload().port;
      const ext = await extension(hub);
      const disconnected = await extension(hub);
      const side = await pane(hub);
      ext.ws.send('{invalid JSON');
      ext.ws.send(Buffer.from([0xff, 0x00, 0x01]));
      side.ws.send('{');
      side.ws.send(Buffer.from([0xff, 0x00, 0x01]));
      ext.send(snapshot('Healthy'));
      disconnected.send(snapshot('Closing', 202));
      await side.next('tab-list', (message) => message.tabs.length === 2);
      disconnected.ws.close();
      await disconnected.closed;
      await vi.waitFor(() => expect(hub.getDiagnostics().extensionConnections).toBe(1));
      command(side, `pending-${cycle}`, 101, 'Healthy');
      await ext.next('companion-command');
      expect(hub.getDiagnostics()).toMatchObject({ pendingCommands: 1, trackedTabs: 2 });
      await hub.stop();
      await Promise.all([ext.closed, side.closed]);
      expect(hub.getDiagnostics()).toMatchObject({
        extensionConnections: 0, paneConnections: 0, trackedTabs: 0, pendingCommands: 0,
      });
      expect(hub.getBootstrapPayload().tabList.tabs).toEqual([]);
      expect(vi.getTimerCount()).toBe(0);
    }
  });
});
