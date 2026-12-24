import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  BACKGROUND_HEARTBEAT_INTERVAL_MS,
  BACKGROUND_RECONNECT_DELAYS_MS,
  COMPANION_PORT_STORAGE_KEY,
  createCompanionBackgroundBridge,
  detectBrowserHint,
  type CompanionBackgroundPortLike,
  type CompanionBackgroundWebSocketLike,
} from '../src/background/companion-bridge';
import {
  COMPANION_DEFAULT_PORT,
  COMPANION_PORT_NAME,
  COMPANION_PROTOCOL_VERSION,
  parseCompanionPortMessage,
  parseCompanionWireMessage,
  type CompanionWireMessage,
} from '../src/companion/protocol';
import {
  CompanionContentBridge,
  NETFLIX_COMPANION_SEEK_CHANNEL,
  isElementInPictureInPicture,
  readCompanionTitle,
  readVideoPipState,
  requestNetflixCadmiumSeek,
  resolveCompanionEpisodeKey,
  toggleNativePictureInPicture,
  type CompanionContentPortLike,
  type CompanionPlaybackDriver,
  type CompanionSnapshotSyncInput,
  type CompanionVideoLike,
  type CompanionWindowLike,
} from '../src/content/companion-bridge';
import { PIP_PROMPT_TIMEOUT_MS, showPipPrompt } from '../src/content/pip-prompt';
import { createToggleView } from '../src/content/toggle-view';
import { translate } from '../src/i18n';
import type { SiteAdapter } from '../src/core/contracts';
import {
  handleNetflixCompanionSeek,
  startNetflixMainHook,
} from '../src/main/netflix-hook';
import { startDisneyMainHook } from '../src/main/disney-hook';

class FakePortPair {
  readonly content: CompanionContentPortLike;
  readonly background: CompanionBackgroundPortLike;
  readonly contentSent: unknown[] = [];
  readonly backgroundSent: unknown[] = [];
  disconnected = false;

  readonly #contentMessageListeners = new Set<(message: unknown) => void>();
  readonly #contentDisconnectListeners = new Set<() => void>();
  readonly #bgMessageListeners = new Set<(message: unknown) => void>();
  readonly #bgDisconnectListeners = new Set<() => void>();

  constructor(
    name: string,
    tabId?: number,
    windowId?: number,
  ) {
    this.content = {
      name,
      postMessage: (message: unknown) => {
        if (this.disconnected) throw new Error('Port disconnected');
        this.contentSent.push(message);
        for (const listener of [...this.#bgMessageListeners]) {
          listener(message);
        }
      },
      disconnect: () => {
        if (this.disconnected) return;
        this.disconnected = true;
        for (const listener of [...this.#bgDisconnectListeners]) {
          listener();
        }
      },
      onMessage: {
        addListener: (cb) => {
          this.#contentMessageListeners.add(cb);
        },
        removeListener: (cb) => {
          this.#contentMessageListeners.delete(cb);
        },
      },
      onDisconnect: {
        addListener: (cb) => {
          this.#contentDisconnectListeners.add(cb);
        },
        removeListener: (cb) => {
          this.#contentDisconnectListeners.delete(cb);
        },
      },
    };

    this.background = {
      name,
      sender:
        tabId === undefined && windowId === undefined
          ? undefined
          : {
              tab: {
                ...(tabId === undefined ? {} : { id: tabId }),
                ...(windowId === undefined ? {} : { windowId }),
              },
            },
      postMessage: (message: unknown) => {
        if (this.disconnected) throw new Error('Port disconnected');
        this.backgroundSent.push(message);
        for (const listener of [...this.#contentMessageListeners]) {
          listener(message);
        }
      },
      disconnect: () => {
        if (this.disconnected) return;
        this.disconnected = true;
        for (const listener of [...this.#contentDisconnectListeners]) {
          listener();
        }
      },
      onMessage: {
        addListener: (cb) => {
          this.#bgMessageListeners.add(cb);
        },
        removeListener: (cb) => {
          this.#bgMessageListeners.delete(cb);
        },
      },
      onDisconnect: {
        addListener: (cb) => {
          this.#bgDisconnectListeners.add(cb);
        },
        removeListener: (cb) => {
          this.#bgDisconnectListeners.delete(cb);
        },
      },
    };
  }

  simulateServiceWorkerRestart(): void {
    if (this.disconnected) return;
    this.disconnected = true;
    for (const listener of [...this.#contentDisconnectListeners]) {
      listener();
    }
  }
}

class FakeWebSocket implements CompanionBackgroundWebSocketLike {
  readonly url: string;
  readyState = 0;
  readonly sentFrames: string[] = [];
  readonly sentMessages: CompanionWireMessage[] = [];
  closedWith: { readonly code?: number; readonly reason?: string } | null = null;

  readonly #openListeners = new Set<() => void>();
  readonly #messageListeners = new Set<
    (event: { readonly data: unknown }) => void
  >();
  readonly #errorListeners = new Set<() => void>();
  readonly #closeListeners = new Set<
    (event: { readonly code?: number; readonly reason?: string }) => void
  >();

  constructor(url: string) {
    this.url = url;
  }

  send(data: string): void {
    if (this.readyState !== 1) throw new Error('WebSocket is not open');
    this.sentFrames.push(data);
    const parsed = parseCompanionWireMessage(JSON.parse(data));
    if (parsed !== undefined) {
      this.sentMessages.push(parsed);
    }
  }

  close(code?: number, reason?: string): void {
    this.closedWith = { code, reason };
    if (this.readyState === 3) return;
    this.readyState = 3;
    for (const listener of [...this.#closeListeners]) {
      listener({ code, reason });
    }
  }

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
  addEventListener(
    type: 'open' | 'message' | 'error' | 'close',
    listener:
      | (() => void)
      | ((event: { readonly data: unknown }) => void)
      | ((event: { readonly code?: number; readonly reason?: string }) => void),
  ): void {
    if (type === 'open') {
      this.#openListeners.add(listener as () => void);
    } else if (type === 'message') {
      this.#messageListeners.add(
        listener as (event: { readonly data: unknown }) => void,
      );
    } else if (type === 'error') {
      this.#errorListeners.add(listener as () => void);
    } else {
      this.#closeListeners.add(
        listener as (event: {
          readonly code?: number;
          readonly reason?: string;
        }) => void,
      );
    }
  }

  emitOpen(): void {
    this.readyState = 1;
    for (const listener of [...this.#openListeners]) {
      listener();
    }
  }

  emitServerMessage(message: CompanionWireMessage): void {
    const serialized = JSON.stringify(message);
    for (const listener of [...this.#messageListeners]) {
      listener({ data: serialized });
    }
  }

  emitError(): void {
    for (const listener of [...this.#errorListeners]) {
      listener();
    }
  }

  emitClose(code = 1006, reason = ''): void {
    this.readyState = 3;
    for (const listener of [...this.#closeListeners]) {
      listener({ code, reason });
    }
  }
}

class FakeVideo implements CompanionVideoLike {
  currentTime = 10;
  duration = 120;
  paused = true;
  playbackRate = 1;
  playError: Error | undefined;
  playCalls = 0;
  pauseCalls = 0;

  async play(): Promise<void> {
    this.playCalls += 1;
    if (this.playError !== undefined) {
      throw this.playError;
    }
    this.paused = false;
  }

  pause(): void {
    this.pauseCalls += 1;
    this.paused = true;
  }
}

function createFakeWindow(origin = 'https://www.netflix.com'): {
  readonly win: CompanionWindowLike;
  readonly posted: Array<{ readonly data: unknown; readonly origin: string }>;
  dispatchFromSelf: (data: unknown) => void;
} {
  const listeners = new Set<(event: MessageEvent<unknown>) => void>();
  const posted: Array<{ readonly data: unknown; readonly origin: string }> = [];
  const win: CompanionWindowLike = {
    location: { origin },
    postMessage(message: unknown, targetOrigin: string) {
      posted.push({ data: message, origin: targetOrigin });
    },
    addEventListener(_type, listener) {
      listeners.add(listener);
    },
    removeEventListener(_type, listener) {
      listeners.delete(listener);
    },
  };
  return {
    win,
    posted,
    dispatchFromSelf(data: unknown) {
      for (const listener of [...listeners]) {
        listener({
          source: win,
          data,
        } as unknown as MessageEvent<unknown>);
      }
    },
  };
}

const ORIGINAL_JSON_PARSE = JSON.parse;
const ORIGINAL_RESPONSE_JSON = Response.prototype.json;

afterEach(() => {
  JSON.parse = ORIGINAL_JSON_PARSE;
  Response.prototype.json = ORIGINAL_RESPONSE_JSON;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function bindPlayback(
  bridge: CompanionContentBridge,
  pair: FakePortPair,
  siteId: CompanionSnapshotSyncInput['siteId'],
  episodeKey = 'episode',
  contentGeneration = 1,
  selectionGeneration = 0,
) {
  bridge.syncSnapshot({
    enabled: true, siteId, title: 'Episode', episodeKey,
    generation: { contentGeneration, selectionGeneration, clockGeneration: 1 },
    topLang: 'en', bottomLang: 'zh', topCues: [], bottomCues: [],
    topMachineTranslated: false, bottomMachineTranslated: false,
  });
  expect(pair.contentSent.pop()).toMatchObject({ type: 'content-snapshot', selectionGuard: true });
  return {
    expectedEpisodeKey: episodeKey,
    expectedContentGeneration: contentGeneration,
    expectedSelectionGeneration: selectionGeneration,
  };
}

describe('CompanionContentBridge', () => {
  it('deduplicates repeated snapshots and clears lines when DuetSub is disabled', () => {
    const pair = new FakePortPair(COMPANION_PORT_NAME, 11, 100);
    const video = new FakeVideo();
    const driver: CompanionPlaybackDriver = {
      siteId: 'youtube',
      getVideo: () => video,
      getPlaybackTimeMs: () => video.currentTime * 1_000,
      getGeneration: () => ({
        contentGeneration: 1,
        selectionGeneration: 0,
        clockGeneration: 1,
      }),
    };
    const bridge = new CompanionContentBridge(driver, {
      connectPort: () => pair.content,
    });

    const topCues = [
      { start: 1_000, end: 3_000, text: 'Hello world', language: 'en' },
      { start: 4_000, end: 6_000, text: 'Second line', language: 'en' },
    ];
    const bottomCues = [
      { start: 1_000, end: 3_000, text: '你好世界', language: 'zh-Hant' },
      { start: 4_000, end: 6_000, text: '第二行', language: 'zh-Hant' },
    ];
    const baseInput = {
      enabled: true,
      siteId: 'youtube' as const,
      title: 'Demo Video',
      episodeKey: 'abc123def',
      generation: { contentGeneration: 1, selectionGeneration: 0, clockGeneration: 1 },
      topLang: 'en',
      bottomLang: 'zh-Hant',
      topCues,
      bottomCues,
      topMachineTranslated: false,
      bottomMachineTranslated: true,
    };

    bridge.syncSnapshot(baseInput);
    bridge.syncSnapshot(baseInput);
    bridge.syncSnapshot({
      ...baseInput,
      generation: { contentGeneration: 1, selectionGeneration: 0, clockGeneration: 2 },
    });
    bridge.syncSnapshot({
      ...baseInput,
      topCues: [...topCues],
      bottomCues: [...bottomCues],
    });

    expect(pair.contentSent).toHaveLength(1);
    expect(pair.contentSent[0]).toMatchObject({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'content-snapshot',
      siteId: 'youtube',
      title: 'Demo Video',
      episodeKey: 'abc123def',
      topLang: 'en',
      bottomLang: 'zh-Hant',
    });
    const firstSnapshot = parseCompanionPortMessage(pair.contentSent[0]);
    expect(firstSnapshot?.type).toBe('content-snapshot');
    if (firstSnapshot?.type === 'content-snapshot') {
      expect(firstSnapshot.lines).toHaveLength(2);
      expect(firstSnapshot.lines[0]).toMatchObject({
        topText: 'Hello world',
        bottomText: '你好世界',
        machineTranslated: true,
      });
    }

    bridge.syncSnapshot({ ...baseInput, enabled: false });
    bridge.syncSnapshot({ ...baseInput, enabled: false });
    expect(pair.contentSent).toHaveLength(2);
    expect(pair.contentSent[1]).toMatchObject({
      type: 'content-snapshot',
      lines: [],
    });

    bridge.destroy();
  });

  it('freezes companion ticks during a Max ad while the video is still playing', async () => {
    const pair = new FakePortPair(COMPANION_PORT_NAME, 12, 100);
    const video = Object.assign(new EventTarget(), new FakeVideo(), { paused: false });
    const player = new EventTarget();
    const win = Object.assign(new EventTarget(), {
      location: { href: 'https://play.hbomax.com/video/watch/episode' },
      setInterval: globalThis.setInterval,
      clearInterval: globalThis.clearInterval,
    });
    let onAdState: (active: boolean, programClockContinuous: boolean) => void = () => {};
    const adapter: SiteAdapter = {
      id: 'max',
      start() {},
      onTracks() {},
      onCues() {},
      onReset() {},
      fetchTrack: async () => [],
      onAdState: (cb) => { onAdState = cb; },
    };
    vi.doMock('../src/content/site-ui', () => ({
      findSiteUiTarget: () => ({ video, player, nativeCaptionSelector: '.captions' }),
    }));
    vi.doMock('../src/content/overlay-view', () => ({
      createOverlayView: () => ({ render() {}, destroy() {} }),
    }));
    vi.doMock('../src/content/toggle-view', () => ({
      createToggleView: () => ({ render() {}, destroy() {} }),
    }));
    vi.stubGlobal('window', win);
    vi.stubGlobal('document', { title: 'Episode | Max', documentElement: {} });
    vi.stubGlobal('getComputedStyle', () => ({ position: 'relative' }));
    vi.stubGlobal('MutationObserver', class {
      observe() {}
      disconnect() {}
    });
    vi.stubGlobal('chrome', {
      runtime: { connect: () => pair.content },
      storage: {
        local: { get: async () => ({}) },
        onChanged: { addListener() {}, removeListener() {} },
      },
    });
    try {
      const { startDuetSubContent } = await import('../src/content/controller');
      startDuetSubContent('max', adapter);
      expect(pair.contentSent.at(-1)).toMatchObject({ type: 'content-tick', paused: false });
      onAdState(true, false);
      expect(pair.contentSent.at(-1)).toMatchObject({ type: 'content-tick', paused: true });
      pair.background.postMessage({
        version: 1, type: 'content-command', action: 'seek-to', cmdId: 'seek-during-ad', timeMs: 12_000,
        expectedEpisodeKey: 'max:/video/watch/episode',
        expectedContentGeneration: 0, expectedSelectionGeneration: 0,
      });
      await vi.waitFor(() => expect(pair.contentSent.at(-1)).toMatchObject({
        type: 'content-tick', paused: true, timeMs: 12_000,
      }));
    } finally {
      win.dispatchEvent(new Event('pagehide'));
      vi.doUnmock('../src/content/site-ui');
      vi.doUnmock('../src/content/overlay-view');
      vi.doUnmock('../src/content/toggle-view');
    }
  });

  it('throttles playing ticks to 1000ms while emitting state transitions and forced ticks immediately', () => {
    let now = 10_000;
    const pair = new FakePortPair(COMPANION_PORT_NAME, 12, 100);
    const video = new FakeVideo();
    video.paused = false;
    const driver: CompanionPlaybackDriver = {
      siteId: 'netflix',
      getVideo: () => video,
      getPlaybackTimeMs: () => video.currentTime * 1_000,
      getGeneration: () => ({
        contentGeneration: 1,
        selectionGeneration: 0,
        clockGeneration: 1,
      }),
    };
    const bridge = new CompanionContentBridge(driver, {
      connectPort: () => pair.content,
      now: () => now,
    });

    const gen1 = { contentGeneration: 1, selectionGeneration: 0, clockGeneration: 1 };
    bridge.syncTick({ generation: gen1, timeMs: 10_000, paused: false, playbackRate: 1 });
    expect(pair.contentSent).toHaveLength(1);

    now += 250;
    bridge.syncTick({ generation: gen1, timeMs: 10_250, paused: false, playbackRate: 1 });
    now += 500;
    bridge.syncTick({ generation: gen1, timeMs: 10_750, paused: false, playbackRate: 1 });
    expect(pair.contentSent).toHaveLength(1);

    now += 250;
    bridge.syncTick({ generation: gen1, timeMs: 11_000, paused: false, playbackRate: 1 });
    expect(pair.contentSent).toHaveLength(2);

    now += 100;
    bridge.syncTick({ generation: gen1, timeMs: 11_100, paused: true, playbackRate: 1 });
    expect(pair.contentSent).toHaveLength(3);

    now += 3_000;
    bridge.syncTick({ generation: gen1, timeMs: 11_100, paused: true, playbackRate: 1 });
    expect(pair.contentSent).toHaveLength(3);

    now += 50;
    bridge.syncTick({ generation: gen1, timeMs: 25_000, paused: true, playbackRate: 1 }, true);
    expect(pair.contentSent).toHaveLength(4);

    now += 50;
    bridge.syncTick({ generation: gen1, timeMs: 25_000, paused: true, playbackRate: 1.5 });
    expect(pair.contentSent).toHaveLength(5);

    now += 50;
    bridge.syncTick({
      generation: { contentGeneration: 1, selectionGeneration: 0, clockGeneration: 2 },
      timeMs: 25_000,
      paused: true,
      playbackRate: 1.5,
    });
    expect(pair.contentSent).toHaveLength(6);

    bridge.destroy();
  });

  it('reconnects with bounded backoff after service worker restart and replays latest snapshot and tick', async () => {
    vi.useFakeTimers();
    const pairs: FakePortPair[] = [];
    const video = new FakeVideo();
    const bridge = new CompanionContentBridge(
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
        connectPort: () => {
          const next = new FakePortPair(COMPANION_PORT_NAME, 21, 100);
          pairs.push(next);
          return next.content;
        },
        now: () => Date.now(),
      },
    );

    bridge.syncSnapshot({
      enabled: true,
      siteId: 'max',
      title: 'The Last of Us',
      episodeKey: '/video/watch/ep1',
      generation: { contentGeneration: 1, selectionGeneration: 0, clockGeneration: 1 },
      topLang: 'en',
      bottomLang: 'zh-Hant',
      topCues: [{ start: 1_000, end: 2_500, text: 'Run!', language: 'en' }],
      bottomCues: [{ start: 1_000, end: 2_500, text: '快跑！', language: 'zh-Hant' }],
      topMachineTranslated: false,
      bottomMachineTranslated: false,
    });
    bridge.syncTick({
      generation: { contentGeneration: 1, selectionGeneration: 0, clockGeneration: 1 },
      timeMs: 1_500,
      paused: false,
      playbackRate: 1,
    });
    expect(pairs).toHaveLength(1);
    expect(pairs[0].contentSent).toHaveLength(2);

    const expectedDelays = [300, 600, 1_200, 2_000, 2_000];
    for (let i = 0; i < expectedDelays.length; i += 1) {
      pairs[i].simulateServiceWorkerRestart();
      await vi.advanceTimersByTimeAsync(expectedDelays[i] - 1);
      expect(pairs).toHaveLength(i + 1);

      await vi.advanceTimersByTimeAsync(1);
      expect(pairs).toHaveLength(i + 2);
      expect(
        pairs[i + 1].contentSent.map((m) => parseCompanionPortMessage(m)?.type),
      ).toEqual(['content-snapshot', 'content-tick']);
    }

    bridge.destroy();
    pairs[pairs.length - 1].simulateServiceWorkerRestart();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(pairs).toHaveLength(expectedDelays.length + 1);
  });

  it('executes remote toggle-play, seek-relative, and seek-to commands with ack and immediate forced tick', async () => {
    const pair = new FakePortPair(COMPANION_PORT_NAME, 31, 100);
    const video = new FakeVideo();
    video.currentTime = 20;
    video.duration = 100;
    video.paused = true;

    const bridge = new CompanionContentBridge(
      {
        siteId: 'youtube',
        getVideo: () => video,
        getPlaybackTimeMs: () => video.currentTime * 1_000,
        getGeneration: () => ({
          contentGeneration: 2,
          selectionGeneration: 1,
          clockGeneration: 3,
        }),
      },
      {
        connectPort: () => pair.content,
        now: () => 50_000,
      },
    );

    const guard = bindPlayback(bridge, pair, 'youtube', 'yt-episode', 2, 1);
    pair.background.postMessage({
      ...guard,
      version: COMPANION_PROTOCOL_VERSION,
      type: 'content-command',
      cmdId: 'cmd-play',
      action: 'toggle-play',
    });
    await vi.waitFor(() => {
      expect(pair.contentSent).toHaveLength(2);
    });
    expect(video.paused).toBe(false);
    expect(pair.contentSent[0]).toEqual({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'content-command-ack',
      cmdId: 'cmd-play',
      ok: true,
      appliedTimeMs: 20_000,
      paused: false,
      handledAtEpochMs: 50_000,
    });
    expect(pair.contentSent[1]).toMatchObject({
      type: 'content-tick',
      timeMs: 20_000,
      paused: false,
    });

    pair.background.postMessage({
      ...guard,
      version: COMPANION_PROTOCOL_VERSION,
      type: 'content-command',
      cmdId: 'cmd-rel',
      action: 'seek-relative',
      deltaMs: -5_000,
    });
    await vi.waitFor(() => {
      expect(pair.contentSent).toHaveLength(4);
    });
    expect(video.currentTime).toBe(15);
    expect(pair.contentSent[2]).toMatchObject({
      type: 'content-command-ack',
      cmdId: 'cmd-rel',
      ok: true,
      appliedTimeMs: 15_000,
      paused: false,
    });

    pair.background.postMessage({
      ...guard,
      version: COMPANION_PROTOCOL_VERSION,
      type: 'content-command',
      cmdId: 'cmd-clamp-high',
      action: 'seek-to',
      timeMs: 250_000,
    });
    await vi.waitFor(() => {
      expect(pair.contentSent).toHaveLength(6);
    });
    expect(video.currentTime).toBe(100);
    expect(pair.contentSent[4]).toMatchObject({
      type: 'content-command-ack',
      cmdId: 'cmd-clamp-high',
      ok: true,
      appliedTimeMs: 100_000,
    });

    pair.background.postMessage({
      ...guard,
      version: COMPANION_PROTOCOL_VERSION,
      type: 'content-command',
      cmdId: 'cmd-pause',
      action: 'toggle-play',
    });
    await vi.waitFor(() => {
      expect(pair.contentSent).toHaveLength(8);
    });
    expect(video.paused).toBe(true);

    video.playError = new Error('autoplay blocked');
    pair.background.postMessage({
      ...guard,
      version: COMPANION_PROTOCOL_VERSION,
      type: 'content-command',
      cmdId: 'cmd-play-fail',
      action: 'toggle-play',
    });
    await vi.waitFor(() => {
      expect(pair.contentSent).toHaveLength(10);
    });
    expect(pair.contentSent[8]).toMatchObject({
      type: 'content-command-ack',
      cmdId: 'cmd-play-fail',
      ok: false,
      paused: true,
      error: 'autoplay blocked',
    });

    bridge.destroy();
  });

  it('rejects commands for an outdated episode or content generation before playback changes', async () => {
    const pair = new FakePortPair(COMPANION_PORT_NAME, 31, 100);
    const video = new FakeVideo();
    let generation = { contentGeneration: 2, selectionGeneration: 0, clockGeneration: 1 };
    const bridge = new CompanionContentBridge({
      siteId: 'youtube',
      getVideo: () => video,
      getPlaybackTimeMs: () => video.currentTime * 1_000,
      getGeneration: () => generation,
    }, { connectPort: () => pair.content });
    bridge.syncSnapshot({
      enabled: true, siteId: 'youtube', title: 'Episode 2', episodeKey: 'ep-2',
      generation, topLang: 'en', bottomLang: 'zh-Hant', topCues: [], bottomCues: [],
      topMachineTranslated: false, bottomMachineTranslated: false,
    });
    const command = {
      version: 1, type: 'content-command', action: 'seek-to', timeMs: 25_000,
      expectedSelectionGeneration: 0,
    };
    pair.background.postMessage({
      ...command, cmdId: 'old-key', expectedEpisodeKey: 'ep-1', expectedContentGeneration: 2,
    });
    pair.background.postMessage({
      ...command, cmdId: 'old-generation', expectedEpisodeKey: 'ep-2', expectedContentGeneration: 1,
    });
    await vi.waitFor(() => {
      expect(pair.contentSent).toContainEqual(expect.objectContaining({
        cmdId: 'old-key', ok: false, error: 'stale-episode',
      }));
      expect(pair.contentSent).toContainEqual(expect.objectContaining({
        cmdId: 'old-generation', ok: false, error: 'stale-episode',
      }));
    });
    expect(video.currentTime).toBe(10);
    expect(pair.contentSent).toHaveLength(3);

    pair.background.postMessage({
      ...command, cmdId: 'current', expectedEpisodeKey: 'ep-2', expectedContentGeneration: 2,
    });
    await vi.waitFor(() => expect(pair.contentSent.at(-1)).toMatchObject({
      type: 'content-tick', timeMs: 25_000,
    }));
    expect(video.currentTime).toBe(25);
    expect(pair.contentSent.at(-2)).toMatchObject({ cmdId: 'current', ok: true });

    generation = { ...generation, selectionGeneration: 1 };
    pair.background.postMessage({
      ...command, cmdId: 'stale-selection', timeMs: 50_000, expectedEpisodeKey: 'ep-2',
      expectedContentGeneration: 2,
    });
    expect(pair.contentSent.at(-1)).toMatchObject({
      cmdId: 'stale-selection', ok: false, error: 'stale-episode',
    });
    expect(video.currentTime).toBe(25);
    generation = { ...generation, contentGeneration: 3 };
    pair.background.postMessage({
      ...command, cmdId: 'unrefreshed-key', timeMs: 50_000, expectedEpisodeKey: 'ep-2',
    });
    expect(pair.contentSent.at(-1)).toMatchObject({
      cmdId: 'unrefreshed-key', ok: false, error: 'stale-episode',
    });
    expect(video.currentTime).toBe(25);
    bridge.destroy();
  });

  it.each(['episode', 'snapshot', 'video'])('discards async play completion after a %s change', async (change) => {
    const pair = new FakePortPair(COMPANION_PORT_NAME, 31, 100);
    let video = new FakeVideo();
    const played = Promise.withResolvers<void>();
    vi.spyOn(video, 'play').mockReturnValue(played.promise);
    let generation = { contentGeneration: 1, selectionGeneration: 0, clockGeneration: 1 };
    const snapshot: CompanionSnapshotSyncInput = {
      enabled: true, siteId: 'youtube', title: 'Episode 1', episodeKey: 'ep-1',
      generation, topLang: 'en', bottomLang: 'zh-Hant', topCues: [], bottomCues: [],
      topMachineTranslated: false, bottomMachineTranslated: false,
    };
    const bridge = new CompanionContentBridge({
      siteId: 'youtube',
      getVideo: () => video,
      getPlaybackTimeMs: () => video.currentTime * 1_000,
      getGeneration: () => generation,
    }, { connectPort: () => pair.content });
    bridge.syncSnapshot(snapshot);
    pair.background.postMessage({
      version: 1, type: 'content-command', cmdId: 'delayed-play', action: 'toggle-play',
      expectedEpisodeKey: 'ep-1', expectedContentGeneration: 1, expectedSelectionGeneration: 0,
    });
    if (change === 'episode') {
      generation = { ...generation, contentGeneration: 2 };
      bridge.syncSnapshot({ ...snapshot, episodeKey: 'ep-2', generation });
    } else if (change === 'snapshot') {
      bridge.syncSnapshot({
        ...snapshot,
        generation: { ...generation, contentGeneration: 2 },
      });
    } else {
      video = new FakeVideo();
    }
    played.resolve();
    await vi.waitFor(() => expect(pair.contentSent.at(-1)).toMatchObject({
      cmdId: 'delayed-play', ok: false, error: 'stale-episode',
    }));
    expect(pair.contentSent.map((message) => parseCompanionPortMessage(message)?.type))
      .not.toContain('content-tick');
    bridge.destroy();
  });

  it.each(['newer seek', 'episode change', 'selection change', 'destroy'])('discards delayed Netflix seek fallback after %s', async (change) => {
    vi.useFakeTimers();
    const pair = new FakePortPair(COMPANION_PORT_NAME, 41, 100);
    const video = new FakeVideo();
    const fakeWin = createFakeWindow();
    let generation = { contentGeneration: 1, selectionGeneration: 0, clockGeneration: 1 };
    const bridge = new CompanionContentBridge({
      siteId: 'netflix',
      getVideo: () => video,
      getPlaybackTimeMs: () => video.currentTime * 1_000,
      getGeneration: () => generation,
    }, { connectPort: () => pair.content, window: fakeWin.win, netflixSeekTimeoutMs: 100 });
    const base = {
      version: 1, type: 'content-command', action: 'seek-to',
      ...bindPlayback(bridge, pair, 'netflix'),
    };
    pair.background.postMessage({ ...base, cmdId: 'old-seek', timeMs: 20_000 });
    if (change === 'newer seek') {
      await vi.advanceTimersByTimeAsync(10);
      pair.background.postMessage({ ...base, cmdId: 'new-seek', timeMs: 40_000 });
      const request = fakeWin.posted[1].data;
      if (typeof request !== 'object' || request === null || !('requestId' in request)) {
        throw new Error('Missing seek request');
      }
      fakeWin.dispatchFromSelf({
        channel: NETFLIX_COMPANION_SEEK_CHANNEL, version: 1, type: 'seek-ack',
        requestId: request.requestId, handled: false,
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(video.currentTime).toBe(40);
    } else if (change === 'selection change') {
      generation = { ...generation, selectionGeneration: 1 };
    } else if (change === 'episode change') {
      generation = { ...generation, contentGeneration: 2 };
    } else {
      bridge.destroy();
    }
    await vi.advanceTimersByTimeAsync(100);
    expect(video.currentTime).toBe(change === 'newer seek' ? 40 : 10);
    if (change !== 'destroy') {
      expect(pair.contentSent.at(-1)).toMatchObject({
        cmdId: 'old-seek', ok: false,
        error: change === 'newer seek' ? 'superseded' : 'stale-episode',
      });
    }
    bridge.destroy();
  });

  it('controls Disney+ in program time and acknowledges the native player state', async () => {
    const pair = new FakePortPair(COMPANION_PORT_NAME, 41, 100);
    const video = new FakeVideo();
    video.currentTime = 20;
    video.duration = 120;
    const info = { playheadPositionMs: 250_000, seekableStartMs: 0, seekableEndMs: 500_000 };
    const playbackStatus = { paused: true, playing: false };
    const mediaPlayer = {
      timeline: { info },
      playbackStatus,
      seek: vi.fn((timeMs: number) => {
        playbackStatus.paused = false;
        queueMicrotask(() => {
          info.playheadPositionMs = timeMs;
          playbackStatus.paused = true;
        });
      }),
      play: vi.fn(async () => {
        playbackStatus.playing = true;
        playbackStatus.paused = false;
        video.paused = false;
      }),
      pause: vi.fn(async () => {
        playbackStatus.playing = false;
        playbackStatus.paused = true;
        video.paused = true;
      }),
    };
    const listeners = new Set<(event: MessageEvent<unknown>) => void>();
    const location = {
      origin: 'https://www.disneyplus.com',
      href: 'https://www.disneyplus.com/play/12345678-1234-1234-1234-123456789abc',
    };
    const win: CompanionWindowLike = {
      location,
      postMessage(data, origin) {
        queueMicrotask(() => {
          for (const fn of listeners) {
            fn({ source: win, origin, data } as unknown as MessageEvent<unknown>);
          }
        });
      },
      addEventListener: (_type, fn) => { listeners.add(fn); },
      removeEventListener: (_type, fn) => { listeners.delete(fn); },
    };
    vi.stubGlobal('window', win);
    vi.stubGlobal('document', {
      querySelector: (selector: string) => selector === 'disney-web-player' ? { mediaPlayer } : null,
    });
    vi.stubGlobal('XMLHttpRequest', class { open() {} send() {} });
    startDisneyMainHook();
    const bridge = new CompanionContentBridge({
      siteId: 'disneyplus',
      getVideo: () => video,
      getPlaybackTimeMs: () => info.playheadPositionMs,
      getGeneration: () => ({ contentGeneration: 1, selectionGeneration: 0, clockGeneration: 1 }),
    }, { connectPort: () => pair.content, window: win });

    const base = {
      version: 1, type: 'content-command',
      ...bindPlayback(bridge, pair, 'disneyplus', new URL(location.href).pathname),
    };
    pair.background.postMessage({ ...base, cmdId: 'rewind', action: 'seek-relative', deltaMs: -5_000 });
    await vi.waitFor(() => expect(pair.contentSent[0]).toMatchObject({
      cmdId: 'rewind', ok: true, appliedTimeMs: 245_000, paused: true,
    }));
    expect(mediaPlayer.seek).toHaveBeenLastCalledWith(245_000);
    expect(video.currentTime).toBe(20);

    pair.background.postMessage({ ...base, cmdId: 'jump', action: 'seek-to', timeMs: 310_000 });
    await vi.waitFor(() => expect(pair.contentSent[2]).toMatchObject({
      cmdId: 'jump', ok: true, appliedTimeMs: 310_000, paused: true,
    }));
    expect(mediaPlayer.seek).toHaveBeenLastCalledWith(310_000);
    expect(video.currentTime).toBe(20);

    pair.background.postMessage({ ...base, cmdId: 'play', action: 'toggle-play' });
    await vi.waitFor(() => expect(pair.contentSent[4]).toMatchObject({
      cmdId: 'play', ok: true, paused: false,
    }));
    expect(mediaPlayer.play).toHaveBeenCalledOnce();
    pair.background.postMessage({ ...base, cmdId: 'pause', action: 'toggle-play' });
    await vi.waitFor(() => expect(pair.contentSent[6]).toMatchObject({
      cmdId: 'pause', ok: true, paused: true,
    }));
    expect(mediaPlayer.pause).toHaveBeenCalledOnce();
    expect(video.playCalls + video.pauseCalls).toBe(0);

    vi.stubGlobal('document', { querySelector: () => null });
    pair.background.postMessage({ ...base, cmdId: 'missing', action: 'seek-to', timeMs: 10_000 });
    await vi.waitFor(() => expect(pair.contentSent[8]).toMatchObject({
      cmdId: 'missing', ok: false, error: 'disney-playback-unconfirmed',
    }));
    expect(video.currentTime).toBe(20);
    bridge.destroy();
  });

  it('uses Netflix Cadmium seek first and falls back to video.currentTime when unhandled', async () => {
    const pair = new FakePortPair(COMPANION_PORT_NAME, 41, 100);
    const video = new FakeVideo();
    video.currentTime = 10;
    const fakeWin = createFakeWindow('https://www.netflix.com');

    const bridge = new CompanionContentBridge(
      {
        siteId: 'netflix',
        getVideo: () => video,
        getPlaybackTimeMs: () => video.currentTime * 1_000,
        getGeneration: () => ({
          contentGeneration: 1,
          selectionGeneration: 0,
          clockGeneration: 1,
        }),
      },
      {
        connectPort: () => pair.content,
        window: fakeWin.win,
        netflixSeekTimeoutMs: 40,
      },
    );

    const guard = bindPlayback(bridge, pair, 'netflix');
    pair.background.postMessage({
      ...guard,
      version: COMPANION_PROTOCOL_VERSION,
      type: 'content-command',
      cmdId: 'nf-cadmium',
      action: 'seek-to',
      timeMs: 42_000,
    });

    await vi.waitFor(() => {
      expect(fakeWin.posted).toHaveLength(1);
    });
    const req = fakeWin.posted[0].data;
    expect(req).toMatchObject({
      channel: NETFLIX_COMPANION_SEEK_CHANNEL,
      version: 1,
      type: 'seek',
      timeMs: 42_000,
    });
    const requestId =
      typeof req === 'object' &&
      req !== null &&
      'requestId' in req &&
      typeof req.requestId === 'string'
        ? req.requestId
        : '';
    expect(requestId.length).toBeGreaterThan(0);
    fakeWin.dispatchFromSelf({
      channel: NETFLIX_COMPANION_SEEK_CHANNEL,
      version: 1,
      type: 'seek-ack',
      requestId,
      handled: true,
    });

    await vi.waitFor(() => {
      expect(pair.contentSent).toHaveLength(2);
    });
    expect(video.currentTime).toBe(10);
    expect(pair.contentSent[0]).toMatchObject({
      type: 'content-command-ack',
      cmdId: 'nf-cadmium',
      ok: true,
      appliedTimeMs: 42_000,
    });

    pair.background.postMessage({
      ...guard,
      version: COMPANION_PROTOCOL_VERSION,
      type: 'content-command',
      cmdId: 'nf-fallback',
      action: 'seek-to',
      timeMs: 55_000,
    });

    await vi.waitFor(() => {
      expect(pair.contentSent).toHaveLength(4);
    });
    expect(video.currentTime).toBe(55);
    expect(pair.contentSent[2]).toMatchObject({
      type: 'content-command-ack',
      cmdId: 'nf-fallback',
      ok: true,
      appliedTimeMs: 55_000,
    });

    bridge.destroy();
  });
});

describe('PiP, metadata, and Netflix Cadmium helpers', () => {
  it('uses the Netflix watch title when the document only contains the service name', () => {
    const doc = {
      title: 'Netflix',
      querySelector: vi.fn(() => ({
        textContent: ' 怪奇物語第 5 集：\n第 5 章：挖掘 ',
      })),
    };
    expect(readCompanionTitle('netflix', doc))
      .toBe('怪奇物語第 5 集： 第 5 章：挖掘');
    expect(readCompanionTitle('netflix', { title: 'Dark | Netflix', querySelector: doc.querySelector }))
      .toBe('Dark');
  });

  it('enters and exits native Picture-in-Picture and clears disablePictureInPicture', async () => {
    let activePip: unknown = null;
    const video = {
      disablePictureInPicture: true,
      requestPictureInPicture: vi.fn(async () => {
        activePip = video;
      }),
    };
    const doc = {
      pictureInPictureEnabled: true,
      get pictureInPictureElement() {
        return activePip;
      },
      exitPictureInPicture: vi.fn(async () => {
        activePip = null;
      }),
    };

    expect(await toggleNativePictureInPicture(video, doc)).toBe(true);
    expect(video.disablePictureInPicture).toBe(false);
    expect(video.requestPictureInPicture).toHaveBeenCalledTimes(1);

    expect(await toggleNativePictureInPicture(video, doc)).toBe(false);
    expect(doc.exitPictureInPicture).toHaveBeenCalledTimes(1);

    expect(
      await toggleNativePictureInPicture(video, {
        pictureInPictureEnabled: false,
        pictureInPictureElement: null,
      }),
    ).toBe(false);
  });

  it('strips site suffixes from titles and resolves episode keys across sites', () => {
    expect(readCompanionTitle('youtube', { title: 'Coding Lecture - YouTube' })).toBe(
      'Coding Lecture',
    );
    expect(readCompanionTitle('netflix', { title: 'Dark | Netflix' })).toBe('Dark');
    expect(readCompanionTitle('max', { title: 'Succession | Max' })).toBe('Succession');
    expect(readCompanionTitle('disneyplus', { title: 'Andor | Disney+' })).toBe('Andor');
    expect(readCompanionTitle('primevideo', { title: 'Fallout - Prime Video' })).toBe(
      'Fallout',
    );

    expect(
      resolveCompanionEpisodeKey(
        'netflix',
        '81262757',
        'https://www.netflix.com/watch/81262757',
      ),
    ).toBe('81262757');
    expect(
      resolveCompanionEpisodeKey(
        'youtube',
        undefined,
        'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s',
      ),
    ).toBe('dQw4w9WgXcQ');
    expect(
      resolveCompanionEpisodeKey(
        'max',
        undefined,
        'https://play.hbomax.com/video/watch/ep-42?lang=en',
      ),
    ).toBe('max:/video/watch/ep-42?lang=en');
    expect(
      resolveCompanionEpisodeKey(
        'disneyplus',
        '/play/abc-123',
        'https://www.disneyplus.com/play/abc-123',
      ),
    ).toBe('/play/abc-123');
  });

  it('seeks via Netflix Cadmium API when available and round-trips through startNetflixMainHook', async () => {
    const seek = vi.fn();
    const previewSeek = vi.fn();
    const netflixRoot = {
      appContext: {
        state: {
          playerApp: {
            getAPI: () => ({
              videoPlayer: {
                getAllPlayerSessionIds: () => ['preview-session-1', 'watch-session-1'],
                getVideoPlayerBySessionId: (id: string) =>
                  id === 'watch-session-1' ? { seek } : { seek: previewSeek },
              },
            }),
          },
        },
      },
    };

    expect(handleNetflixCompanionSeek(12_345.6, netflixRoot)).toBe(true);
    expect(seek).toHaveBeenCalledWith(12_346);
    expect(previewSeek).not.toHaveBeenCalled();
    expect(handleNetflixCompanionSeek(-100, netflixRoot)).toBe(false);
    expect(handleNetflixCompanionSeek(5_000, {})).toBe(false);

    const listeners = new Set<(event: MessageEvent<unknown>) => void>();
    const mainWin = {
      fetch: vi.fn(),
      location: {
        href: 'https://www.netflix.com/watch/81262757',
        origin: 'https://www.netflix.com',
      },
      addEventListener(
        type: string,
        listener: (event: MessageEvent<unknown>) => void,
      ) {
        if (type === 'message') listeners.add(listener);
      },
      removeEventListener(
        type: string,
        listener: (event: MessageEvent<unknown>) => void,
      ) {
        if (type === 'message') listeners.delete(listener);
      },
      postMessage(data: unknown) {
        queueMicrotask(() => {
          for (const listener of [...listeners]) {
            listener({
              source: mainWin,
              data,
            } as unknown as MessageEvent<unknown>);
          }
        });
      },
    };
    class DummyXhr {
      open(): void {}
      send(): void {}
    }

    vi.stubGlobal('window', mainWin);
    vi.stubGlobal('XMLHttpRequest', DummyXhr);
    vi.stubGlobal('document', {
      documentElement: { getAttribute: () => null },
    });
    vi.stubGlobal('netflix', netflixRoot);

    startNetflixMainHook();
    const handled = await requestNetflixCadmiumSeek(65_432, mainWin, 200);
    expect(handled).toBe(true);
    expect(seek).toHaveBeenLastCalledWith(65_432);
  });
});

describe('createCompanionBackgroundBridge', () => {
  it('tracks multi-tab ports, replays on request-sync, routes commands & focus-tab, pings for MV3 keepalive, and closes WS on last tab disconnect', async () => {
    vi.useFakeTimers();

    const connectListeners = new Set<(port: CompanionBackgroundPortLike) => void>();
    const sockets: FakeWebSocket[] = [];
    const tabUpdates: Array<{ readonly tabId: number; readonly active: boolean }> = [];
    const windowUpdates: Array<{ readonly windowId: number; readonly focused: boolean }> = [];

    const bridge = createCompanionBackgroundBridge({
      onConnect: {
        addListener: (cb) => connectListeners.add(cb),
        removeListener: (cb) => connectListeners.delete(cb),
      },
      storage: {
        get: async () => ({ [COMPANION_PORT_STORAGE_KEY]: 48_123 }),
      },
      tabs: {
        update: async (tabId, props) => {
          tabUpdates.push({ tabId, active: props.active });
          return { windowId: tabId === 101 ? 8 : 9 };
        },
      },
      windows: {
        update: async (windowId, info) => {
          windowUpdates.push({ windowId, focused: info.focused });
        },
      },
      createWebSocket: (url) => {
        const ws = new FakeWebSocket(url);
        sockets.push(ws);
        return ws;
      },
      userAgent: 'Mozilla/5.0 Tabbit/1.4 Chrome/135.0',
      now: () => 90_000,
    });

    const unrelated = new FakePortPair('other-port', 55, 1);
    const noTab = new FakePortPair(COMPANION_PORT_NAME);
    const tab1 = new FakePortPair(COMPANION_PORT_NAME, 101, 7);
    const tab2 = new FakePortPair(COMPANION_PORT_NAME, 202, 9);

    for (const listener of connectListeners) {
      listener(unrelated.background);
      listener(noTab.background);
      listener(tab1.background);
      listener(tab2.background);
    }
    expect(bridge.getTrackedTabIds()).toEqual([101, 202]);

    tab1.content.postMessage({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'content-snapshot',
      siteId: 'netflix',
      title: 'Dark',
      episodeKey: '80100172',
      generation: { contentGeneration: 1, selectionGeneration: 0, clockGeneration: 1 },
      topLang: 'en',
      bottomLang: 'zh-Hant',
      lines: [
        {
          id: 'l1',
          startMs: 1_000,
          endMs: 3_000,
          topText: 'Tick tock',
          bottomText: '滴答滴答',
          machineTranslated: false,
        },
      ],
    });
    tab1.content.postMessage({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'content-tick',
      generation: { contentGeneration: 1, selectionGeneration: 0, clockGeneration: 1 },
      timeMs: 1_200,
      paused: false,
      playbackRate: 1,
      sentAtEpochMs: 90_000,
    });

    await vi.waitFor(() => {
      expect(sockets).toHaveLength(1);
    });
    expect(sockets[0].url).toBe('ws://127.0.0.1:48123/ws?role=extension');
    sockets[0].emitOpen();

    sockets[0].emitServerMessage({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'request-sync',
    });
    expect(sockets[0].sentMessages.map((m) => m.type)).toEqual([
      'session-snapshot',
      'playback-tick',
    ]);
    expect(sockets[0].sentMessages[0]).toMatchObject({ tabId: 101, title: 'Dark' });

    sockets[0].emitServerMessage({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'ping',
      sentAtEpochMs: 12_345,
    });
    expect(sockets[0].sentMessages.at(-1)).toEqual({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'pong',
      sentAtEpochMs: 12_345,
    });

    await vi.advanceTimersByTimeAsync(BACKGROUND_HEARTBEAT_INTERVAL_MS);
    expect(sockets[0].sentMessages.at(-1)).toEqual({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'ping',
      sentAtEpochMs: 90_000,
    });

    sockets[0].emitServerMessage({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'companion-command',
      cmdId: 'focus-1',
      targetTabId: 101,
      action: 'focus-tab',
    });
    await vi.waitFor(() => {
      expect(sockets[0].sentMessages.at(-1)).toMatchObject({
        type: 'command-ack',
        cmdId: 'focus-1',
        ok: true,
        browserHint: 'tabbit',
      });
    });
    expect(tabUpdates).toEqual([{ tabId: 101, active: true }]);
    expect(windowUpdates).toEqual([{ windowId: 8, focused: true }]);

    tab2.content.postMessage({
      version: 1, type: 'content-snapshot', siteId: 'youtube', title: 'Video',
      episodeKey: 'ep-2', episodeVerified: true, selectionGuard: true,
      generation: { contentGeneration: 2, selectionGeneration: 4, clockGeneration: 0 },
      topLang: 'en', bottomLang: 'zh', lines: [],
    });
    const stale = {
      version: 1, type: 'companion-command', action: 'seek-to', cmdId: 'stale-selection',
      timeMs: 30_000, targetTabId: 202, expectedEpisodeKey: 'ep-2', expectedContentGeneration: 2,
    } as const;
    for (const selection of [3, undefined]) {
      sockets[0].emitServerMessage({ ...stale, expectedSelectionGeneration: selection });
      expect(sockets[0].sentMessages.at(-1)).toMatchObject({
        type: 'command-ack', cmdId: 'stale-selection', ok: false, error: 'stale-episode',
      });
      expect(tab2.backgroundSent).toEqual([]);
    }
    sockets[0].emitServerMessage({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'companion-command',
      cmdId: 'seek-2',
      targetTabId: 202,
      expectedEpisodeKey: 'ep-2',
      expectedContentGeneration: 2,
      expectedSelectionGeneration: 4,
      action: 'seek-to',
      timeMs: 30_000,
    });
    expect(tab2.backgroundSent).toEqual([
      {
        version: COMPANION_PROTOCOL_VERSION,
        type: 'content-command',
        cmdId: 'seek-2',
        expectedEpisodeKey: 'ep-2',
        expectedContentGeneration: 2,
        expectedSelectionGeneration: 4,
        action: 'seek-to',
        timeMs: 30_000,
      },
    ]);
    tab2.content.postMessage({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'content-command-ack',
      cmdId: 'seek-2',
      ok: true,
      appliedTimeMs: 30_000,
      paused: false,
      handledAtEpochMs: 90_050,
    });
    expect(sockets[0].sentMessages.at(-1)).toEqual({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'command-ack',
      cmdId: 'seek-2',
      ok: true,
      appliedTimeMs: 30_000,
      paused: false,
      handledAtEpochMs: 90_050,
    });

    sockets[0].emitServerMessage({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'companion-command',
      cmdId: 'missing-tab',
      targetTabId: 999,
      action: 'toggle-play',
    });
    expect(sockets[0].sentMessages.at(-1)).toMatchObject({
      type: 'command-ack',
      cmdId: 'missing-tab',
      ok: false,
      error: 'tab-not-found',
    });

    tab1.content.disconnect();
    expect(bridge.getTrackedTabIds()).toEqual([202]);
    expect(sockets[0].sentMessages.at(-1)).toEqual({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'tab-closed',
      tabId: 101,
    });
    expect(sockets[0].readyState).toBe(1);

    tab2.content.disconnect();
    expect(bridge.getTrackedTabIds()).toEqual([]);
    expect(sockets[0].sentMessages.at(-1)).toEqual({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'tab-closed',
      tabId: 202,
    });
    expect(sockets[0].readyState).toBe(3);

    await vi.advanceTimersByTimeAsync(20_000);
    expect(sockets).toHaveLength(1);

    bridge.dispose();
  });

  it('keeps one managed WebSocket when an obsolete storage read finishes during a newer connection', async () => {
    const listeners = new Set<(port: CompanionBackgroundPortLike) => void>();
    const sockets: FakeWebSocket[] = [];
    const oldRead = Promise.withResolvers<Record<string, unknown>>();
    const activeRead = Promise.withResolvers<Record<string, unknown>>();
    const storageGet = vi.fn()
      .mockReturnValueOnce(oldRead.promise)
      .mockReturnValue(activeRead.promise);
    const bridge = createCompanionBackgroundBridge({
      onConnect: {
        addListener: (cb) => listeners.add(cb),
        removeListener: (cb) => listeners.delete(cb),
      },
      storage: { get: storageGet },
      createWebSocket: (url) => {
        const ws = new FakeWebSocket(url);
        sockets.push(ws);
        return ws;
      },
    });
    const tick = {
      version: 1, type: 'content-tick', timeMs: 0, paused: false, playbackRate: 1,
      generation: { contentGeneration: 1, selectionGeneration: 0, clockGeneration: 1 },
      sentAtEpochMs: 1_000,
    };
    const oldTab = new FakePortPair(COMPANION_PORT_NAME, 1, 1);
    const newTab = new FakePortPair(COMPANION_PORT_NAME, 2, 1);
    for (const listener of listeners) listener(oldTab.background);
    oldTab.content.postMessage(tick);
    oldTab.content.disconnect();
    for (const listener of listeners) listener(newTab.background);
    newTab.content.postMessage(tick);
    oldRead.resolve({});
    await Promise.resolve();
    await Promise.resolve();
    newTab.content.postMessage(tick);
    activeRead.resolve({});
    await Promise.resolve();
    await Promise.resolve();

    expect(storageGet).toHaveBeenCalledTimes(2);
    expect(sockets).toHaveLength(1);
    newTab.content.disconnect();
    expect(sockets.every((socket) => socket.readyState === 3)).toBe(true);
    bridge.dispose();
  });

  it('uses bounded reconnect backoff while tabs exist and falls back to default port', async () => {
    vi.useFakeTimers();

    const connectListeners = new Set<(port: CompanionBackgroundPortLike) => void>();
    const sockets: FakeWebSocket[] = [];

    const bridge = createCompanionBackgroundBridge({
      onConnect: {
        addListener: (cb) => connectListeners.add(cb),
        removeListener: (cb) => connectListeners.delete(cb),
      },
      storage: {
        get: async () => ({}),
      },
      createWebSocket: (url) => {
        const ws = new FakeWebSocket(url);
        sockets.push(ws);
        return ws;
      },
    });

    const tab = new FakePortPair(COMPANION_PORT_NAME, 7, 1);
    for (const listener of connectListeners) listener(tab.background);
    tab.content.postMessage({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'content-tick',
      generation: { contentGeneration: 1, selectionGeneration: 0, clockGeneration: 1 },
      timeMs: 0,
      paused: false,
      playbackRate: 1,
      sentAtEpochMs: 1_000,
    });

    await vi.waitFor(() => {
      expect(sockets).toHaveLength(1);
    });
    expect(sockets[0].url).toBe(
      `ws://127.0.0.1:${COMPANION_DEFAULT_PORT}/ws?role=extension`,
    );

    const delays = [...BACKGROUND_RECONNECT_DELAYS_MS, 2_000];
    for (let i = 0; i < delays.length; i += 1) {
      sockets[i].emitError();
      sockets[i].emitClose(1006);
      await vi.advanceTimersByTimeAsync(delays[i] - 1);
      expect(sockets).toHaveLength(i + 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(sockets).toHaveLength(i + 2);
    }

    expect(detectBrowserHint('Mozilla/5.0 Tabbit/2.0')).toBe('tabbit');
    expect(detectBrowserHint('Mozilla/5.0 Chrome/135.0')).toBe('chrome');

    bridge.dispose();
  });
});

describe('PiP toggle menu integration and i18n', () => {
  it('renders localized PiP menu button and invokes onTogglePictureInPicture on click', () => {
    expect(translate('zh-Hant', 'toggle.pip')).toBe('畫中畫');
    expect(translate('zh-Hans', 'toggle.pip')).toBe('画中画');
    expect(translate('en', 'toggle.pip')).toBe('Picture-in-Picture');
    expect(translate('zh-Hant', 'toggle.pipExit')).toBe('退出畫中畫');
    expect(translate('zh-Hans', 'toggle.pipExit')).toBe('退出画中画');
    expect(translate('en', 'toggle.pipExit')).toBe('Exit Picture-in-Picture');

    const createdButtons: Array<{
      className: string;
      textContent: string;
      click: () => void;
    }> = [];

    class MiniNode {
      lang = '';
      readonly tagName: string;
      readonly dataset: Record<string, string> = {};
      readonly style: Record<string, string> = {};
      readonly attributes = new Map<string, string>();
      readonly children: MiniNode[] = [];
      readonly options: Array<{ value: string; disabled: boolean }> = [];
      readonly classList = {
        toggle: () => false,
      };
      id = '';
      className = '';
      type = '';
      title = '';
      value = '';
      disabled = false;
      hidden = false;
      textContent = '';
      parentElement: MiniNode | null = null;
      readonly #listeners = new Map<string, Array<(event: unknown) => void>>();

      constructor(tagName: string) {
        this.tagName = tagName;
      }

      attachShadow(): MiniNode {
        return new MiniNode('shadow');
      }

      append(...nodes: MiniNode[]): void {
        for (const node of nodes) {
          node.parentElement = this;
          this.children.push(node);
          if (this.tagName === 'select' && node.tagName === 'option') {
            this.options.push(node);
          }
        }
      }

      insertBefore(node: MiniNode): MiniNode {
        node.parentElement = this;
        this.children.push(node);
        return node;
      }

      replaceChildren(): void {
        this.children.length = 0;
        this.options.length = 0;
      }

      setAttribute(name: string, value: string): void {
        this.attributes.set(name, value);
      }

      addEventListener(type: string, cb: (event: unknown) => void): void {
        const list = this.#listeners.get(type) ?? [];
        list.push(cb);
        this.#listeners.set(type, list);
      }

      removeEventListener(): void {}

      click(): void {
        for (const cb of this.#listeners.get('click') ?? []) {
          cb({ stopPropagation() {} });
        }
      }

      getBoundingClientRect() {
        return { top: 600, bottom: 640, right: 900, width: 300, height: 300 };
      }

      contains(): boolean {
        return false;
      }

      remove(): void {}
    }

    let pipElement: unknown = null;
    const documentElement = new MiniNode('html');
    const options: MiniNode[] = [];
    vi.stubGlobal('document', {
      documentElement,
      get pictureInPictureElement() {
        return pipElement;
      },
      createElement(tag: string) {
        const node = new MiniNode(tag);
        if (tag === 'button') createdButtons.push(node);
        if (tag === 'option') options.push(node);
        return node;
      },
      addEventListener() {},
      removeEventListener() {},
    });
    vi.stubGlobal('window', {
      innerWidth: 1_280,
      innerHeight: 720,
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
      addEventListener() {},
      removeEventListener() {},
    });

    const onTogglePictureInPicture = vi.fn();
    const anchor = new MiniNode('div');
    const view = createToggleView(
      anchor as unknown as HTMLElement,
      false,
      'youtube',
      {
        onToggle: vi.fn(),
        onOpenLanguagePair: vi.fn(),
        onSelectLanguagePair: vi.fn(),
        onReloadOfficialTracks: vi.fn(),
        onAiRetranslateBottom: vi.fn(),
        onTogglePictureInPicture,
        onOpenSettings: vi.fn(),
      },
    );

    const pipButton = createdButtons.find((btn) => btn.textContent === '畫中畫');
    expect(pipButton).toBeDefined();

    const pref = { version: 1 as const, top: 'en', bottom: 'zh-Hant' };
    const catalog = [{ language: 'en', label: 'English' }];
    view.render(true, 'ready', 'ja', catalog, pref);
    expect(options.at(-1)?.textContent).toBe('英語 · en');
    expect(pipButton?.textContent).toBe('ピクチャー イン ピクチャー');
    expect(anchor.children[0].lang).toBe('ja');
    expect(documentElement.children[0].lang).toBe('ja');
    view.render(true, 'ready', 'ko', catalog, pref);
    expect(options.at(-1)?.textContent).toBe('영어 · en');
    expect(pipButton?.textContent).toBe('PIP 모드');
    expect(anchor.children[0].lang).toBe('ko');
    expect(documentElement.children[0].lang).toBe('ko');

    view.render(true, 'ready', 'zh-Hans', [], pref);
    expect(pipButton?.textContent).toBe('画中画');

    view.render(true, 'ready', 'en', [], pref);
    expect(pipButton?.textContent).toBe('Picture-in-Picture');

    pipElement = {};
    view.render(true, 'ready', 'en', [], pref);
    expect(pipButton?.textContent).toBe('Exit Picture-in-Picture');

    pipButton?.click();
    expect(onTogglePictureInPicture).toHaveBeenCalledTimes(1);

    view.destroy();
  });

  it('detects Shadow DOM PiP (Disney+ case), clamps aspectRatio, and handles exit-pip and prompt-pip commands', async () => {
    const shadowHost = { tagName: 'DISNEY-PLAYER' };
    const shadowRoot: { pictureInPictureElement: unknown } = {
      pictureInPictureElement: null,
    };
    const exitPictureInPicture = vi.fn(async () => {
      shadowRoot.pictureInPictureElement = null;
      doc.pictureInPictureElement = null;
    });
    const doc: {
      pictureInPictureEnabled: boolean;
      pictureInPictureElement: unknown;
      exitPictureInPicture: () => Promise<void>;
    } = {
      pictureInPictureEnabled: true,
      pictureInPictureElement: null,
      exitPictureInPicture,
    };

    const video = Object.assign(new FakeVideo(), {
      videoWidth: 1920,
      videoHeight: 1080,
      disablePictureInPicture: true,
      getRootNode: () => shadowRoot,
      requestPictureInPicture: vi.fn(async () => {
        shadowRoot.pictureInPictureElement = video;
        doc.pictureInPictureElement = shadowHost;
      }),
    });

    expect(isElementInPictureInPicture(video, doc)).toBe(false);
    expect(readVideoPipState(video, doc)).toEqual({
      active: false,
      aspectRatio: 1920 / 1080,
    });

    expect(await toggleNativePictureInPicture(video, doc)).toBe(true);
    expect(video.disablePictureInPicture).toBe(false);
    expect(isElementInPictureInPicture(video, doc)).toBe(true);
    expect(readVideoPipState(video, doc)).toEqual({
      active: true,
      aspectRatio: 1920 / 1080,
    });

    const extremeWide = { videoWidth: 1000, videoHeight: 100 };
    const extremeTall = { videoWidth: 100, videoHeight: 1000 };
    const zeroDim = { videoWidth: 0, videoHeight: 0 };
    expect(readVideoPipState(extremeWide, doc)).toEqual({
      active: false,
      aspectRatio: 4.0,
    });
    expect(readVideoPipState(extremeTall, doc)).toEqual({
      active: false,
      aspectRatio: 0.25,
    });
    expect(readVideoPipState(zeroDim, doc)).toEqual({ active: false });

    const pair = new FakePortPair(COMPANION_PORT_NAME, 44, 100);
    const onPromptPip = vi.fn();
    const bridge = new CompanionContentBridge(
      {
        siteId: 'disneyplus',
        getVideo: () => video,
        getPlaybackTimeMs: () => video.currentTime * 1_000,
        getGeneration: () => ({
          contentGeneration: 1,
          selectionGeneration: 0,
          clockGeneration: 1,
        }),
        onPromptPip,
      },
      {
        connectPort: () => pair.content,
        document: doc,
        now: () => 20_000,
      },
    );

    const gen = { contentGeneration: 1, selectionGeneration: 0, clockGeneration: 1 };
    bridge.syncTick({
      generation: gen,
      timeMs: 10_000,
      paused: true,
      playbackRate: 1,
      pip: { active: true, aspectRatio: 16 / 9 },
    });
    bridge.syncTick({
      generation: gen,
      timeMs: 10_000,
      paused: true,
      playbackRate: 1,
      pip: { active: true, aspectRatio: 16 / 9 },
    });
    expect(pair.contentSent).toHaveLength(1);

    bridge.syncTick({
      generation: gen,
      timeMs: 10_000,
      paused: true,
      playbackRate: 1,
      pip: { active: true, aspectRatio: 2.0 },
    });
    expect(pair.contentSent).toHaveLength(2);
    expect(pair.contentSent[1]).toMatchObject({
      type: 'content-tick',
      pip: { active: true, aspectRatio: 2.0 },
    });

    const guard = bindPlayback(bridge, pair, 'disneyplus');
    pair.background.postMessage({
      ...guard,
      version: COMPANION_PROTOCOL_VERSION,
      type: 'content-command',
      cmdId: 'prompt-while-active',
      action: 'prompt-pip',
    });
    await vi.waitFor(() => {
      expect(pair.contentSent).toContainEqual(
        expect.objectContaining({
          type: 'content-command-ack',
          cmdId: 'prompt-while-active',
          ok: true,
        }),
      );
    });
    expect(onPromptPip).not.toHaveBeenCalled();

    pair.background.postMessage({
      ...guard,
      version: COMPANION_PROTOCOL_VERSION,
      type: 'content-command',
      cmdId: 'exit-1',
      action: 'exit-pip',
    });
    await vi.waitFor(() => {
      expect(pair.contentSent).toContainEqual(
        expect.objectContaining({
          type: 'content-command-ack',
          cmdId: 'exit-1',
          ok: true,
        }),
      );
    });
    expect(exitPictureInPicture).toHaveBeenCalledTimes(1);
    expect(isElementInPictureInPicture(video, doc)).toBe(false);

    pair.background.postMessage({
      ...guard,
      version: COMPANION_PROTOCOL_VERSION,
      type: 'content-command',
      cmdId: 'exit-already-out',
      action: 'exit-pip',
    });
    await vi.waitFor(() => {
      expect(pair.contentSent).toContainEqual(
        expect.objectContaining({
          type: 'content-command-ack',
          cmdId: 'exit-already-out',
          ok: true,
        }),
      );
    });
    expect(exitPictureInPicture).toHaveBeenCalledTimes(1);

    pair.background.postMessage({
      ...guard,
      version: COMPANION_PROTOCOL_VERSION,
      type: 'content-command',
      cmdId: 'prompt-now',
      action: 'prompt-pip',
    });
    await vi.waitFor(() => {
      expect(pair.contentSent).toContainEqual(
        expect.objectContaining({
          type: 'content-command-ack',
          cmdId: 'prompt-now',
          ok: true,
        }),
      );
    });
    expect(onPromptPip).toHaveBeenCalledTimes(1);

    bridge.destroy();
  });

  it('forwards pip ticks, handles prompt-pip (activate + forward + single ack), and forwards exit-pip in background bridge', async () => {
    const connectListeners = new Set<(port: CompanionBackgroundPortLike) => void>();
    const sockets: FakeWebSocket[] = [];
    const tabUpdates: Array<{ readonly tabId: number; readonly active: boolean }> = [];
    const windowUpdates: Array<{ readonly windowId: number; readonly focused: boolean }> = [];

    const bridge = createCompanionBackgroundBridge({
      onConnect: {
        addListener: (cb) => connectListeners.add(cb),
        removeListener: (cb) => connectListeners.delete(cb),
      },
      storage: { get: async () => ({}) },
      tabs: {
        update: async (tabId, props) => {
          tabUpdates.push({ tabId, active: props.active });
          return { windowId: 5 };
        },
      },
      windows: {
        update: async (windowId, info) => {
          windowUpdates.push({ windowId, focused: info.focused });
        },
      },
      createWebSocket: (url) => {
        const ws = new FakeWebSocket(url);
        sockets.push(ws);
        return ws;
      },
      userAgent: 'Mozilla/5.0 Chrome/135.0',
      now: () => 50_000,
    });

    const tab = new FakePortPair(COMPANION_PORT_NAME, 77, 5);
    for (const listener of connectListeners) listener(tab.background);
    tab.content.postMessage({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'content-tick',
      generation: { contentGeneration: 1, selectionGeneration: 0, clockGeneration: 1 },
      timeMs: 2_500,
      paused: false,
      playbackRate: 1,
      sentAtEpochMs: 50_000,
      pip: { active: true, aspectRatio: 16 / 9 },
    });

    await vi.waitFor(() => expect(sockets).toHaveLength(1));
    sockets[0].emitOpen();
    sockets[0].emitServerMessage({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'request-sync',
    });
    expect(sockets[0].sentMessages.at(-1)).toMatchObject({
      type: 'playback-tick',
      tabId: 77,
      pip: { active: true, aspectRatio: 16 / 9 },
    });

    tab.content.postMessage({
      version: 1, type: 'content-snapshot', siteId: 'youtube', title: 'Video',
      episodeKey: 'ep-77', selectionGuard: true,
      generation: { contentGeneration: 1, selectionGeneration: 0, clockGeneration: 1 },
      topLang: 'en', bottomLang: 'zh', lines: [],
    });
    const guard = {
      expectedEpisodeKey: 'ep-77', expectedContentGeneration: 1, expectedSelectionGeneration: 0,
    };
    sockets[0].emitServerMessage({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'companion-command',
      cmdId: 'prompt-77',
      targetTabId: 77,
      ...guard,
      action: 'prompt-pip',
    });
    expect(tab.backgroundSent).toContainEqual({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'content-command',
      cmdId: 'prompt-77',
      ...guard,
      action: 'prompt-pip',
    });
    tab.content.postMessage({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'content-command-ack',
      cmdId: 'prompt-77',
      ok: true,
      handledAtEpochMs: 50_001,
    });
    await vi.waitFor(() => {
      const acks = sockets[0].sentMessages.filter(
        (m) => m.type === 'command-ack' && m.cmdId === 'prompt-77',
      );
      expect(acks).toHaveLength(1);
      expect(acks[0]).toMatchObject({
        type: 'command-ack',
        cmdId: 'prompt-77',
        ok: true,
        browserHint: 'chrome',
      });
    });
    expect(tabUpdates).toEqual([{ tabId: 77, active: true }]);
    expect(windowUpdates).toEqual([{ windowId: 5, focused: true }]);

    sockets[0].emitServerMessage({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'companion-command',
      cmdId: 'exit-77',
      targetTabId: 77,
      ...guard,
      action: 'exit-pip',
    });
    expect(tab.backgroundSent.at(-1)).toEqual({
      version: COMPANION_PROTOCOL_VERSION,
      type: 'content-command',
      cmdId: 'exit-77',
      ...guard,
      action: 'exit-pip',
    });

    bridge.dispose();
  });

  it('shows and auto-dismisses the in-page PiP prompt pill and invokes requestPictureInPicture on click', async () => {
    vi.useFakeTimers();

    class PromptNode {
      lang = '';
      readonly tagName: string;
      readonly dataset: Record<string, string> = {};
      readonly attributes = new Map<string, string>();
      readonly children: PromptNode[] = [];
      className = '';
      type = '';
      textContent = '';
      removed = false;
      readonly #listeners = new Map<string, Array<(event: unknown) => void>>();

      constructor(tagName: string) {
        this.tagName = tagName;
      }

      attachShadow(): PromptNode {
        const shadow = new PromptNode('shadow');
        this.children.push(shadow);
        return shadow;
      }

      append(...nodes: PromptNode[]): void {
        this.children.push(...nodes);
      }

      setAttribute(name: string, value: string): void {
        this.attributes.set(name, value);
      }

      addEventListener(type: string, cb: (event: unknown) => void): void {
        const list = this.#listeners.get(type) ?? [];
        list.push(cb);
        this.#listeners.set(type, list);
      }

      removeEventListener(type: string, cb: (event: unknown) => void): void {
        const list = this.#listeners.get(type);
        if (!list) return;
        const idx = list.indexOf(cb);
        if (idx >= 0) list.splice(idx, 1);
      }

      click(): void {
        for (const cb of this.#listeners.get('click') ?? []) {
          cb({ stopPropagation() {} });
        }
      }

      remove(): void {
        this.removed = true;
      }
    }

    const buttons: PromptNode[] = [];
    vi.stubGlobal('document', {
      pictureInPictureEnabled: true,
      pictureInPictureElement: null,
      createElement(tag: string) {
        const node = new PromptNode(tag);
        if (tag === 'button') buttons.push(node);
        return node;
      },
    });

    const player = new PromptNode('div');
    const requestPictureInPicture = vi.fn(async () => undefined);
    const video = Object.assign(new EventTarget(), {
      disablePictureInPicture: false,
      requestPictureInPicture,
    });
    const onEnterPip = vi.fn();
    const onDismiss = vi.fn();

    showPipPrompt(
      player as unknown as HTMLElement,
      video as unknown as HTMLVideoElement,
      { onEnterPip, onDismiss },
    );

    const actionBtn = buttons.find((b) => b.className === 'action');
    expect(actionBtn?.textContent).toContain('点击开启画中画');
    actionBtn?.click();
    expect(requestPictureInPicture).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(onEnterPip).toHaveBeenCalledTimes(1));
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(player.children[0].removed).toBe(true);

    const onTimeoutDismiss = vi.fn();
    showPipPrompt(
      player as unknown as HTMLElement,
      video as unknown as HTMLVideoElement,
      { language: 'ja', onDismiss: onTimeoutDismiss },
    );
    expect(player.children[1].lang).toBe('ja');
    expect(buttons.at(-2)?.textContent).toContain('コード編集に戻る');
    expect(buttons.at(-1)?.attributes.get('aria-label')).toBe('案内を閉じる');
    await vi.advanceTimersByTimeAsync(PIP_PROMPT_TIMEOUT_MS);
    expect(onTimeoutDismiss).toHaveBeenCalledTimes(1);

    const onEventDismiss = vi.fn();
    showPipPrompt(
      player as unknown as HTMLElement,
      video as unknown as HTMLVideoElement,
      { language: 'ko', onDismiss: onEventDismiss },
    );
    expect(player.children[2].lang).toBe('ko');
    expect(buttons.at(-2)?.textContent).toContain('코드 편집으로 돌아가기');
    expect(buttons.at(-1)?.attributes.get('aria-label')).toBe('안내 닫기');
    video.dispatchEvent(new Event('enterpictureinpicture'));
    expect(onEventDismiss).toHaveBeenCalledTimes(1);
  });

  it('mounts showPipPrompt into documentElement or fullscreenElement when present so player gesture overlays cannot swallow clicks', () => {
    class SimpleNode {
      readonly children: SimpleNode[] = [];
      readonly dataset: Record<string, string> = {};
      textContent = '';
      className = '';
      type = '';
      parentElement: SimpleNode | null = null;
      removed = false;

      append(...nodes: SimpleNode[]): void {
        for (const node of nodes) {
          node.parentElement = this;
          this.children.push(node);
        }
      }
      attachShadow(): SimpleNode {
        return new SimpleNode();
      }
      setAttribute(): void {}
      addEventListener(): void {}
      removeEventListener(): void {}
      remove(): void {
        this.removed = true;
      }
    }

    const docEl = new SimpleNode();
    const fullscreenEl = new SimpleNode();
    const player = new SimpleNode();
    const docListeners = new Map<string, () => void>();
    const fakeDoc: Record<string, unknown> = {
      documentElement: docEl,
      fullscreenElement: null,
      createElement() {
        return new SimpleNode();
      },
      addEventListener(type: string, cb: () => void) {
        docListeners.set(type, cb);
      },
      removeEventListener(type: string) {
        docListeners.delete(type);
      },
    };
    vi.stubGlobal('document', fakeDoc);

    const video = new EventTarget() as unknown as HTMLVideoElement;
    const handle = showPipPrompt(player as unknown as HTMLElement, video, {
      timeoutMs: 0,
    });
    expect(docEl.children).toHaveLength(1);
    expect(player.children).toHaveLength(0);

    fakeDoc.fullscreenElement = fullscreenEl;
    docListeners.get('fullscreenchange')?.();
    expect(fullscreenEl.children).toHaveLength(1);

    handle.dismiss();
    expect(docListeners.has('fullscreenchange')).toBe(false);
  });
});
