import { describe, expect, it } from 'vitest';

import {
  INITIAL_ARBITRATOR_STATE,
  reduceArbitrator,
  selectTabListMessage,
  type ArbitratorState,
} from '../src/companion/arbitrator';
import type {
  CompanionGeneration,
  PairedSubtitleLine,
  PlaybackTickMessage,
  SessionSnapshotMessage,
} from '../src/companion/protocol';

const sampleLines: readonly PairedSubtitleLine[] = [
  {
    id: 'line-0-1000-3000',
    startMs: 1_000,
    endMs: 3_000,
    topText: 'Hello',
    bottomText: '你好',
    machineTranslated: false,
  },
];

function gen(
  contentGeneration = 1,
  selectionGeneration = 0,
  clockGeneration = 0,
): CompanionGeneration {
  return { contentGeneration, selectionGeneration, clockGeneration };
}

function makeSnapshot(
  tabId: number,
  overrides: Partial<SessionSnapshotMessage> = {},
): SessionSnapshotMessage {
  return {
    version: 1,
    type: 'session-snapshot',
    tabId,
    siteId: 'netflix',
    title: `Show ${tabId}`,
    episodeKey: `ep-${tabId}`,
    generation: gen(1, 0, 0),
    topLang: 'en',
    bottomLang: 'zh-Hans',
    lines: sampleLines,
    ...overrides,
  };
}

function makeTick(
  tabId: number,
  overrides: Partial<PlaybackTickMessage> = {},
): PlaybackTickMessage {
  return {
    version: 1,
    type: 'playback-tick',
    tabId,
    generation: gen(1, 0, 0),
    timeMs: 1_500,
    paused: false,
    playbackRate: 1,
    sentAtEpochMs: 1_700_000_000_000,
    ...overrides,
  };
}

function applyAll(
  initial: ArbitratorState,
  events: Parameters<typeof reduceArbitrator>[1][],
): ArbitratorState {
  let state = initial;
  for (const event of events) {
    const result = reduceArbitrator(state, event);
    expect(result.accepted).toBe(true);
    state = result.state;
  }
  return state;
}

describe('companion multi-tab arbitrator', () => {
  it('preempts to whichever tab most recently started playing without heartbeat ping-pong', () => {
    let state = applyAll(INITIAL_ARBITRATOR_STATE, [
      { type: 'snapshot', message: makeSnapshot(1) },
      { type: 'tick', message: makeTick(1, { paused: false, timeMs: 1_000 }) },
      { type: 'snapshot', message: makeSnapshot(2, { siteId: 'youtube' }) },
    ]);
    expect(state.activeTabId).toBe(1);

    const tab2Play = reduceArbitrator(state, {
      type: 'tick',
      message: makeTick(2, { paused: false, timeMs: 2_000 }),
    });
    expect(tab2Play.accepted).toBe(true);
    expect(tab2Play.activeTabChanged).toBe(true);
    expect(tab2Play.state.activeTabId).toBe(2);
    state = tab2Play.state;

    const tab1Heartbeat = reduceArbitrator(state, {
      type: 'tick',
      message: makeTick(1, { paused: false, timeMs: 1_250 }),
    });
    expect(tab1Heartbeat.accepted).toBe(true);
    expect(tab1Heartbeat.activeTabChanged).toBe(false);
    expect(tab1Heartbeat.tabListChanged).toBe(false);
    expect(tab1Heartbeat.state.activeTabId).toBe(2);
  });

  it('retains the active tab when all live tabs pause, and falls back to a still-playing tab if active pauses', () => {
    const bothPlaying = applyAll(INITIAL_ARBITRATOR_STATE, [
      { type: 'snapshot', message: makeSnapshot(1) },
      { type: 'tick', message: makeTick(1, { paused: false }) },
      { type: 'snapshot', message: makeSnapshot(2) },
      { type: 'tick', message: makeTick(2, { paused: false }) },
    ]);
    expect(bothPlaying.activeTabId).toBe(2);

    const tab2Paused = reduceArbitrator(bothPlaying, {
      type: 'tick',
      message: makeTick(2, { paused: true }),
    });
    expect(tab2Paused.state.activeTabId).toBe(1);

    const allPaused = reduceArbitrator(tab2Paused.state, {
      type: 'tick',
      message: makeTick(1, { paused: true }),
    });
    expect(allPaused.state.activeTabId).toBe(1);
    expect(allPaused.activeTabChanged).toBe(false);
  });

  it('keeps a pinned tab active across competing playback and next-episode snapshots', () => {
    const pinned = applyAll(INITIAL_ARBITRATOR_STATE, [
      { type: 'snapshot', message: makeSnapshot(1, { title: 'Ep 1', episodeKey: 'e1' }) },
      { type: 'tick', message: makeTick(1, { paused: true }) },
      { type: 'pin-tab', tabId: 1 },
      { type: 'snapshot', message: makeSnapshot(2, { siteId: 'max' }) },
      { type: 'tick', message: makeTick(2, { paused: false }) },
    ]);
    expect(pinned.pinnedTabId).toBe(1);
    expect(pinned.activeTabId).toBe(1);

    const nextEpisode = reduceArbitrator(pinned, {
      type: 'snapshot',
      message: makeSnapshot(1, {
        title: 'Ep 2',
        episodeKey: 'e2',
        generation: gen(2, 0, 0),
      }),
    });
    expect(nextEpisode.accepted).toBe(true);
    expect(nextEpisode.state.pinnedTabId).toBe(1);
    expect(nextEpisode.state.activeTabId).toBe(1);
    expect(nextEpisode.state.tabs.get(1)?.episodeKey).toBe('e2');
    expect(nextEpisode.state.tabs.get(1)?.title).toBe('Ep 2');

    const unpinned = reduceArbitrator(nextEpisode.state, {
      type: 'pin-tab',
      tabId: null,
    });
    expect(unpinned.accepted).toBe(true);
    expect(unpinned.state.pinnedTabId).toBeNull();
    expect(unpinned.state.activeTabId).toBe(2);
    expect(unpinned.activeTabChanged).toBe(true);
  });

  it('unpins and falls back to playing or best paused tab when the pinned tab closes', () => {
    const withPlayingFallback = applyAll(INITIAL_ARBITRATOR_STATE, [
      { type: 'snapshot', message: makeSnapshot(1) },
      { type: 'pin-tab', tabId: 1 },
      { type: 'snapshot', message: makeSnapshot(2) },
      { type: 'tick', message: makeTick(2, { paused: false }) },
    ]);

    const afterClose = reduceArbitrator(withPlayingFallback, {
      type: 'tab-closed',
      tabId: 1,
    });
    expect(afterClose.accepted).toBe(true);
    expect(afterClose.state.pinnedTabId).toBeNull();
    expect(afterClose.state.activeTabId).toBe(2);
    expect(afterClose.state.tabs.has(1)).toBe(false);

    const pausedWithSubPreference = applyAll(INITIAL_ARBITRATOR_STATE, [
      { type: 'snapshot', message: makeSnapshot(1) },
      { type: 'pin-tab', tabId: 1 },
      { type: 'snapshot', message: makeSnapshot(2, { lines: [] }) },
      { type: 'snapshot', message: makeSnapshot(3, { lines: sampleLines }) },
    ]);

    const closePinnedPaused = reduceArbitrator(pausedWithSubPreference, {
      type: 'tab-closed',
      tabId: 1,
    });
    expect(closePinnedPaused.state.pinnedTabId).toBeNull();
    expect(closePinnedPaused.state.activeTabId).toBe(3);

    const closeRest = applyAll(closePinnedPaused.state, [
      { type: 'tab-closed', tabId: 3 },
      { type: 'tab-closed', tabId: 2 },
    ]);
    expect(closeRest.activeTabId).toBeNull();
    expect(closeRest.pinnedTabId).toBeNull();
    expect(selectTabListMessage(closeRest)).toEqual({
      version: 1,
      type: 'tab-list',
      tabs: [],
      activeTabId: null,
      pinnedTabId: null,
    });
  });

  it('drops stale content, selection, and clock generations on both snapshots and ticks', () => {
    const state = applyAll(INITIAL_ARBITRATOR_STATE, [
      {
        type: 'snapshot',
        message: makeSnapshot(1, { generation: gen(3, 2, 5) }),
      },
    ]);

    const staleGens: CompanionGeneration[] = [
      gen(2, 9, 9),
      gen(3, 1, 9),
      gen(3, 2, 4),
    ];

    for (const stale of staleGens) {
      const snapResult = reduceArbitrator(state, {
        type: 'snapshot',
        message: makeSnapshot(1, { generation: stale }),
      });
      expect(snapResult).toEqual({
        accepted: false,
        state,
        activeTabChanged: false,
        tabListChanged: false,
        reason: 'stale-generation',
      });

      const tickResult = reduceArbitrator(state, {
        type: 'tick',
        message: makeTick(1, { generation: stale }),
      });
      expect(tickResult).toEqual({
        accepted: false,
        state,
        activeTabChanged: false,
        tabListChanged: false,
        reason: 'stale-generation',
      });
    }

    const seekTick = reduceArbitrator(state, {
      type: 'tick',
      message: makeTick(1, { generation: gen(3, 2, 6), timeMs: 9_000 }),
    });
    expect(seekTick.accepted).toBe(true);
    expect(seekTick.state.tabs.get(1)?.generation).toEqual(gen(3, 2, 5));
    expect(seekTick.state.tabs.get(1)?.lastTick?.generation).toEqual(gen(3, 2, 6));

    const preSeekTick = reduceArbitrator(seekTick.state, {
      type: 'tick',
      message: makeTick(1, { generation: gen(3, 2, 5), timeMs: 1_500 }),
    });
    expect(preSeekTick.accepted).toBe(false);
    if (!preSeekTick.accepted) {
      expect(preSeekTick.reason).toBe('stale-generation');
    }
  });

  it('keeps an early episode tick separate and pairs it with the next matching snapshot', () => {
    const earlyTick = makeTick(1, { generation: gen(2, 0, 1), timeMs: 3_000 });
    const early = applyAll(INITIAL_ARBITRATOR_STATE, [
      { type: 'snapshot', message: makeSnapshot(1, { generation: gen(1, 0, 0), episodeKey: 'e1' }) },
      { type: 'tick', message: earlyTick },
    ]);
    expect(early.tabs.get(1)).toMatchObject({ episodeKey: 'e1', generation: gen(1, 0, 0), lastTick: earlyTick });
    const matching = applyAll(early, [
      { type: 'snapshot', message: makeSnapshot(1, { generation: gen(2, 0, 0), episodeKey: 'e2' }) },
    ]);
    expect(matching.tabs.get(1)).toMatchObject({ episodeKey: 'e2', generation: gen(2, 0, 0), lastTick: earlyTick });
    const changedTracks = applyAll(matching, [
      { type: 'snapshot', message: makeSnapshot(1, { generation: gen(2, 1, 0), episodeKey: 'e2' }) },
    ]);
    expect(changedTracks.tabs.get(1)?.lastTick).toBeUndefined();
  });

  it('rejects ticks, pins, and closes for unknown tabs and emits deterministic tab-list summaries', () => {
    const tickUnknown = reduceArbitrator(INITIAL_ARBITRATOR_STATE, {
      type: 'tick',
      message: makeTick(77),
    });
    expect(tickUnknown).toEqual({
      accepted: false,
      state: INITIAL_ARBITRATOR_STATE,
      activeTabChanged: false,
      tabListChanged: false,
      reason: 'unknown-tab',
    });

    const pinUnknown = reduceArbitrator(INITIAL_ARBITRATOR_STATE, {
      type: 'pin-tab',
      tabId: 77,
    });
    expect(pinUnknown).toEqual({
      accepted: false,
      state: INITIAL_ARBITRATOR_STATE,
      activeTabChanged: false,
      tabListChanged: false,
      reason: 'unknown-tab',
    });

    const closeUnknown = reduceArbitrator(INITIAL_ARBITRATOR_STATE, {
      type: 'tab-closed',
      tabId: 77,
    });
    expect(closeUnknown).toEqual({
      accepted: false,
      state: INITIAL_ARBITRATOR_STATE,
      activeTabChanged: false,
      tabListChanged: false,
      reason: 'unknown-tab',
    });

    const multi = applyAll(INITIAL_ARBITRATOR_STATE, [
      {
        type: 'snapshot',
        message: makeSnapshot(20, {
          siteId: 'primevideo',
          title: 'Fallout',
          episodeKey: 's1e1',
          lines: [],
        }),
      },
      {
        type: 'snapshot',
        message: makeSnapshot(5, {
          siteId: 'netflix',
          title: 'Dark',
          episodeKey: 's1e1',
          lines: sampleLines,
        }),
      },
      { type: 'tick', message: makeTick(5, { paused: false }) },
      { type: 'pin-tab', tabId: 5 },
    ]);

    expect(selectTabListMessage(multi)).toEqual({
      version: 1,
      type: 'tab-list',
      tabs: [
        {
          tabId: 5,
          siteId: 'netflix',
          title: 'Dark',
          episodeKey: 's1e1',
          playing: true,
          hasSubtitles: true,
        },
        {
          tabId: 20,
          siteId: 'primevideo',
          title: 'Fallout',
          episodeKey: 's1e1',
          playing: false,
          hasSubtitles: false,
        },
      ],
      activeTabId: 5,
      pinnedTabId: 5,
    });
  });
});
