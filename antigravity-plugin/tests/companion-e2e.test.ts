import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket as NodeWebSocket, type RawData } from 'ws';

import {
  COMPANION_PORT_STORAGE_KEY,
  createCompanionBackgroundBridge,
  type CompanionBackgroundBridge,
  type CompanionBackgroundPortLike,
  type CompanionBackgroundWebSocketLike,
} from '../../src/background/companion-bridge';
import {
  COMPANION_PORT_NAME,
  COMPANION_STABLE_EXTENSION_ID,
  type PlaybackTickMessage,
  type SessionSnapshotMessage,
  type TabListMessage,
} from '../../src/companion/protocol';
import {
  CompanionContentBridge,
  type CompanionContentPortLike,
  type CompanionVideoLike,
} from '../../src/content/companion-bridge';
import { CompanionHub } from '../../companion-core/server/hub';
import {
  CompanionPaneWsClient,
  type PaneConnectionStatus,
  type WebSocketLike,
} from '../../companion-core/ui/ws-client';

const EXTENSION_ORIGIN = `chrome-extension://${COMPANION_STABLE_EXTENSION_ID}`;

function rawDataToText(data: RawData): string {
  if (typeof data === 'string') return data;
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  return Buffer.from(data).toString('utf8');
}

function wrapNodeWebSocket(
  ws: NodeWebSocket,
): CompanionBackgroundWebSocketLike & WebSocketLike {
  const openListeners = new Set<() => void>();
  const messageListeners = new Set<
    (event: { readonly data: unknown }) => void
  >();
  const errorListeners = new Set<() => void>();
  const closeListeners = new Set<
    (event: { readonly code?: number; readonly reason?: string }) => void
  >();

  ws.on('open', () => {
    for (const listener of [...openListeners]) listener();
  });
  ws.on('message', (data) => {
    const text = rawDataToText(data);
    for (const listener of [...messageListeners]) listener({ data: text });
  });
  ws.on('error', () => {
    for (const listener of [...errorListeners]) listener();
  });
  ws.on('close', (code, reason) => {
    const reasonText = reason.toString('utf8');
    for (const listener of [...closeListeners]) {
      listener({ code, reason: reasonText });
    }
  });

  const wrapped: CompanionBackgroundWebSocketLike & WebSocketLike = {
    get readyState() {
      return ws.readyState;
    },
    send(data: string) {
      ws.send(data);
    },
    close(code?: number, reason?: string) {
      if (
        ws.readyState === NodeWebSocket.OPEN ||
        ws.readyState === NodeWebSocket.CONNECTING
      ) {
        if (code !== undefined) {
          ws.close(code, reason);
        } else {
          ws.close();
        }
      }
    },
    addEventListener(
      type: 'open' | 'message' | 'error' | 'close',
      listener:
        | (() => void)
        | ((event: { readonly data: unknown }) => void)
        | ((event: { readonly code?: number; readonly reason?: string }) => void),
    ) {
      if (type === 'open') {
        openListeners.add(listener as () => void);
      } else if (type === 'message') {
        messageListeners.add(
          listener as (event: { readonly data: unknown }) => void,
        );
      } else if (type === 'error') {
        errorListeners.add(listener as () => void);
      } else {
        closeListeners.add(
          listener as (event: {
            readonly code?: number;
            readonly reason?: string;
          }) => void,
        );
      }
    },
  };
  return wrapped;
}

class InMemoryChromePortBus {
  readonly #connectListeners = new Set<
    (port: CompanionBackgroundPortLike) => void
  >();

  readonly onConnect = {
    addListener: (cb: (port: CompanionBackgroundPortLike) => void): void => {
      this.#connectListeners.add(cb);
    },
    removeListener: (cb: (port: CompanionBackgroundPortLike) => void): void => {
      this.#connectListeners.delete(cb);
    },
  };

  connectFromTab(tabId: number, windowId: number): CompanionContentPortLike {
    const contentMessageListeners = new Set<(message: unknown) => void>();
    const contentDisconnectListeners = new Set<() => void>();
    const bgMessageListeners = new Set<(message: unknown) => void>();
    const bgDisconnectListeners = new Set<() => void>();
    let closed = false;

    const contentPort: CompanionContentPortLike = {
      name: COMPANION_PORT_NAME,
      postMessage(message: unknown) {
        if (closed) throw new Error('Port closed');
        for (const listener of [...bgMessageListeners]) listener(message);
      },
      disconnect() {
        if (closed) return;
        closed = true;
        for (const listener of [...bgDisconnectListeners]) listener();
      },
      onMessage: {
        addListener(cb) {
          contentMessageListeners.add(cb);
        },
        removeListener(cb) {
          contentMessageListeners.delete(cb);
        },
      },
      onDisconnect: {
        addListener(cb) {
          contentDisconnectListeners.add(cb);
        },
        removeListener(cb) {
          contentDisconnectListeners.delete(cb);
        },
      },
    };

    const bgPort: CompanionBackgroundPortLike = {
      name: COMPANION_PORT_NAME,
      sender: { tab: { id: tabId, windowId } },
      postMessage(message: unknown) {
        if (closed) throw new Error('Port closed');
        for (const listener of [...contentMessageListeners]) listener(message);
      },
      disconnect() {
        if (closed) return;
        closed = true;
        for (const listener of [...contentDisconnectListeners]) listener();
      },
      onMessage: {
        addListener(cb) {
          bgMessageListeners.add(cb);
        },
        removeListener(cb) {
          bgMessageListeners.delete(cb);
        },
      },
      onDisconnect: {
        addListener(cb) {
          bgDisconnectListeners.add(cb);
        },
        removeListener(cb) {
          bgDisconnectListeners.delete(cb);
        },
      },
    };

    for (const listener of [...this.#connectListeners]) {
      listener(bgPort);
    }

    return contentPort;
  }
}

class FakeVideoElement implements CompanionVideoLike {
  currentTime: number;
  duration: number;
  paused: boolean;
  playbackRate = 1;

  constructor(initialTimeSec = 0, durationSec = 300, paused = true) {
    this.currentTime = initialTimeSec;
    this.duration = durationSec;
    this.paused = paused;
  }

  async play(): Promise<void> {
    this.paused = false;
  }

  pause(): void {
    this.paused = true;
  }
}

const activeHubs = new Set<CompanionHub>();
const activeClients = new Set<CompanionPaneWsClient>();
const activeBgBridges = new Set<CompanionBackgroundBridge>();
const activeContentBridges = new Set<CompanionContentBridge>();
const activeNodeSockets = new Set<NodeWebSocket>();

function trackHub(hub: CompanionHub): CompanionHub {
  activeHubs.add(hub);
  return hub;
}

afterEach(async () => {
  for (const content of activeContentBridges) content.destroy();
  activeContentBridges.clear();

  for (const bg of activeBgBridges) bg.dispose();
  activeBgBridges.clear();

  for (const client of activeClients) client.dispose();
  activeClients.clear();

  for (const ws of activeNodeSockets) {
    ws.terminate();
  }
  activeNodeSockets.clear();

  for (const hub of activeHubs) {
    await hub.stop();
  }
  activeHubs.clear();
  vi.restoreAllMocks();
});

describe('DuetSub Companion live-loopback E2E', () => {
  it('streams paired subtitles across two tabs, arbitrates/pins tabs, executes remote video & focus commands, and tears down WS cleanly when all tabs close', async () => {
    const focusBrowserApp = vi.fn(async () => undefined);
    const hub = trackHub(
      new CompanionHub({
        port: 0,
        sessionToken: 'e2e-session-token-1',
        focusBrowserApp,
      }),
    );
    const addr = await hub.start();

    const portBus = new InMemoryChromePortBus();
    const bgNodeSockets: NodeWebSocket[] = [];
    const tabUpdates: Array<{ readonly tabId: number; readonly active: boolean }> = [];
    const windowUpdates: Array<{ readonly windowId: number; readonly focused: boolean }> = [];

    const bgBridge = createCompanionBackgroundBridge({
      onConnect: portBus.onConnect,
      storage: {
        get: async () => ({ [COMPANION_PORT_STORAGE_KEY]: addr.port }),
      },
      tabs: {
        update: async (tabId, props) => {
          tabUpdates.push({ tabId, active: props.active });
          return { windowId: tabId === 101 ? 10 : 20 };
        },
      },
      windows: {
        update: async (windowId, info) => {
          windowUpdates.push({ windowId, focused: info.focused });
        },
      },
      createWebSocket: (url) => {
        const ws = new NodeWebSocket(url, {
          headers: { Origin: EXTENSION_ORIGIN },
        });
        bgNodeSockets.push(ws);
        activeNodeSockets.add(ws);
        return wrapNodeWebSocket(ws);
      },
      userAgent: 'Mozilla/5.0 Tabbit/1.0 Chrome/135.0',
    });
    activeBgBridges.add(bgBridge);

    const paneState: {
      tabList: TabListMessage | null;
      snapshot: SessionSnapshotMessage | null;
      tick: PlaybackTickMessage | null;
      status: PaneConnectionStatus;
    } = {
      tabList: null,
      snapshot: null,
      tick: null,
      status: 'disconnected',
    };

    const paneClient = new CompanionPaneWsClient({
      createWebSocket: (url) => {
        const ws = new NodeWebSocket(url);
        activeNodeSockets.add(ws);
        return wrapNodeWebSocket(ws);
      },
      onStatusChange: (status) => {
        paneState.status = status;
      },
      onTabList: (message) => {
        paneState.tabList = message;
      },
      onSnapshot: (message) => {
        paneState.snapshot = message;
      },
      onTick: (message) => {
        paneState.tick = message;
      },
    });
    activeClients.add(paneClient);
    paneClient.updateBootstrap(hub.getBootstrapPayload());

    await vi.waitFor(() => {
      expect(paneState.status).toBe('connected');
    });

    const video1 = new FakeVideoElement(12, 600, false);
    const tab1Bridge = new CompanionContentBridge(
      {
        siteId: 'youtube',
        getVideo: () => video1,
        getPlaybackTimeMs: () => video1.currentTime * 1_000,
        getGeneration: () => ({
          contentGeneration: 1,
          selectionGeneration: 0,
          clockGeneration: 1,
        }),
      },
      {
        connectPort: () => portBus.connectFromTab(101, 10),
      },
    );
    activeContentBridges.add(tab1Bridge);

    tab1Bridge.syncSnapshot({
      enabled: true,
      siteId: 'youtube',
      title: 'TypeScript Internals',
      episodeKey: 'ts-internals-01',
      generation: { contentGeneration: 1, selectionGeneration: 0, clockGeneration: 1 },
      topLang: 'en',
      bottomLang: 'zh-Hant',
      topCues: [
        {
          start: 10_000,
          end: 14_000,
          text: 'Welcome to the compiler tour.',
          language: 'en',
        },
        {
          start: 15_000,
          end: 19_000,
          text: 'Let us inspect the binder.',
          language: 'en',
        },
      ],
      bottomCues: [
        {
          start: 10_000,
          end: 14_000,
          text: '歡迎來到編譯器導覽。',
          language: 'zh-Hant',
        },
        {
          start: 15_000,
          end: 19_000,
          text: '讓我們來看看綁定器。',
          language: 'zh-Hant',
        },
      ],
      topMachineTranslated: false,
      bottomMachineTranslated: false,
    });
    tab1Bridge.syncTick({
      generation: { contentGeneration: 1, selectionGeneration: 0, clockGeneration: 1 },
      timeMs: 12_000,
      paused: false,
      playbackRate: 1,
    });

    await vi.waitFor(() => {
      expect(paneState.snapshot?.tabId).toBe(101);
      expect(paneState.tick?.tabId).toBe(101);
    });
    expect(paneState.snapshot?.lines).toHaveLength(2);
    expect(paneState.snapshot?.lines[0]).toMatchObject({
      topText: 'Welcome to the compiler tour.',
      bottomText: '歡迎來到編譯器導覽。',
    });

    const video2 = new FakeVideoElement(30, 900, false);
    const tab2Bridge = new CompanionContentBridge(
      {
        siteId: 'max',
        getVideo: () => video2,
        getPlaybackTimeMs: () => video2.currentTime * 1_000,
        getGeneration: () => ({
          contentGeneration: 1,
          selectionGeneration: 0,
          clockGeneration: 1,
        }),
      },
      {
        connectPort: () => portBus.connectFromTab(202, 20),
      },
    );
    activeContentBridges.add(tab2Bridge);

    tab2Bridge.syncSnapshot({
      enabled: true,
      siteId: 'max',
      title: 'Succession S01E01',
      episodeKey: '/video/watch/succ-101',
      generation: { contentGeneration: 1, selectionGeneration: 0, clockGeneration: 1 },
      topLang: 'en',
      bottomLang: 'zh-Hant',
      topCues: [
        {
          start: 28_000,
          end: 33_000,
          text: 'We are making a deal.',
          language: 'en',
        },
      ],
      bottomCues: [
        {
          start: 28_000,
          end: 33_000,
          text: '我們正在談一筆交易。',
          language: 'zh-Hant',
        },
      ],
      topMachineTranslated: false,
      bottomMachineTranslated: false,
    });
    tab2Bridge.syncTick({
      generation: { contentGeneration: 1, selectionGeneration: 0, clockGeneration: 1 },
      timeMs: 30_000,
      paused: false,
      playbackRate: 1,
    });

    await vi.waitFor(() => {
      expect(paneState.tabList?.activeTabId).toBe(202);
      expect(paneState.snapshot?.tabId).toBe(202);
    });

    const pinRes = await paneClient.sendCommand({
      action: 'pin-tab',
      tabId: 101,
    });
    expect(pinRes.ack.ok).toBe(true);
    await vi.waitFor(() => {
      expect(paneState.tabList?.pinnedTabId).toBe(101);
      expect(paneState.tabList?.activeTabId).toBe(101);
      expect(paneState.snapshot?.tabId).toBe(101);
    });

    const source = {
      expectedEpisodeKey: 'ts-internals-01',
      expectedContentGeneration: 1,
      expectedSelectionGeneration: 0,
    };
    const seekToRes = await paneClient.sendCommand({
      action: 'seek-to',
      timeMs: 45_000,
    }, 101, source);
    expect(seekToRes.ack).toMatchObject({
      ok: true,
      appliedTimeMs: 45_000,
      paused: false,
    });
    expect(video1.currentTime).toBe(45);

    const seekRelRes = await paneClient.sendCommand({
      action: 'seek-relative',
      deltaMs: -5_000,
    }, 101, source);
    expect(seekRelRes.ack).toMatchObject({
      ok: true,
      appliedTimeMs: 40_000,
      paused: false,
    });
    expect(video1.currentTime).toBe(40);

    const togglePauseRes = await paneClient.sendCommand({
      action: 'toggle-play',
    }, 101, source);
    expect(togglePauseRes.ack).toMatchObject({
      ok: true,
      appliedTimeMs: 40_000,
      paused: true,
    });
    expect(video1.paused).toBe(true);

    const focusRes = await paneClient.sendCommand({
      action: 'focus-tab',
      tabId: 101,
    });
    expect(focusRes.ack).toMatchObject({
      ok: true,
      browserHint: 'tabbit',
    });
    expect(tabUpdates).toEqual([{ tabId: 101, active: true }]);
    expect(windowUpdates).toEqual([{ windowId: 10, focused: true }]);
    expect(focusBrowserApp).toHaveBeenCalledWith({
      browserHint: 'tabbit',
      peerPort: expect.any(Number),
      hubPort: addr.port,
    });

    focusBrowserApp.mockRejectedValueOnce(new Error('OS focus unavailable'));
    const failedFocus = await paneClient.sendCommand({ action: 'focus-tab', tabId: 101 });
    expect(failedFocus.ack).toMatchObject({
      ok: false,
      error: 'browser-focus-failed: OS focus unavailable',
    });

    tab1Bridge.destroy();
    await vi.waitFor(() => {
      expect(paneState.tabList?.pinnedTabId).toBeNull();
      expect(paneState.tabList?.activeTabId).toBe(202);
      expect(paneState.snapshot?.tabId).toBe(202);
    });

    tab2Bridge.destroy();
    await vi.waitFor(() => {
      expect(paneState.tabList?.tabs).toEqual([]);
      expect(paneState.tabList?.activeTabId).toBeNull();
    });
    await vi.waitFor(() => {
      expect(bgNodeSockets).toHaveLength(1);
      expect(bgNodeSockets[0].readyState).toBe(NodeWebSocket.CLOSED);
    });
  });

  it('restores only the pinned raw Chrome tab on a new route and clears it on release or close', async () => {
    const first = trackHub(new CompanionHub({ port: 0 }));
    const { port } = await first.start();
    const bus = new InMemoryChromePortBus();
    const session: Record<string, unknown> = {};
    const background = createCompanionBackgroundBridge({
      onConnect: bus.onConnect,
      storage: { get: async () => ({ [COMPANION_PORT_STORAGE_KEY]: port }) },
      sessionStorage: {
        get: async () => session,
        set: async (items) => { Object.assign(session, items); },
      },
      createWebSocket: (url) => {
        const ws = new NodeWebSocket(url, { origin: EXTENSION_ORIGIN });
        activeNodeSockets.add(ws);
        return wrapNodeWebSocket(ws);
      },
      reconnectDelaysMs: [20],
    });
    activeBgBridges.add(background);
    // Another browser is first in line for raw ID 10 in the original hub.
    const collision = new NodeWebSocket(`ws://127.0.0.1:${port}/ws?role=extension`, {
      origin: EXTENSION_ORIGIN,
    });
    activeNodeSockets.add(collision);
    const generation = { contentGeneration: 1, selectionGeneration: 0, clockGeneration: 1 };
    const source = {
      version: 1, type: 'content-snapshot', generation, selectionGuard: true, siteId: 'youtube',
      episodeKey: 'pinned', title: 'Show', lines: [], topLang: 'en', bottomLang: 'zh',
    };
    await new Promise<void>((resolve) => collision.once('open', resolve));
    collision.send(JSON.stringify({ ...source, type: 'session-snapshot', tabId: 10, episodeKey: 'other' }));
    await vi.waitFor(() => expect(first.getAgentHubState().activeSnapshot?.episodeKey).toBe('other'));

    const own = bus.connectFromTab(10, 1);
    const second = bus.connectFromTab(20, 1);
    const tick = {
      version: 1, type: 'content-tick', generation, timeMs: 10_000, paused: false,
      playbackRate: 1, sentAtEpochMs: Date.now(),
    };
    own.postMessage(source);
    own.postMessage(tick);
    second.postMessage({ ...source, episodeKey: 'second' });
    second.postMessage(tick);
    await vi.waitFor(() => expect(first.getAgentHubState().activeSnapshot?.episodeKey).toBe('second'));
    const route = first.getAgentHubState().tabList.tabs.find((tab) => tab.episodeKey === 'pinned')!.tabId;
    expect(route).not.toBe(10);
    expect(await first.dispatchLocalCommand({ action: 'pin-tab', tabId: route })).toMatchObject({ ok: true });
    const pin = () => Object.values(session)[0];
    await vi.waitFor(() => expect(pin()).toMatchObject({ tabId: 10 }));
    await first.stop();

    const successor = trackHub(new CompanionHub({ port }));
    await successor.start();
    await vi.waitFor(() => expect(successor.getAgentHubState().tabList).toMatchObject({
      pinnedTabId: 10, activeTabId: 10, tabs: [{ playing: true }, { playing: true }],
    }));
    expect(successor.getAgentHubState().activeSnapshot?.episodeKey).toBe('pinned');
    await successor.dispatchLocalCommand({ action: 'pin-tab', tabId: null });
    await vi.waitFor(() => expect(pin()).toMatchObject({ tabId: null }));
    expect(successor.getAgentHubState().tabList.activeTabId).toBe(20);
    await successor.dispatchLocalCommand({ action: 'pin-tab', tabId: 10 });
    await vi.waitFor(() => expect(pin()).toMatchObject({ tabId: 10 }));
    own.disconnect();
    await vi.waitFor(() => expect(successor.getAgentHubState().tabList).toMatchObject({
      pinnedTabId: null, activeTabId: 20,
    }));
    expect(pin()).toMatchObject({ tabId: null });
  });

  it('recovers automatically under 3000ms after a mid-stream Hub restart with a rotated session token', async () => {
    const hub1 = trackHub(
      new CompanionHub({
        port: 0,
        sessionToken: 'token-before-restart',
      }),
    );
    const addr = await hub1.start();
    let activeHub: CompanionHub | null = hub1;

    const portBus = new InMemoryChromePortBus();
    const bgBridge = createCompanionBackgroundBridge({
      onConnect: portBus.onConnect,
      storage: {
        get: async () => ({ [COMPANION_PORT_STORAGE_KEY]: addr.port }),
      },
      createWebSocket: (url) => {
        const ws = new NodeWebSocket(url, {
          headers: { Origin: EXTENSION_ORIGIN },
        });
        activeNodeSockets.add(ws);
        return wrapNodeWebSocket(ws);
      },
      reconnectDelaysMs: [100, 200, 400],
    });
    activeBgBridges.add(bgBridge);

    let paneStatus: PaneConnectionStatus = 'disconnected';
    let snapshotsReceived = 0;
    let latestSnapshot: SessionSnapshotMessage | null = null;
    let latestTick: PlaybackTickMessage | null = null;

    const paneClient = new CompanionPaneWsClient({
      createWebSocket: (url) => {
        const ws = new NodeWebSocket(url);
        activeNodeSockets.add(ws);
        return wrapNodeWebSocket(ws);
      },
      fetchBootstrap: async () => activeHub?.getBootstrapPayload(),
      reconnectDelaysMs: [100, 200, 400],
      onStatusChange: (status) => {
        paneStatus = status;
      },
      onSnapshot: (message) => {
        snapshotsReceived += 1;
        latestSnapshot = message;
      },
      onTick: (message) => {
        latestTick = message;
      },
    });
    activeClients.add(paneClient);
    paneClient.updateBootstrap(hub1.getBootstrapPayload());

    await vi.waitFor(() => {
      expect(paneStatus).toBe('connected');
    });

    const video = new FakeVideoElement(20, 400, false);
    const contentBridge = new CompanionContentBridge(
      {
        siteId: 'max',
        getVideo: () => video,
        getPlaybackTimeMs: () => video.currentTime * 1_000,
        getGeneration: () => ({
          contentGeneration: 1,
          selectionGeneration: 0,
          clockGeneration: 1,
        }),
      },
      {
        connectPort: () => portBus.connectFromTab(303, 30),
      },
    );
    activeContentBridges.add(contentBridge);

    contentBridge.syncSnapshot({
      enabled: true,
      siteId: 'max',
      title: 'Recovery Show',
      episodeKey: 'recovery-episode',
      generation: { contentGeneration: 1, selectionGeneration: 0, clockGeneration: 1 },
      topLang: 'en',
      bottomLang: 'zh-Hant',
      topCues: [
        { start: 18_000, end: 22_000, text: 'One way out!', language: 'en' },
      ],
      bottomCues: [
        {
          start: 18_000,
          end: 22_000,
          text: '只有一條出路！',
          language: 'zh-Hant',
        },
      ],
      topMachineTranslated: false,
      bottomMachineTranslated: false,
    });
    contentBridge.syncTick({
      generation: { contentGeneration: 1, selectionGeneration: 0, clockGeneration: 1 },
      timeMs: 20_000,
      paused: false,
      playbackRate: 1,
    });

    await vi.waitFor(() => {
      expect(latestSnapshot?.tabId).toBe(303);
      expect(latestTick?.timeMs).toBe(20_000);
    });

    const countBeforeRestart = snapshotsReceived;
    const restartStartedMs = performance.now();

    activeHub = null;
    await hub1.stop();
    activeHubs.delete(hub1);

    const hub2 = trackHub(
      new CompanionHub({
        port: addr.port,
        sessionToken: 'token-after-restart-rotated',
        bindRetries: 10,
        bindRetryDelayMs: 50,
      }),
    );
    await hub2.start();
    activeHub = hub2;

    await vi.waitFor(
      () => {
        expect(paneStatus).toBe('connected');
        expect(snapshotsReceived).toBeGreaterThan(countBeforeRestart);
        expect(latestSnapshot?.title).toBe('Recovery Show');
        expect(latestTick?.tabId).toBe(303);
      },
      { timeout: 3_000 },
    );

    const recoveryElapsedMs = performance.now() - restartStartedMs;
    expect(recoveryElapsedMs).toBeLessThan(3_000);

    const postRestartSeek = await paneClient.sendCommand({
      action: 'seek-to',
      timeMs: 77_000,
    }, 303, {
      expectedEpisodeKey: 'recovery-episode',
      expectedContentGeneration: 1,
      expectedSelectionGeneration: 0,
    });
    expect(postRestartSeek.ack).toMatchObject({
      ok: true,
      appliedTimeMs: 77_000,
      paused: false,
    });
    expect(video.currentTime).toBe(77);
  });
});
