import { setImmediate } from 'node:timers/promises';
import { App } from '@modelcontextprotocol/ext-apps';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { context } from '../../codex-plugin/ui/context';

import {
  COMPANION_PROTOCOL_VERSION,
  parseCompanionWireMessage,
  type CommandAckMessage,
  type CompanionGeneration,
  type OverlayControlMessage,
  type PaneLayoutMessage,
  type PlaybackTickMessage,
  type SessionSnapshotMessage,
  type TabClosedMessage,
  type TabListMessage,
} from '../../src/companion/protocol';
import {
  DuetSubPaneController,
  computeVideoDockSlotHeight,
} from '../../companion-core/ui/main';
import {
  PANE_QUERY_DEFAULT_LIMIT,
  PANE_QUERY_MAX_LIMIT,
  PANE_STATE_ATTRS,
  PANE_TEST_IDS,
  evaluatePaneActionPolicy,
  listAllowedPaneActions,
  queryPaneLines,
  type PaneActionPolicyState,
  type PaneAgentAction,
} from '../../companion-core/ui/selectors';
import {
  SCROLL_GUARD_PAUSE_MS,
  buildPaneWsUrl,
  clearManualScroll,
  computeCueProgressRatio,
  createScrollGuardState,
  formatTimestampMs,
  isAutoScrollPaused,
  markManualScroll,
  parsePaneBootstrapPayload,
  remainingScrollPauseMs,
  selectSubtitleDisplayMode,
  siteDisplayLabel,
  subtitleDisplayModeLabel,
  type PaneBootstrapPayload,
} from '../../companion-core/ui/state';
import {
  CompanionPaneWsClient,
  PANE_RECONNECT_DELAYS_MS,
  WS_READY_STATE_CLOSED,
  WS_READY_STATE_CONNECTING,
  WS_READY_STATE_OPEN,
  type PaneConnectionStatus,
  type WebSocketCloseEventLike,
  type WebSocketLike,
  type WebSocketMessageEventLike,
} from '../../companion-core/ui/ws-client';

const baseGen: CompanionGeneration = {
  contentGeneration: 1,
  selectionGeneration: 0,
  clockGeneration: 1,
};

function makeTabList(
  overrides: Partial<TabListMessage> = {},
): TabListMessage {
  return {
    version: COMPANION_PROTOCOL_VERSION,
    type: 'tab-list',
    tabs: [
      {
        tabId: 101,
        siteId: 'netflix',
        title: 'Dark S01E01',
        episodeKey: 'nf-80100172',
        playing: true,
        hasSubtitles: true,
      },
    ],
    activeTabId: 101,
    pinnedTabId: null,
    ...overrides,
  };
}

function makeSnapshot(
  overrides: Partial<SessionSnapshotMessage> = {},
): SessionSnapshotMessage {
  return {
    version: COMPANION_PROTOCOL_VERSION,
    type: 'session-snapshot',
    tabId: 101,
    siteId: 'netflix',
    title: 'Dark S01E01',
    episodeKey: 'nf-80100172',
    generation: baseGen,
    selectionGuard: true,
    topLang: 'de',
    bottomLang: 'zh-Hans',
    lines: [
      {
        id: 'line-0-1000-4000',
        startMs: 1_000,
        endMs: 4_000,
        topText: 'Die Frage ist nicht wo.',
        bottomText: '问题不在于在哪里。',
        machineTranslated: false,
      },
    ],
    ...overrides,
  };
}

function makeTick(
  overrides: Partial<PlaybackTickMessage> = {},
): PlaybackTickMessage {
  return {
    version: COMPANION_PROTOCOL_VERSION,
    type: 'playback-tick',
    tabId: 101,
    generation: baseGen,
    timeMs: 1_500,
    paused: false,
    playbackRate: 1,
    sentAtEpochMs: 1_700_000_000_000,
    ...overrides,
  };
}

function makeBootstrap(
  overrides: Partial<PaneBootstrapPayload> = {},
): PaneBootstrapPayload {
  return {
    wsUrl: 'ws://127.0.0.1:47821/ws?role=pane',
    sessionToken: 'token-initial-abc',
    port: 47821,
    tabList: makeTabList(),
    activeSnapshot: makeSnapshot(),
    activeTick: makeTick(),
    ...overrides,
  };
}

class FakeWebSocket implements WebSocketLike {
  readonly url: string;
  readyState: number = WS_READY_STATE_CONNECTING;
  readonly sentFrames: string[] = [];
  closeCalls = 0;

  private readonly openListeners: Array<() => void> = [];
  private readonly messageListeners: Array<
    (event: WebSocketMessageEventLike) => void
  > = [];
  private readonly errorListeners: Array<() => void> = [];
  private readonly closeListeners: Array<
    (event: WebSocketCloseEventLike) => void
  > = [];

  constructor(url: string) {
    this.url = url;
  }

  send(data: string): void {
    if (this.readyState !== WS_READY_STATE_OPEN) {
      throw new Error('Socket is not open');
    }
    this.sentFrames.push(data);
  }

  close(code = 1000, reason = ''): void {
    this.closeCalls += 1;
    if (this.readyState === WS_READY_STATE_CLOSED) return;
    this.readyState = WS_READY_STATE_CLOSED;
    for (const listener of [...this.closeListeners]) {
      listener({ code, reason });
    }
  }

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
  addEventListener(
    ...args:
      | ['open', () => void]
      | ['message', (event: WebSocketMessageEventLike) => void]
      | ['error', () => void]
      | ['close', (event: WebSocketCloseEventLike) => void]
  ): void {
    switch (args[0]) {
      case 'open':
        this.openListeners.push(args[1]);
        break;
      case 'message':
        this.messageListeners.push(args[1]);
        break;
      case 'error':
        this.errorListeners.push(args[1]);
        break;
      case 'close':
        this.closeListeners.push(args[1]);
        break;
    }
  }

  emitOpen(): void {
    this.readyState = WS_READY_STATE_OPEN;
    for (const listener of [...this.openListeners]) {
      listener();
    }
  }

  emitMessage(data: unknown): void {
    for (const listener of [...this.messageListeners]) {
      listener({ data });
    }
  }

  emitJson(payload: unknown): void {
    this.emitMessage(JSON.stringify(payload));
  }

  emitError(): void {
    for (const listener of [...this.errorListeners]) {
      listener();
    }
  }

  emitClose(code = 1006, reason = ''): void {
    this.readyState = WS_READY_STATE_CLOSED;
    for (const listener of [...this.closeListeners]) {
      listener({ code, reason });
    }
  }
}

describe('pane UI state helpers', () => {
  it('parses valid bootstrap payloads with populated and null active fields', () => {
    const full = makeBootstrap();
    expect(parsePaneBootstrapPayload(full)).toEqual(full);

    const idle = makeBootstrap({
      tabList: makeTabList({ tabs: [], activeTabId: null }),
      activeSnapshot: null,
      activeTick: null,
    });
    expect(parsePaneBootstrapPayload(idle)).toEqual(idle);
  });

  it('rejects invalid bootstrap payloads at the boundary', () => {
    const valid = makeBootstrap();

    expect(parsePaneBootstrapPayload(null)).toBeUndefined();
    expect(parsePaneBootstrapPayload(undefined)).toBeUndefined();
    expect(parsePaneBootstrapPayload([])).toBeUndefined();
    expect(parsePaneBootstrapPayload({ ...valid, sessionToken: '' })).toBeUndefined();
    expect(
      parsePaneBootstrapPayload({ ...valid, sessionToken: '   ' }),
    ).toBeUndefined();
    expect(
      parsePaneBootstrapPayload({ ...valid, wsUrl: 'http://127.0.0.1:47821/ws' }),
    ).toBeUndefined();
    expect(
      parsePaneBootstrapPayload({ ...valid, wsUrl: 'not-a-url' }),
    ).toBeUndefined();
    expect(parsePaneBootstrapPayload({ ...valid, port: 0 })).toBeUndefined();
    expect(
      parsePaneBootstrapPayload({ ...valid, port: 70_000 }),
    ).toBeUndefined();
    expect(parsePaneBootstrapPayload({ ...valid, port: 47821.5 })).toBeUndefined();
    expect(
      parsePaneBootstrapPayload({ ...valid, tabList: makeTick() }),
    ).toBeUndefined();
    expect(
      parsePaneBootstrapPayload({
        ...valid,
        tabList: { ...valid.tabList, version: 2 },
      }),
    ).toBeUndefined();
    expect(
      parsePaneBootstrapPayload({ ...valid, activeSnapshot: makeTick() }),
    ).toBeUndefined();
    expect(
      parsePaneBootstrapPayload({
        ...valid,
        activeSnapshot: { ...makeSnapshot(), lines: [{ bad: true }] },
      }),
    ).toBeUndefined();
    expect(
      parsePaneBootstrapPayload({ ...valid, activeTick: makeSnapshot() }),
    ).toBeUndefined();
    expect(
      parsePaneBootstrapPayload({
        ...valid,
        activeTick: { ...makeTick(), playbackRate: 0 },
      }),
    ).toBeUndefined();
  });

  it('selects any requested subtitle mode directly and ignores unknown selections', () => {
    expect(selectSubtitleDisplayMode('bilingual', 'bottom-only')).toBe('bottom-only');
    expect(selectSubtitleDisplayMode('bottom-only', 'top-only')).toBe('top-only');
    expect(selectSubtitleDisplayMode('top-only', 'bilingual')).toBe('bilingual');
    expect(selectSubtitleDisplayMode('top-only', 'top-only')).toBe('top-only');
    expect(selectSubtitleDisplayMode('bottom-only', 'invalid')).toBe('bottom-only');
    expect(selectSubtitleDisplayMode('top-only', undefined)).toBe('top-only');

    expect(subtitleDisplayModeLabel('bilingual')).toBe('双语');
    expect(subtitleDisplayModeLabel('top-only')).toBe('仅原文');
    expect(subtitleDisplayModeLabel('bottom-only')).toBe('仅译文');
  });

  it.each([
    [500, 1_000, 3_000, 0],
    [1_000, 1_000, 3_000, 0],
    [1_500, 1_000, 3_000, 0.25],
    [3_000, 1_000, 3_000, 1],
    [4_000, 1_000, 3_000, 1],
    [1_500, 1_000, 1_000, 0],
    [1_500, 2_000, 1_000, 0],
    [NaN, 1_000, 3_000, 0],
    [1_500, 1_000, Infinity, 0],
  ])('computes cue progress at %s ms for [%s, %s] as %s', (now, start, end, ratio) => {
    expect(computeCueProgressRatio(now, start, end)).toBe(ratio);
  });

  it('formats timestamps, resolves site labels, and builds WS URLs', () => {
    expect(formatTimestampMs(0)).toBe('00:00');
    expect(formatTimestampMs(-500)).toBe('00:00');
    expect(formatTimestampMs(Number.NaN)).toBe('00:00');
    expect(formatTimestampMs(5_400)).toBe('00:05');
    expect(formatTimestampMs(65_000)).toBe('01:05');
    expect(formatTimestampMs(3_599_999)).toBe('59:59');
    expect(formatTimestampMs(3_600_000)).toBe('1:00:00');
    expect(formatTimestampMs(3_661_000)).toBe('1:01:01');

    expect(siteDisplayLabel('netflix')).toBe('Netflix');
    expect(siteDisplayLabel('max')).toBe('Max');
    expect(siteDisplayLabel('disneyplus')).toBe('Disney+');
    expect(siteDisplayLabel('youtube')).toBe('YouTube');
    expect(siteDisplayLabel('primevideo')).toBe('Prime Video');

    expect(
      buildPaneWsUrl('ws://127.0.0.1:47821/ws?role=pane', 'tok+1/2='),
    ).toBe('ws://127.0.0.1:47821/ws?role=pane&token=tok%2B1%2F2%3D');
    expect(buildPaneWsUrl('ws://127.0.0.1:47821/ws', 'abc')).toBe(
      'ws://127.0.0.1:47821/ws?token=abc',
    );
    expect(
      buildPaneWsUrl('ws://127.0.0.1:47821/ws?role=pane&token=old', 'new'),
    ).toBe('ws://127.0.0.1:47821/ws?role=pane&token=new');
  });

  it('enforces 4000ms manual scroll pause, resets on continued wheel activity, auto-resumes, and cancels cleanly', () => {
    const initial = createScrollGuardState();
    expect(isAutoScrollPaused(initial, 1_000)).toBe(false);
    expect(remainingScrollPauseMs(initial, 1_000)).toBe(0);

    const paused = markManualScroll(initial, 1_000);
    expect(isAutoScrollPaused(paused, 1_000)).toBe(true);
    expect(remainingScrollPauseMs(paused, 1_000)).toBe(SCROLL_GUARD_PAUSE_MS);
    expect(isAutoScrollPaused(paused, 4_999)).toBe(true);
    expect(remainingScrollPauseMs(paused, 4_999)).toBe(1);
    expect(isAutoScrollPaused(paused, 5_000)).toBe(false);
    expect(remainingScrollPauseMs(paused, 5_000)).toBe(0);

    const extended = markManualScroll(paused, 3_500);
    expect(isAutoScrollPaused(extended, 5_000)).toBe(true);
    expect(remainingScrollPauseMs(extended, 5_000)).toBe(2_500);
    expect(isAutoScrollPaused(extended, 7_499)).toBe(true);
    expect(isAutoScrollPaused(extended, 7_500)).toBe(false);

    const cleared = clearManualScroll(extended);
    expect(isAutoScrollPaused(cleared, 3_600)).toBe(false);
    expect(remainingScrollPauseMs(cleared, 3_600)).toBe(0);
  });
});

describe('CompanionPaneWsClient', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('connects with token query param, routes incoming messages, answers ping with pong, and tracks command RTT', async () => {
    vi.useFakeTimers();
    let clockNow = 10_000;
    const sockets: FakeWebSocket[] = [];
    const statuses: PaneConnectionStatus[] = [];
    const tabLists: TabListMessage[] = [];
    const snapshots: SessionSnapshotMessage[] = [];
    const ticks: PlaybackTickMessage[] = [];
    const closedTabs: TabClosedMessage[] = [];
    const acks: CommandAckMessage[] = [];

    const client = new CompanionPaneWsClient({
      createWebSocket: (url) => {
        const ws = new FakeWebSocket(url);
        sockets.push(ws);
        return ws;
      },
      nowMs: () => clockNow,
      onStatusChange: (status) => statuses.push(status),
      onTabList: (msg) => tabLists.push(msg),
      onSnapshot: (msg) => snapshots.push(msg),
      onTick: (msg) => ticks.push(msg),
      onTabClosed: (msg) => closedTabs.push(msg),
      onCommandAck: (msg) => acks.push(msg),
    });

    client.updateBootstrap(makeBootstrap());
    expect(sockets).toHaveLength(1);
    expect(sockets[0].url).toBe(
      'ws://127.0.0.1:47821/ws?role=pane&token=token-initial-abc',
    );
    expect(statuses).toEqual(['connecting']);

    sockets[0].emitOpen();
    expect(statuses).toEqual(['connecting', 'connected']);
    expect(client.getStatus()).toBe('connected');

    const incomingTabList = makeTabList({ pinnedTabId: 101 });
    const incomingSnapshot = makeSnapshot();
    const incomingTick = makeTick({ timeMs: 2_300 });
    const incomingClosed: TabClosedMessage = {
      version: COMPANION_PROTOCOL_VERSION,
      type: 'tab-closed',
      tabId: 999,
    };

    sockets[0].emitMessage('not-json');
    sockets[0].emitJson({ version: 99, type: 'tab-list' });
    sockets[0].emitJson(incomingTabList);
    sockets[0].emitJson(incomingSnapshot);
    sockets[0].emitJson(incomingTick);
    sockets[0].emitJson(incomingClosed);

    expect(tabLists).toEqual([incomingTabList]);
    expect(snapshots).toEqual([incomingSnapshot]);
    expect(ticks).toEqual([incomingTick]);
    expect(closedTabs).toEqual([incomingClosed]);

    sockets[0].emitJson({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'ping',
      sentAtEpochMs: 1_700_000_001_234,
    });
    expect(sockets[0].sentFrames).toHaveLength(1);
    expect(parseCompanionWireMessage(JSON.parse(sockets[0].sentFrames[0]))).toEqual({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'pong',
      sentAtEpochMs: 1_700_000_001_234,
    });

    const commandPromise = client.sendCommand(
      { action: 'seek-to', timeMs: 1_000 },
      101,
      { expectedEpisodeKey: 'episode-101', expectedContentGeneration: 2 },
    );
    expect(sockets[0].sentFrames).toHaveLength(2);
    const sentCommand = parseCompanionWireMessage(
      JSON.parse(sockets[0].sentFrames[1]),
    );
    expect(sentCommand?.type).toBe('companion-command');
    if (sentCommand?.type !== 'companion-command') {
      throw new Error('Expected companion-command frame');
    }
    expect(sentCommand.action).toBe('seek-to');
    expect(sentCommand.targetTabId).toBe(101);
    expect(sentCommand.expectedEpisodeKey).toBe('episode-101');
    expect(sentCommand.expectedContentGeneration).toBe(2);

    clockNow += 37;
    const ackFrame: CommandAckMessage = {
      version: COMPANION_PROTOCOL_VERSION,
      type: 'command-ack',
      cmdId: sentCommand.cmdId,
      ok: true,
      appliedTimeMs: 1_000,
      paused: false,
      handledAtEpochMs: 1_700_000_002_000,
    };
    sockets[0].emitJson(ackFrame);

    const result = await commandPromise;
    expect(result).toEqual({ ack: ackFrame, rttMs: 37 });
    expect(acks).toEqual([ackFrame]);

    const failCmdPromise = client.sendCommand({ action: 'focus-tab', tabId: 404 });
    const failSent = parseCompanionWireMessage(
      JSON.parse(sockets[0].sentFrames[2]),
    );
    if (failSent?.type !== 'companion-command') {
      throw new Error('Expected companion-command frame');
    }
    clockNow += 12;
    const errorAck: CommandAckMessage = {
      version: COMPANION_PROTOCOL_VERSION,
      type: 'command-ack',
      cmdId: failSent.cmdId,
      ok: false,
      handledAtEpochMs: 1_700_000_002_100,
      error: 'Target tab closed',
    };
    sockets[0].emitJson(errorAck);
    expect(await failCmdPromise).toEqual({ ack: errorAck, rttMs: 12 });

    const timeoutPromise = client.sendCommand({ action: 'toggle-play' });
    const timeoutExpectation = expect(timeoutPromise).rejects.toThrow(
      /timed out/i,
    );
    await vi.advanceTimersByTimeAsync(5_000);
    await timeoutExpectation;

    client.dispose();
    expect(client.getStatus()).toBe('disconnected');
    await expect(
      client.sendCommand({ action: 'toggle-play' }),
    ).rejects.toThrow(/disposed/i);
  });

  it('reconnects with bounded backoff and refreshes rotated sessionToken via fetchBootstrap after server restart', async () => {
    vi.useFakeTimers();
    const sockets: FakeWebSocket[] = [];
    const statuses: PaneConnectionStatus[] = [];

    let bootstrapCalls = 0;
    const client = new CompanionPaneWsClient({
      createWebSocket: (url) => {
        const ws = new FakeWebSocket(url);
        sockets.push(ws);
        return ws;
      },
      fetchBootstrap: async () => {
        bootstrapCalls += 1;
        if (bootstrapCalls === 1) {
          throw new Error('MCP server restarting');
        }
        if (bootstrapCalls <= 4) {
          return undefined;
        }
        return makeBootstrap({
          wsUrl: 'ws://127.0.0.1:47829/ws?role=pane',
          sessionToken: 'token-rotated-xyz',
          port: 47829,
        });
      },
      onStatusChange: (status) => statuses.push(status),
    });

    client.updateBootstrap(makeBootstrap());
    sockets[0].emitOpen();

    sockets[0].emitError();
    sockets[0].emitClose(1006);
    expect(client.getStatus()).toBe('reconnecting');
    expect(sockets).toHaveLength(1);

    const expectedDelays = [...PANE_RECONNECT_DELAYS_MS, 1_500];
    for (let i = 0; i < expectedDelays.length; i += 1) {
      const delay = expectedDelays[i];
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(sockets).toHaveLength(i + 1);

      await vi.advanceTimersByTimeAsync(1);
      expect(sockets).toHaveLength(i + 2);

      if (i < expectedDelays.length - 1) {
        sockets[i + 1].emitClose(1006);
      }
    }

    const recoveredSocket = sockets[sockets.length - 1];
    expect(recoveredSocket.url).toBe(
      'ws://127.0.0.1:47829/ws?role=pane&token=token-rotated-xyz',
    );
    recoveredSocket.emitOpen();
    expect(client.getStatus()).toBe('connected');

    recoveredSocket.emitClose(1006);
    await vi.advanceTimersByTimeAsync(PANE_RECONNECT_DELAYS_MS[0]);
    expect(sockets).toHaveLength(expectedDelays.length + 2);
    expect(statuses[statuses.length - 1]).toBe('reconnecting');

    client.dispose();
  });

  it('keeps identical bootstrap connections alive, switches on rotated bootstrap, and rejects pending commands on dispose', async () => {
    vi.useFakeTimers();
    const sockets: FakeWebSocket[] = [];

    const client = new CompanionPaneWsClient({
      createWebSocket: (url) => {
        const ws = new FakeWebSocket(url);
        sockets.push(ws);
        return ws;
      },
    });

    const initial = makeBootstrap();
    client.updateBootstrap(initial);
    sockets[0].emitOpen();

    client.updateBootstrap(makeBootstrap());
    expect(sockets).toHaveLength(1);
    expect(sockets[0].closeCalls).toBe(0);

    client.updateBootstrap(makeBootstrap({ sessionToken: 'token-fresh-2' }));
    expect(sockets).toHaveLength(2);
    expect(sockets[0].closeCalls).toBe(1);
    expect(sockets[1].url).toBe(
      'ws://127.0.0.1:47821/ws?role=pane&token=token-fresh-2',
    );
    sockets[1].emitOpen();

    const pending = client.sendCommand({ action: 'seek-relative', deltaMs: -5_000 });
    const pendingExpectation = expect(pending).rejects.toThrow(/disposed/i);
    client.dispose();
    await pendingExpectation;

    expect(sockets[1].closeCalls).toBe(1);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(sockets).toHaveLength(2);
  });

  it('sends and receives pane-layout and overlay-control frames', () => {
    const sockets: FakeWebSocket[] = [];
    const layouts: PaneLayoutMessage[] = [];
    const controls: OverlayControlMessage[] = [];

    const client = new CompanionPaneWsClient({
      createWebSocket: (url) => {
        const ws = new FakeWebSocket(url);
        sockets.push(ws);
        return ws;
      },
      onPaneLayout: (msg) => layouts.push(msg),
      onOverlayControl: (msg) => controls.push(msg),
    });

    client.updateBootstrap(makeBootstrap());
    expect(
      client.sendPaneLayout({
        dockSlotVisible: false,
        dockEnabled: true,
        paneWidth: 320,
        slotTopOffset: 60,
        slotInsetX: 8,
      }),
    ).toBe(false);

    sockets[0].emitOpen();
    expect(
      client.sendPaneLayout({
        dockSlotVisible: true,
        dockEnabled: true,
        paneWidth: 340,
        slotTopOffset: 64,
        slotInsetX: 8,
      }),
    ).toBe(true);
    expect(
      client.sendOverlayControl({ toggleVisible: true, dockEnabled: true }),
    ).toBe(true);

    expect(
      sockets[0].sentFrames.map((frame) =>
        parseCompanionWireMessage(JSON.parse(frame)),
      ),
    ).toEqual([
      {
        version: COMPANION_PROTOCOL_VERSION,
        type: 'pane-layout',
        dockSlotVisible: true,
        dockEnabled: true,
        paneWidth: 340,
        slotTopOffset: 64,
        slotInsetX: 8,
      },
      {
        version: COMPANION_PROTOCOL_VERSION,
        type: 'overlay-control',
        toggleVisible: true,
        dockEnabled: true,
      },
    ]);

    const incomingLayout: PaneLayoutMessage = {
      version: COMPANION_PROTOCOL_VERSION,
      type: 'pane-layout',
      dockSlotVisible: false,
      dockEnabled: false,
      paneWidth: 300,
      slotTopOffset: 56,
      slotInsetX: 8,
    };
    const incomingControl: OverlayControlMessage = {
      version: COMPANION_PROTOCOL_VERSION,
      type: 'overlay-control',
      dockStatus: 'undocked',
      overlayVisible: true,
    };
    sockets[0].emitJson(incomingLayout);
    sockets[0].emitJson(incomingControl);
    expect(layouts).toEqual([incomingLayout]);
    expect(controls).toEqual([incomingControl]);

    client.dispose();
  });
});

class FakeClassList {
  private readonly set = new Set<string>();
  add(...tokens: string[]): void {
    for (const t of tokens) this.set.add(t);
  }
  remove(...tokens: string[]): void {
    for (const t of tokens) this.set.delete(t);
  }
  toggle(token: string, force?: boolean): boolean {
    if (force === true) {
      this.set.add(token);
      return true;
    }
    if (force === false) {
      this.set.delete(token);
      return false;
    }
    if (this.set.has(token)) {
      this.set.delete(token);
      return false;
    }
    this.set.add(token);
    return true;
  }
  replace(oldToken: string, newToken: string): void {
    this.set.delete(oldToken);
    this.set.add(newToken);
  }
  contains(token: string): boolean {
    return this.set.has(token);
  }
}

class FakeElement {
  readonly tagName: string;
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, string> = {};
  readonly attributes = new Map<string, string>();
  readonly children: FakeElement[] = [];
  readonly classList = new FakeClassList();
  id = '';
  className = '';
  type = '';
  title = '';
  value = '';
  selected = false;
  disabled = false;
  hidden = false;
  onclick?: () => void;
  tabIndex = 0;
  textContent = '';
  scrollTop = 0;
  clientHeight = 400;
  rectWidth = 340;
  rectHeight = 60;
  private readonly listeners = new Map<string, Array<(event: unknown) => void>>();

  constructor(tagName: string) {
    this.tagName = tagName.toLowerCase();
  }

  append(...nodes: Array<FakeElement | string>): void {
    for (const node of nodes) {
      if (typeof node === 'string') {
        this.textContent += node;
      } else if (node.tagName === '#fragment') {
        this.children.push(...node.children);
      } else {
        this.children.push(node);
      }
    }
  }

  appendChild(node: FakeElement): FakeElement {
    this.append(node);
    return node;
  }

  replaceChildren(...nodes: Array<FakeElement | string>): void {
    this.children.length = 0;
    this.append(...nodes);
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  addEventListener(type: string, cb: (event: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(cb);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, cb: (event: unknown) => void): void {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(cb);
    if (idx >= 0) list.splice(idx, 1);
  }

  dispatchEvent(type: string, event: Record<string, unknown> = {}): void {
    for (const cb of this.listeners.get(type) ?? []) {
      cb({
        target: this,
        preventDefault() {},
        stopPropagation() {},
        ...event,
      });
    }
  }

  click(): void {
    if (this.disabled) return;
    this.onclick?.();
    this.dispatchEvent('click');
  }

  scrollTo({ top }: { top: number }): void {
    this.scrollTop = top;
  }

  getBoundingClientRect() {
    return {
      top: 0,
      left: 0,
      bottom: this.rectHeight,
      right: this.rectWidth,
      width: this.rectWidth,
      height: this.rectHeight,
    };
  }
}

function collectDomElements(root: FakeElement): FakeElement[] {
  const result: FakeElement[] = [root];
  for (const child of root.children) {
    result.push(...collectDomElements(child));
  }
  return result;
}

function installFakePaneDom() {
  vi.stubGlobal('navigator', { languages: ['zh-CN'] });
  const createdTags: string[] = [];
  const createdElements: FakeElement[] = [];
  const resizeCallbacks: Array<{
    cb: (entries: Array<{ contentRect: { width: number; height: number } }>) => void;
    target?: FakeElement;
  }> = [];

  class FakeResizeObserver {
    private readonly record: {
      cb: (entries: Array<{ contentRect: { width: number; height: number } }>) => void;
      target?: FakeElement;
    };
    constructor(
      cb: (entries: Array<{ contentRect: { width: number; height: number } }>) => void,
    ) {
      this.record = { cb };
      resizeCallbacks.push(this.record);
    }
    observe(target: FakeElement): void {
      this.record.target = target;
    }
    disconnect(): void {}
  }

  const docElement = new FakeElement('html');
  vi.stubGlobal('document', {
    documentElement: docElement,
    readyState: 'complete',
    createElement(tag: string) {
      createdTags.push(tag.toLowerCase());
      const el = new FakeElement(tag);
      createdElements.push(el);
      return el;
    },
    createElementNS(_ns: string, tag: string) {
      createdTags.push(tag.toLowerCase());
      const el = new FakeElement(tag);
      createdElements.push(el);
      return el;
    },
    createDocumentFragment() {
      return new FakeElement('#fragment');
    },
    getElementById: () => null,
  });
  vi.stubGlobal('window', {
    matchMedia: () => ({ matches: false }),
    addEventListener() {},
    removeEventListener() {},
  });
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('cancelAnimationFrame', () => {});

  const root = new FakeElement('div');
  root.id = 'app';
  return { root, createdTags, createdElements, resizeCallbacks };
}

describe('DuetSubPaneController watch mode UI', () => {
  afterEach(() => {
    delete (globalThis as Record<string, unknown>).__DUETSUB_STANDALONE_BOOTSTRAP__;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('warns on missing playback guards, blocks PiP and restores it on an otherwise identical snapshot', async () => {
    const { root, createdElements } = installFakePaneDom();
    const ws = new FakeWebSocket('ws://localhost');
    globalThis.__DUETSUB_STANDALONE_BOOTSTRAP__ = makeBootstrap({
      activeSnapshot: makeSnapshot({ selectionGuard: undefined }),
    });
    const controller = new DuetSubPaneController(root as unknown as HTMLElement, {
      createWebSocket: () => ws,
    });
    await controller.start();
    ws.emitOpen();
    const banner = createdElements.find((el) => el.id === 'video-dock-banner')!;
    const text = createdElements.find((el) => el.className === 'video-dock-banner-text')!;
    const pip = createdElements.find((el) => el.dataset.action === 'pip')!;
    const locale = createdElements.find((el) => el.className === 'ds-language')!;
    const before = ws.sentFrames.length;
    expect(banner.hidden).toBe(false);
    expect(text.textContent).toContain('更新 Chrome 中的 DuetSub');
    expect(pip.disabled).toBe(true);
    pip.dispatchEvent('click', { isTrusted: true });
    const agent = window.__DUETSUB_PANE_AGENT__!;
    expect(agent.snapshot().allowedActions).not.toContain('prompt-pip');
    expect((await agent.act({ type: 'prompt-pip' })).ok).toBe(false);
    locale.value = 'ja';
    locale.dispatchEvent('change');
    expect(text.textContent).toContain('再読み込み');
    locale.value = 'ko';
    locale.dispatchEvent('change');
    expect(text.textContent).toContain('새로고침');
    expect(ws.sentFrames).toHaveLength(before);
    ws.emitJson(makeSnapshot());
    expect(banner.hidden).toBe(true);
    expect(pip.disabled).toBe(false);
    expect(agent.snapshot().allowedActions).toContain('prompt-pip');
    pip.dispatchEvent('click', { isTrusted: true });
    expect(JSON.parse(ws.sentFrames.at(-1)!)).toMatchObject({ docking: { kind: 'request' } });
    controller.dispose();
  });

  it('changes UI labels in place and preserves the active subtitle, mode and connection', async () => {
    const { root, createdElements } = installFakePaneDom();
    vi.stubGlobal('navigator', { languages: ['en-US', 'ja-JP'] });
    const ws = new FakeWebSocket('ws://localhost');
    globalThis.__DUETSUB_STANDALONE_BOOTSTRAP__ = makeBootstrap();
    const controller = new DuetSubPaneController(root as unknown as HTMLElement, {
      createWebSocket: () => ws,
    });
    await controller.start();
    ws.emitOpen();
    const locale = createdElements.find((el) => el.className === 'ds-language')!;
    const mode = createdElements.find((el) => el.dataset.displayMode === 'top-only')!;
    const line = createdElements.find((el) => el.dataset.lineId)!;
    const status = createdElements.find((el) => el.className === 'status-dot')!;
    expect(document.documentElement.lang).toBe('ja');
    expect(mode.textContent).toBe('原文のみ');
    expect(status.title).toBe('接続済み');
    mode.click();
    const before = ws.sentFrames.length;
    locale.value = 'ko';
    locale.dispatchEvent('change');
    expect(document.documentElement.lang).toBe('ko');
    expect(mode.getAttribute('aria-label')).toBe('원문만');
    expect(status.title).toBe('연결됨');
    expect(collectDomElements(root).find((el) => el.dataset.lineId)).toBe(line);
    expect(window.__DUETSUB_PANE_AGENT__!.snapshot().displayMode).toBe('top-only');
    expect(ws.sentFrames).toHaveLength(before);
    expect(ws.closeCalls).toBe(0);
    controller.dispose();
  });

  it('renders zero video/canvas/iframe elements, sizes/collapses dock slot, shows narrow/undocked banners, and dispatches watch controls', async () => {
    const { root, createdTags, createdElements, resizeCallbacks } = installFakePaneDom();

    const sockets: FakeWebSocket[] = [];
    globalThis.__DUETSUB_STANDALONE_BOOTSTRAP__ = makeBootstrap({
      activeTick: makeTick({ pip: { active: false } }),
    });

    const controller = new DuetSubPaneController(root as unknown as HTMLElement, {
      createWebSocket: (url) => {
        const ws = new FakeWebSocket(url);
        sockets.push(ws);
        return ws;
      },
    });
    await controller.start();

    expect(sockets).toHaveLength(1);
    sockets[0].emitOpen();

    // Structural invariant: ZERO <video>, <canvas>, or <iframe> elements anywhere in the pane.
    expect(createdTags).not.toContain('video');
    expect(createdTags).not.toContain('canvas');
    expect(createdTags).not.toContain('iframe');

    const slot = createdElements.find((el) => el.id === 'video-dock-slot');
    const banner = createdElements.find((el) => el.id === 'video-dock-banner');
    const bannerText = createdElements.find((el) => el.className === 'video-dock-banner-text');
    const redockBtn = createdElements.find((el) => el.className === 'video-dock-redock-btn');
    const pipBtn = createdElements.find((el) => el.dataset.action === 'pip');
    const dockBtn = createdElements.find((el) => el.dataset.action === 'dock');
    const overlayBtn = createdElements.find((el) => el.dataset.action === 'overlay');
    const shell = createdElements.find((el) => el.className === 'pane-shell');
    const shellObserver = resizeCallbacks.find((r) => r.target === shell);

    expect(slot?.hidden).toBe(true);
    expect(banner?.hidden).toBe(true);
    expect(pipBtn?.textContent).toBe('画中画并吸附');
    expect(dockBtn?.hidden).toBe(true);
    expect(overlayBtn?.textContent).toBe('字幕条');

    // Initial pane-layout sent on connect.
    const sentMessages = () =>
      sockets[0].sentFrames
        .map((frame) => parseCompanionWireMessage(JSON.parse(frame)))
        .filter((m) => m !== undefined);

    expect(sentMessages().filter((m) => m.type === 'pane-layout')).toEqual([
      {
        version: COMPANION_PROTOCOL_VERSION,
        type: 'pane-layout',
        dockSlotVisible: false,
        dockEnabled: true,
        paneWidth: 340,
        slotTopOffset: 60,
        slotInsetX: 8,
      },
    ]);

    // Reserve the slot before handing focus to Chrome.
    pipBtn?.dispatchEvent('click', { isTrusted: true });
    const marker = slot?.getAttribute('aria-label');
    expect(sentMessages().at(-1)).toMatchObject({ docking: { kind: 'request', marker } });
    sockets[0].emitJson({ version: 1, type: 'overlay-control', docking: { kind: 'accepted', marker, claim: 1 } });
    await Promise.resolve();
    expect(sentMessages().at(-1)).toMatchObject({
      type: 'companion-command',
      action: 'prompt-pip',
      targetTabId: 101,
    });

    // Activate PiP (16:9) -> dock slot opens with height max(160, round((340 - 16)/(16/9))) = 182px.
    expect(computeVideoDockSlotHeight(340, 16 / 9)).toBe(182);
    expect(computeVideoDockSlotHeight(280, 16 / 9)).toBe(160);
    sockets[0].emitJson(makeTick({ pip: { active: true, aspectRatio: 16 / 9 } }));

    expect(slot?.hidden).toBe(false);
    expect(slot?.style.height).toBe('182px');
    expect(banner?.hidden).toBe(true);
    expect(pipBtn?.textContent).toBe('关画中画');
    expect(dockBtn?.hidden).toBe(false);
    expect(dockBtn?.getAttribute('aria-pressed')).toBe('true');

    // Width jitter <= 2px does not send a new pane-layout.
    const layoutCountBeforeJitter = sentMessages().filter((m) => m.type === 'pane-layout').length;
    if (shell) shell.rectWidth = 342;
    shellObserver?.cb([{ contentRect: { width: 342, height: 600 } }]);
    expect(sentMessages().filter((m) => m.type === 'pane-layout')).toHaveLength(
      layoutCountBeforeJitter,
    );

    // Narrow pane (< 280px) collapses dock slot and shows narrow-pane hint.
    if (shell) shell.rectWidth = 260;
    shellObserver?.cb([{ contentRect: { width: 260, height: 600 } }]);
    expect(slot?.hidden).toBe(true);
    expect(banner?.hidden).toBe(false);
    expect(bannerText?.textContent).toBe('拉宽侧栏至 ≥280px 以吸附');
    expect(redockBtn?.hidden).toBe(true);
    expect(sentMessages().filter((m) => m.type === 'pane-layout').at(-1)).toMatchObject({
      dockSlotVisible: false,
      paneWidth: 260,
    });

    // Collapsed / hidden pane (0px) also clears dockSlotVisible so PiP does not dock over hidden views.
    if (shell) shell.rectWidth = 0;
    shellObserver?.cb([{ contentRect: { width: 0, height: 0 } }]);
    expect(slot?.hidden).toBe(true);
    expect(sentMessages().filter((m) => m.type === 'pane-layout').at(-1)).toMatchObject({
      dockSlotVisible: false,
      paneWidth: 0,
    });

    // Passive resize cannot resume after the slot was lost.
    if (shell) shell.rectWidth = 340;
    shellObserver?.cb([{ contentRect: { width: 340, height: 600 } }]);
    expect(slot?.hidden).toBe(true);
    dockBtn?.dispatchEvent('click', { isTrusted: true });
    const second = slot?.getAttribute('aria-label');
    expect(second).not.toEqual(marker);
    sockets[0].emitJson({ version: 1, type: 'overlay-control', docking: { kind: 'accepted', marker: second, claim: 2 } });
    sockets[0].emitJson({
      version: 1, type: 'overlay-control', dockStatus: 'undocked', overlayVisible: true,
      docking: { kind: 'renew', marker: second, claim: 2 },
    });
    expect(slot?.hidden).toBe(true);
    expect(banner?.hidden).toBe(false);
    expect(bannerText?.textContent).toBe('画中画已自由悬浮');
    expect(redockBtn?.hidden).toBe(false);
    expect(overlayBtn?.getAttribute('aria-pressed')).toBe('true');
    redockBtn?.dispatchEvent('click', { isTrusted: true });
    expect(sentMessages().at(-1)).toMatchObject({ docking: { kind: 'request' } });
    expect(slot?.hidden).toBe(false);
    dockBtn?.dispatchEvent('click', { isTrusted: true });
    expect(slot?.hidden).toBe(true);
    expect(sentMessages().filter((m) => m.type === 'overlay-control').at(-1))
      .toMatchObject({ docking: { kind: 'cancel' } });

    // Click 浮窗 -> sends overlay-control { toggleVisible: true }.
    overlayBtn?.click();
    expect(
      sentMessages().filter((m) => m.type === 'overlay-control').at(-1),
    ).toEqual({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'overlay-control',
      toggleVisible: true,
    });

    // Click 关小窗 -> sends exit-pip.
    pipBtn?.click();
    expect(sentMessages().at(-1)).toMatchObject({
      type: 'companion-command',
      action: 'exit-pip',
      targetTabId: 101,
    });

    // Re-check structural invariant at end of lifecycle.
    expect(createdTags).not.toContain('video');
    expect(createdTags).not.toContain('canvas');
    expect(createdTags).not.toContain('iframe');

    controller.dispose();
  });
});

function makePolicyState(
  overrides: Partial<PaneActionPolicyState> = {},
): PaneActionPolicyState {
  return {
    connectionStatus: 'connected',
    activeTabId: 101,
    pinnedTabId: null,
    tabs: [{ tabId: 101 }, { tabId: 202 }],
    hasSnapshot: true,
    autoFollowPaused: false,
    pipActive: false,
    dockStatus: 'waiting-for-pip',
    dockEnabled: true,
    overlayVisible: false,
    displayMode: 'bilingual',
    ...overrides,
  };
}

function makeBulkLines(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    id: `line-${index}`,
    startMs: index * 2_000,
    endMs: index * 2_000 + 1_800,
    topText: `Cue ${index} original line`,
    bottomText: `第 ${index} 句双语译文`,
    machineTranslated: index % 2 === 1,
  }));
}

describe('pane UI selectors, policy gate, and bounded line queries', () => {
  it('registers unique test IDs and exact root state attribute names', () => {
    const testIdValues = Object.values(PANE_TEST_IDS);
    expect(testIdValues).toHaveLength(21);
    expect(new Set(testIdValues).size).toBe(testIdValues.length);
    for (const value of testIdValues) {
      expect(value.trim().length).toBeGreaterThan(0);
    }

    expect(PANE_STATE_ATTRS).toEqual({
      connectionStatus: 'data-connection-status',
      activeTabId: 'data-active-tab-id',
      pipActive: 'data-pip-active',
      dockStatus: 'data-dock-status',
      dockEnabled: 'data-dock-enabled',
      overlayVisible: 'data-overlay-visible',
      displayMode: 'data-display-mode',
    });
  });

  it('evaluates allow policy accurately across disconnected, playback, PiP, dock, and follow states', () => {
    const disconnected = makePolicyState({ connectionStatus: 'disconnected' });
    expect(
      evaluatePaneActionPolicy(
        { type: 'set-display-mode', mode: 'top-only' },
        disconnected,
      ),
    ).toEqual({ allowed: true });
    expect(
      evaluatePaneActionPolicy({ type: 'toggle-play' }, disconnected),
    ).toMatchObject({ allowed: false, code: 'ACTION_NOT_ALLOWED' });
    expect(
      evaluatePaneActionPolicy({ type: 'toggle-overlay' }, disconnected),
    ).toMatchObject({ allowed: false, code: 'ACTION_NOT_ALLOWED' });

    const connectedNoSnap = makePolicyState({ hasSnapshot: false });
    expect(
      evaluatePaneActionPolicy({ type: 'toggle-play' }, connectedNoSnap),
    ).toMatchObject({ allowed: false, code: 'ACTION_NOT_ALLOWED' });
    expect(
      evaluatePaneActionPolicy({ type: 'seek-to', timeMs: 1_000 }, connectedNoSnap),
    ).toMatchObject({ allowed: false, code: 'ACTION_NOT_ALLOWED' });
    expect(
      evaluatePaneActionPolicy({ type: 'focus-tab' }, connectedNoSnap),
    ).toEqual({ allowed: true });

    const ready = makePolicyState();
    expect(evaluatePaneActionPolicy({ type: 'toggle-play' }, ready)).toEqual({
      allowed: true,
    });
    expect(
      evaluatePaneActionPolicy({ type: 'seek-relative', deltaMs: -5_000 }, ready),
    ).toEqual({ allowed: true });
    expect(
      evaluatePaneActionPolicy({ type: 'seek-relative', deltaMs: Number.NaN }, ready),
    ).toMatchObject({ allowed: false, code: 'ACTION_NOT_ALLOWED' });
    expect(
      evaluatePaneActionPolicy({ type: 'seek-to', timeMs: -1 }, ready),
    ).toMatchObject({ allowed: false, code: 'ACTION_NOT_ALLOWED' });
    expect(evaluatePaneActionPolicy({ type: 'prompt-pip' }, ready)).toEqual({
      allowed: true,
    });
    expect(evaluatePaneActionPolicy({ type: 'exit-pip' }, ready)).toMatchObject({
      allowed: false,
      code: 'ACTION_NOT_ALLOWED',
    });
    expect(
      evaluatePaneActionPolicy({ type: 'set-dock-enabled', enabled: false }, ready),
    ).toMatchObject({ allowed: false, code: 'ACTION_NOT_ALLOWED' });
    expect(evaluatePaneActionPolicy({ type: 'redock' }, ready)).toMatchObject({
      allowed: false,
      code: 'ACTION_NOT_ALLOWED',
    });
    expect(evaluatePaneActionPolicy({ type: 'resume-follow' }, ready)).toMatchObject({
      allowed: false,
      code: 'ACTION_NOT_ALLOWED',
    });
    expect(
      evaluatePaneActionPolicy({ type: 'pin-tab', tabId: null }, ready),
    ).toMatchObject({ allowed: false, code: 'ACTION_NOT_ALLOWED' });
    expect(
      evaluatePaneActionPolicy({ type: 'pin-tab', tabId: 202 }, ready),
    ).toEqual({ allowed: true });
    expect(
      evaluatePaneActionPolicy({ type: 'pin-tab', tabId: 999 }, ready),
    ).toMatchObject({ allowed: false, code: 'ACTION_NOT_ALLOWED' });

    const pipUndocked = makePolicyState({
      pipActive: true,
      dockStatus: 'undocked',
      autoFollowPaused: true,
      pinnedTabId: 101,
    });
    expect(evaluatePaneActionPolicy({ type: 'prompt-pip' }, pipUndocked)).toMatchObject({
      allowed: false,
      code: 'ACTION_NOT_ALLOWED',
    });
    expect(evaluatePaneActionPolicy({ type: 'exit-pip' }, pipUndocked)).toEqual({
      allowed: true,
    });
    expect(
      evaluatePaneActionPolicy({ type: 'set-dock-enabled', enabled: true }, pipUndocked),
    ).toMatchObject({ allowed: false });
    expect(evaluatePaneActionPolicy({ type: 'redock' }, pipUndocked)).toMatchObject({
      allowed: false,
    });
    expect(evaluatePaneActionPolicy({ type: 'resume-follow' }, pipUndocked)).toEqual({
      allowed: true,
    });
    expect(
      evaluatePaneActionPolicy({ type: 'pin-tab', tabId: null }, pipUndocked),
    ).toEqual({ allowed: true });

    const allowed = listAllowedPaneActions(pipUndocked);
    expect(allowed).toContain('exit-pip');
    expect(allowed).not.toContain('redock');
    expect(allowed).toContain('resume-follow');
    expect(allowed).not.toContain('prompt-pip');
  });

  it('caps queryPaneLines at 50, defaults to 10, and supports filtering and aroundActive windowing', () => {
    const lines = makeBulkLines(120);

    const defaulted = queryPaneLines(lines);
    expect(defaulted.limit).toBe(PANE_QUERY_DEFAULT_LIMIT);
    expect(defaulted.items).toHaveLength(10);
    expect(defaulted.total).toBe(120);
    expect(defaulted.matched).toBe(120);
    expect(defaulted.truncated).toBe(true);

    const capped = queryPaneLines(lines, { limit: 500 });
    expect(capped.limit).toBe(PANE_QUERY_MAX_LIMIT);
    expect(capped.items).toHaveLength(50);
    expect(capped.truncated).toBe(true);

    const infiniteCap = queryPaneLines(lines, { limit: Number.POSITIVE_INFINITY });
    expect(infiniteCap.limit).toBe(PANE_QUERY_MAX_LIMIT);
    expect(infiniteCap.items).toHaveLength(50);

    const zeroLimit = queryPaneLines(lines, { limit: 0 });
    expect(zeroLimit.limit).toBe(0);
    expect(zeroLimit.items).toHaveLength(0);
    expect(zeroLimit.truncated).toBe(true);

    const textSearch = queryPaneLines(lines, { text: 'cue 42' }, 42);
    expect(textSearch.matched).toBe(1);
    expect(textSearch.items[0]).toMatchObject({
      index: 42,
      isActive: true,
      line: { id: 'line-42' },
    });

    const zhSearch = queryPaneLines(lines, { text: '第 7 句' });
    expect(zhSearch.items.map((item) => item.index)).toEqual([7]);

    const windowed = queryPaneLines(lines, { aroundActive: true, limit: 5 }, 30);
    expect(windowed.offset).toBe(28);
    expect(windowed.items.map((item) => item.index)).toEqual([28, 29, 30, 31, 32]);
    expect(windowed.items.find((item) => item.index === 30)?.isActive).toBe(true);

    const timeRange = queryPaneLines(lines, { fromMs: 4_000, toMs: 8_000 });
    expect(timeRange.items.map((item) => item.index)).toEqual([2, 3, 4]);
  });
});

describe('DuetSubPaneController semantic contract and agent handle', () => {
  afterEach(() => {
    delete (globalThis as Record<string, unknown>).__DUETSUB_STANDALONE_BOOTSTRAP__;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each(['root', 'excerpt'])('refreshes Codex settings without replaying links after %s startup', async (start) => {
    const { root } = installFakePaneDom();
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('document', Object.assign(new EventTarget(), document, { hidden: false }));
    vi.stubGlobal('innerHeight', 600);
    Object.assign(document.documentElement.style, { setProperty: vi.fn() });
    Object.assign(root, {
      querySelector: (selector: string) => selector === '.pane-header' ? root.children[0].children[0] : null,
    });
    const id = '12345678-1234-4123-8123-123456789abc';
    const line = '0123456789abcdef0123456789abcdef';
    const link = { url: `/excerpt/${id}/${line}` };
    const [client, host] = InMemoryTransport.createLinkedPair();
    host.onmessage = async message => {
      if (!('method' in message) || message.method !== 'ui/initialize' || !('id' in message)) return;
      await host.send({ jsonrpc: '2.0', id: message.id, result: {
        protocolVersion: message.params?.protocolVersion,
        hostInfo: { name: 'Codex', version: 'test' },
        hostCapabilities: {},
        hostContext: { 'openai/deepLink': start === 'root' ? { url: '/' } : link },
      } });
    };
    const navigate = () => host.send({ jsonrpc: '2.0', method: 'openai/notifications/navigate', params: link });
    let values = { topLanguage: 'de', bottomLanguage: 'zh', mode: 'bilingual', dockEnabled: true };
    let delay: Promise<void> | undefined;
    let reads = 0;
    let excerptReads = 0;
    vi.spyOn(App.prototype, 'callServerTool').mockImplementation(async ({ name }) => {
      if (name === 'duetsub_bootstrap') return { content: [], _meta: { duetsub: makeBootstrap() } };
      if (name === 'duetsub_library') {
        excerptReads++;
        return { content: [], _meta: { duetsub: makeSnapshot() } };
      }
      if (name !== 'settings.read') throw new Error(name);
      reads++;
      const response = { content: [], structuredContent: { values } };
      if (delay) await delay;
      return response;
    });
    const socket = new FakeWebSocket('ws://localhost');
    const controller = new DuetSubPaneController(root as unknown as HTMLElement, {
      createWebSocket: () => socket,
    });
    const shell = root.children[0];
    Object.assign(shell.children[0], {
      after: (...nodes: FakeElement[]) => shell.children.splice(1, 0, ...nodes),
    });
    let pane!: App;
    const started = controller.start((app, events) => {
      pane = app;
      const connect = app.connect.bind(app);
      app.connect = () => connect(client);
      return context(app, events);
    });
    document.dispatchEvent(new Event('visibilitychange'));
    pane.onhostcontextchanged!({});
    expect.soft(reads).toBe(0);
    await started;
    expect.soft(reads).toBe(1);
    socket.emitOpen();
    const drawer = collectDomElements(root).find(el => el.className === 'ds-drawer')!;
    if (start === 'root') {
      expect(excerptReads).toBe(0);
      await navigate();
      await setImmediate();
    }
    expect(drawer.hidden).toBe(false);
    expect(excerptReads).toBe(1);
    drawer.children.at(-1)!.click();
    expect(drawer.hidden).toBe(true);
    const row = collectDomElements(root).find(el => el.className.startsWith('lyric-line '))!;
    expect(row).toBeDefined();
    expect(root.classList.contains('ds-reverse')).toBe(false);
    const topOnly = collectDomElements(root).find(
      el => el.getAttribute('data-testid') === PANE_TEST_IDS.modeTopOnly,
    )!;
    topOnly.click();
    expect(root.getAttribute(PANE_STATE_ATTRS.displayMode)).toBe('top-only');

    values = { ...values, topLanguage: 'zh', bottomLanguage: 'de', dockEnabled: false };
    if (start === 'root') {
      await host.send({
        jsonrpc: '2.0', method: 'ui/notifications/host-context-changed', params: { 'openai/deepLink': link },
      });
    } else window.dispatchEvent(new Event('focus'));
    await setImmediate();
    expect(drawer.hidden).toBe(true);
    expect(excerptReads).toBe(1);
    expect(root.classList.contains('ds-reverse')).toBe(true);
    expect(root.getAttribute(PANE_STATE_ATTRS.displayMode)).toBe('top-only');
    expect(root.getAttribute(PANE_STATE_ATTRS.dockEnabled)).toBe('false');

    values = { topLanguage: 'de', bottomLanguage: 'zh', mode: 'bottom-only', dockEnabled: true };
    Object.assign(document, { hidden: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await setImmediate();
    expect(reads).toBe(2);
    Object.assign(document, { hidden: false });
    document.dispatchEvent(new Event('visibilitychange'));
    await setImmediate();
    expect(root.classList.contains('ds-reverse')).toBe(false);
    expect(root.getAttribute(PANE_STATE_ATTRS.displayMode)).toBe('bottom-only');
    expect(root.getAttribute(PANE_STATE_ATTRS.dockEnabled)).toBe('true');
    expect(socket.sentFrames.join('')).not.toContain('"docking"');

    values = { ...values, topLanguage: 'zh', bottomLanguage: 'de' };
    pane.onhostcontextchanged!({});
    await setImmediate();
    expect(root.classList.contains('ds-reverse')).toBe(true);
    topOnly.click();
    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));
    await setImmediate();
    expect(reads).toBe(5);
    expect(root.getAttribute(PANE_STATE_ATTRS.displayMode)).toBe('top-only');
    expect(collectDomElements(root)).toContain(row);
    expect(drawer.hidden).toBe(true);
    expect(excerptReads).toBe(1);

    let release!: () => void;
    delay = new Promise<void>(resolve => { release = resolve; });
    pane.onhostcontextchanged!({});
    await setImmediate();
    expect(reads).toBe(6);
    values = { topLanguage: 'de', bottomLanguage: 'zh', mode: 'bilingual', dockEnabled: false };
    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));
    await navigate();
    await setImmediate();
    expect(reads).toBe(6);
    expect(drawer.hidden).toBe(false);
    expect(excerptReads).toBe(2);
    release();
    await setImmediate();
    expect(reads).toBe(7);
    expect(root.classList.contains('ds-reverse')).toBe(false);
    expect(root.getAttribute(PANE_STATE_ATTRS.displayMode)).toBe('bilingual');
    expect(root.getAttribute(PANE_STATE_ATTRS.dockEnabled)).toBe('false');
    controller.dispose();
    await host.close();
    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));
    await setImmediate();
    expect(reads).toBe(7);
  });

  it('mounts every PANE_TEST_IDS entry and sets non-empty aria-label on all interactive controls and lyrics list', async () => {
    const { root, createdTags } = installFakePaneDom();
    globalThis.__DUETSUB_STANDALONE_BOOTSTRAP__ = makeBootstrap({
      activeSnapshot: makeSnapshot({ lines: makeBulkLines(4) }),
      activeTick: makeTick({ timeMs: 2_500 }),
    });

    const controller = new DuetSubPaneController(root as unknown as HTMLElement, {
      createWebSocket: (url) => new FakeWebSocket(url),
    });
    await controller.start();

    const domNodes = collectDomElements(root);
    const seenTestIds = new Map<string, number>();
    for (const node of domNodes) {
      const testId = node.getAttribute('data-testid');
      if (testId !== null) {
        seenTestIds.set(testId, (seenTestIds.get(testId) ?? 0) + 1);
      }
    }

    for (const expectedTestId of Object.values(PANE_TEST_IDS)) {
      expect(
        seenTestIds.get(expectedTestId),
        `expected data-testid="${expectedTestId}" to appear once in rendered DOM`,
      ).toBe(1);
    }

    const interactiveNodes = domNodes.filter(
      (node) => node.tagName === 'button' || node.tagName === 'select',
    );
    expect(interactiveNodes.length).toBeGreaterThanOrEqual(13);
    for (const control of interactiveNodes) {
      const label = control.getAttribute('aria-label');
      expect(
        label && label.trim().length > 0,
        `expected <${control.tagName} class="${control.className}" data-testid="${control.getAttribute('data-testid') ?? ''}"> to have non-empty aria-label`,
      ).toBe(true);
    }

    const lyricsList = domNodes.find(
      (node) => node.getAttribute('data-testid') === PANE_TEST_IDS.lyricsList,
    );
    expect(lyricsList?.getAttribute('aria-label')?.trim().length).toBeGreaterThan(0);

    expect(createdTags).not.toContain('video');
    expect(createdTags).not.toContain('canvas');
    expect(createdTags).not.toContain('iframe');

    controller.dispose();
  });

  it('keeps all 7 #app PANE_STATE_ATTRS synchronized across initial render and every state transition', async () => {
    const { root } = installFakePaneDom();
    const sockets: FakeWebSocket[] = [];
    globalThis.__DUETSUB_STANDALONE_BOOTSTRAP__ = makeBootstrap({
      activeTick: makeTick({ pip: { active: false } }),
    });

    const controller = new DuetSubPaneController(root as unknown as HTMLElement, {
      createWebSocket: (url) => {
        const ws = new FakeWebSocket(url);
        sockets.push(ws);
        return ws;
      },
    });

    const readRootAttrs = () => ({
      connectionStatus: root.getAttribute(PANE_STATE_ATTRS.connectionStatus),
      activeTabId: root.getAttribute(PANE_STATE_ATTRS.activeTabId),
      pipActive: root.getAttribute(PANE_STATE_ATTRS.pipActive),
      dockStatus: root.getAttribute(PANE_STATE_ATTRS.dockStatus),
      dockEnabled: root.getAttribute(PANE_STATE_ATTRS.dockEnabled),
      overlayVisible: root.getAttribute(PANE_STATE_ATTRS.overlayVisible),
      displayMode: root.getAttribute(PANE_STATE_ATTRS.displayMode),
    });

    expect(readRootAttrs()).toEqual({
      connectionStatus: 'disconnected',
      activeTabId: 'none',
      pipActive: 'false',
      dockStatus: 'waiting-for-pip',
      dockEnabled: 'true',
      overlayVisible: 'false',
      displayMode: 'bilingual',
    });

    await controller.start();
    expect(readRootAttrs()).toMatchObject({
      connectionStatus: 'connecting',
      activeTabId: '101',
      pipActive: 'false',
    });

    sockets[0].emitOpen();
    expect(readRootAttrs()).toMatchObject({
      connectionStatus: 'connected',
      activeTabId: '101',
    });

    sockets[0].emitJson(makeTick({ pip: { active: true, aspectRatio: 16 / 9 } }));
    expect(readRootAttrs().pipActive).toBe('true');

    sockets[0].emitJson({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'overlay-control',
      dockStatus: 'undocked',
      overlayVisible: true,
      dockEnabled: false,
    });
    expect(readRootAttrs()).toMatchObject({
      dockStatus: 'waiting-for-pip',
      overlayVisible: 'true',
      dockEnabled: 'true',
    });

    const domNodes = collectDomElements(root);
    const redockBtn = domNodes.find(
      (node) => node.getAttribute('data-testid') === PANE_TEST_IDS.dockRedockBtn,
    );
    redockBtn?.click();
    expect(readRootAttrs()).toMatchObject({
      dockStatus: 'waiting-for-pip',
      dockEnabled: 'true',
    });

    const topOnlyBtn = domNodes.find(
      (node) => node.getAttribute('data-testid') === PANE_TEST_IDS.modeTopOnly,
    );
    topOnlyBtn?.click();
    expect(readRootAttrs().displayMode).toBe('top-only');

    const bottomOnlyBtn = domNodes.find(
      (node) => node.getAttribute('data-testid') === PANE_TEST_IDS.modeBottomOnly,
    );
    bottomOnlyBtn?.click();
    expect(readRootAttrs().displayMode).toBe('bottom-only');

    sockets[0].emitJson({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'tab-list',
      tabs: [],
      activeTabId: null,
      pinnedTabId: null,
    });
    expect(readRootAttrs()).toMatchObject({
      activeTabId: 'none',
      pipActive: 'false',
    });

    sockets[0].emitClose(1006);
    expect(readRootAttrs().connectionStatus).toBe('reconnecting');

    controller.dispose();
    expect(readRootAttrs().connectionStatus).toBe('disconnected');
  });

  it('exposes allow-gated window.__DUETSUB_PANE_AGENT__, caps query <= 50, and never leaks sessionToken or wsUrl', async () => {
    const { root } = installFakePaneDom();
    const sockets: FakeWebSocket[] = [];
    const secretToken = 'super-secret-pane-token-987654';
    const secretWsUrl = 'ws://127.0.0.1:47821/ws?role=pane';

    globalThis.__DUETSUB_STANDALONE_BOOTSTRAP__ = makeBootstrap({
      wsUrl: secretWsUrl,
      sessionToken: secretToken,
      activeSnapshot: makeSnapshot({ lines: makeBulkLines(80) }),
      activeTick: makeTick({ timeMs: 6_500, pip: { active: false } }),
    });

    const controller = new DuetSubPaneController(root as unknown as HTMLElement, {
      createWebSocket: (url) => {
        const ws = new FakeWebSocket(url);
        sockets.push(ws);
        return ws;
      },
    });

    const agent = window.__DUETSUB_PANE_AGENT__;
    expect(agent).toBeDefined();
    if (!agent) throw new Error('Expected window.__DUETSUB_PANE_AGENT__');

    const assertNoSecrets = (value: unknown) => {
      const serialized = JSON.stringify(value);
      expect(serialized).not.toContain('sessionToken');
      expect(serialized).not.toContain('wsUrl');
      expect(serialized).not.toContain(secretToken);
      expect(serialized).not.toContain(secretWsUrl);
    };

    const deniedOffline = await agent.act({ type: 'toggle-play' });
    expect(deniedOffline).toMatchObject({
      ok: false,
      action: 'toggle-play',
      code: 'ACTION_NOT_ALLOWED',
    });
    assertNoSecrets(deniedOffline);

    const modeOffline = await agent.act({
      type: 'set-display-mode',
      mode: 'top-only',
    });
    expect(modeOffline).toMatchObject({
      ok: true,
      action: 'set-display-mode',
    });
    expect(modeOffline.snapshot.displayMode).toBe('top-only');
    expect(root.getAttribute(PANE_STATE_ATTRS.displayMode)).toBe('top-only');

    const malformed = await agent.act({ type: 'unsupported' } as unknown as PaneAgentAction);
    expect(malformed).toMatchObject({
      ok: false,
      action: 'unsupported',
      code: 'ACTION_NOT_ALLOWED',
    });

    await controller.start();
    sockets[0].emitOpen();

    const snap = agent.snapshot();
    expect(snap.connectionStatus).toBe('connected');
    expect(snap.activeTabId).toBe(101);
    expect(snap.lineCount).toBe(80);
    expect(snap.activeLineIndex).toBe(3);
    expect(snap.allowedActions).toContain('toggle-play');
    expect(snap.allowedActions).toContain('prompt-pip');
    expect(snap.allowedActions).not.toContain('exit-pip');
    expect(snap.allowedActions).not.toContain('redock');
    assertNoSecrets(snap);

    const defaultQuery = agent.query();
    expect(defaultQuery.limit).toBe(10);
    expect(defaultQuery.items).toHaveLength(10);
    assertNoSecrets(defaultQuery);

    const oversizedQuery = agent.query({ limit: 999 });
    expect(oversizedQuery.limit).toBe(50);
    expect(oversizedQuery.items).toHaveLength(50);
    expect(oversizedQuery.total).toBe(80);
    expect(oversizedQuery.truncated).toBe(true);
    assertNoSecrets(oversizedQuery);

    const aroundActiveQuery = agent.query({ aroundActive: true, limit: 5 });
    expect(aroundActiveQuery.activeIndex).toBe(3);
    expect(aroundActiveQuery.items.some((item) => item.index === 3 && item.isActive)).toBe(true);

    const framesBeforeDenials = sockets[0].sentFrames.length;
    expect(await agent.act({ type: 'exit-pip' })).toMatchObject({
      ok: false,
      code: 'ACTION_NOT_ALLOWED',
    });
    expect(await agent.act({ type: 'redock' })).toMatchObject({
      ok: false,
      code: 'ACTION_NOT_ALLOWED',
    });
    expect(await agent.act({ type: 'resume-follow' })).toMatchObject({
      ok: false,
      code: 'ACTION_NOT_ALLOWED',
    });
    expect(sockets[0].sentFrames).toHaveLength(framesBeforeDenials);

    const lyricsPanel = collectDomElements(root).find(
      (node) => node.getAttribute('data-testid') === PANE_TEST_IDS.lyricsPanel,
    );
    lyricsPanel?.dispatchEvent('wheel');
    expect(agent.snapshot().autoFollowPaused).toBe(true);
    const resumeResult = await agent.act({ type: 'resume-follow' });
    expect(resumeResult).toMatchObject({ ok: true, action: 'resume-follow' });
    expect(resumeResult.snapshot.autoFollowPaused).toBe(false);

    const playPromise = agent.act({ type: 'toggle-play' });
    const sentPlay = parseCompanionWireMessage(
      JSON.parse(sockets[0].sentFrames.at(-1)!),
    );
    expect(sentPlay).toMatchObject({
      type: 'companion-command',
      action: 'toggle-play',
      targetTabId: 101,
    });
    if (sentPlay?.type !== 'companion-command') {
      throw new Error('Expected companion-command frame');
    }
    sockets[0].emitJson({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'command-ack',
      cmdId: sentPlay.cmdId,
      ok: true,
      paused: true,
      handledAtEpochMs: 1_700_000_003_000,
    });
    const playResult = await playPromise;
    expect(playResult).toMatchObject({ ok: true, action: 'toggle-play' });
    assertNoSecrets(playResult);

    const overlayResult = await agent.act({ type: 'toggle-overlay' });
    expect(overlayResult).toMatchObject({ ok: true, action: 'toggle-overlay' });
    expect(
      parseCompanionWireMessage(JSON.parse(sockets[0].sentFrames.at(-1)!)),
    ).toEqual({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'overlay-control',
      toggleVisible: true,
    });

    sockets[0].emitJson(makeTick({ pip: { active: true, aspectRatio: 16 / 9 } }));
    sockets[0].emitJson({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'overlay-control',
      dockStatus: 'undocked',
    });
    const redockResult = await agent.act({ type: 'redock' });
    expect(redockResult).toMatchObject({ ok: false });

    controller.dispose();
    expect(window.__DUETSUB_PANE_AGENT__).toBeUndefined();
    expect(
      await agent.act({ type: 'set-display-mode', mode: 'bilingual' }),
    ).toMatchObject({ ok: false, code: 'ACTION_NOT_ALLOWED' });
  });
});
