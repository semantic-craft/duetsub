import type { SiteId } from '../core/contracts';
import {
  COMPANION_PROTOCOL_VERSION,
  isStaleGeneration,
  type CompanionGeneration,
  type PairedSubtitleLine,
  type PlaybackTickMessage,
  type SessionSnapshotMessage,
  type TabListMessage,
  type TabSummary,
} from './protocol';

export interface ArbitratedTab {
  readonly tabId: number;
  readonly siteId: SiteId;
  readonly title: string;
  readonly episodeKey: string;
  readonly selectionGuard?: boolean;
  readonly episodeVerified?: boolean;
  readonly generation: CompanionGeneration;
  readonly topLang: string;
  readonly bottomLang: string;
  readonly lines: readonly PairedSubtitleLine[];
  readonly playing: boolean;
  readonly hasSubtitles: boolean;
  readonly lastTick?: PlaybackTickMessage;
  readonly lastPlayingSeq: number;
  readonly lastActiveSeq: number;
  readonly lastSeenSeq: number;
}

export interface ArbitratorState {
  readonly tabs: ReadonlyMap<number, ArbitratedTab>;
  readonly activeTabId: number | null;
  readonly pinnedTabId: number | null;
  readonly seq: number;
}

export const INITIAL_ARBITRATOR_STATE: ArbitratorState = {
  tabs: new Map(),
  activeTabId: null,
  pinnedTabId: null,
  seq: 0,
};

export type ArbitratorEvent =
  | {
      readonly type: 'snapshot';
      readonly message: SessionSnapshotMessage;
    }
  | {
      readonly type: 'tick';
      readonly message: PlaybackTickMessage;
    }
  | {
      readonly type: 'tab-closed';
      readonly tabId: number;
    }
  | {
      readonly type: 'pin-tab';
      readonly tabId: number | null;
    };

export type ArbitratorRejectReason = 'stale-generation' | 'unknown-tab';

export type ArbitratorResult =
  | {
      readonly accepted: true;
      readonly state: ArbitratorState;
      readonly activeTabChanged: boolean;
      readonly tabListChanged: boolean;
    }
  | {
      readonly accepted: false;
      readonly state: ArbitratorState;
      readonly activeTabChanged: false;
      readonly tabListChanged: false;
      readonly reason: ArbitratorRejectReason;
    };

export function reduceArbitrator(
  state: ArbitratorState,
  event: ArbitratorEvent,
): ArbitratorResult {
  switch (event.type) {
    case 'snapshot':
      return handleSnapshot(state, event.message);
    case 'tick':
      return handleTick(state, event.message);
    case 'tab-closed':
      return handleTabClosed(state, event.tabId);
    case 'pin-tab':
      return handlePinTab(state, event.tabId);
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
}

export function selectTabListMessage(state: ArbitratorState): TabListMessage {
  const tabs: TabSummary[] = [...state.tabs.values()]
    .sort((left, right) => left.tabId - right.tabId)
    .map((tab) => ({
      tabId: tab.tabId,
      siteId: tab.siteId,
      title: tab.title,
      episodeKey: tab.episodeKey,
      playing: tab.playing,
      hasSubtitles: tab.hasSubtitles,
    }));

  return {
    version: COMPANION_PROTOCOL_VERSION,
    type: 'tab-list',
    tabs,
    activeTabId: state.activeTabId,
    pinnedTabId: state.pinnedTabId,
  };
}

function handleSnapshot(
  state: ArbitratorState,
  message: SessionSnapshotMessage,
): ArbitratorResult {
  const existing = state.tabs.get(message.tabId);
  if (
    existing !== undefined &&
    isStaleGeneration(message.generation, existing.generation)
  ) {
    return rejected(state, 'stale-generation');
  }

  const nextSeq = state.seq + 1;
  const hasSubtitles = message.lines.length > 0;
  const lastTick = existing?.lastTick;
  const canKeepTick =
    lastTick !== undefined &&
    lastTick.generation.contentGeneration === message.generation.contentGeneration &&
    lastTick.generation.selectionGeneration === message.generation.selectionGeneration &&
    !isStaleGeneration(lastTick.generation, message.generation);

  const updatedTab: ArbitratedTab = {
    tabId: message.tabId,
    siteId: message.siteId,
    title: message.title,
    episodeKey: message.episodeKey,
    selectionGuard: message.selectionGuard,
    episodeVerified: message.episodeVerified,
    generation: message.generation,
    topLang: message.topLang,
    bottomLang: message.bottomLang,
    lines: message.lines,
    playing: existing?.playing ?? false,
    hasSubtitles,
    ...(canKeepTick ? { lastTick } : {}),
    lastPlayingSeq: existing?.lastPlayingSeq ?? 0,
    lastActiveSeq: existing?.lastActiveSeq ?? 0,
    lastSeenSeq: nextSeq,
  };

  const nextTabs = new Map(state.tabs);
  nextTabs.set(message.tabId, updatedTab);

  const nextActiveTabId = resolveActiveTabId(
    nextTabs,
    state.activeTabId,
    state.pinnedTabId,
  );
  const activeTabChanged = nextActiveTabId !== state.activeTabId;
  markActiveSeqIfChanged(nextTabs, nextActiveTabId, activeTabChanged, nextSeq);

  const summaryChanged =
    existing === undefined ||
    existing.siteId !== updatedTab.siteId ||
    existing.title !== updatedTab.title ||
    existing.episodeKey !== updatedTab.episodeKey ||
    existing.hasSubtitles !== updatedTab.hasSubtitles;

  return {
    accepted: true,
    state: {
      tabs: nextTabs,
      activeTabId: nextActiveTabId,
      pinnedTabId: state.pinnedTabId,
      seq: nextSeq,
    },
    activeTabChanged,
    tabListChanged: summaryChanged || activeTabChanged,
  };
}

function handleTick(
  state: ArbitratorState,
  message: PlaybackTickMessage,
): ArbitratorResult {
  const existing = state.tabs.get(message.tabId);
  if (existing === undefined) {
    return rejected(state, 'unknown-tab');
  }
  if (
    isStaleGeneration(message.generation, existing.generation) ||
    (existing.lastTick !== undefined &&
      isStaleGeneration(message.generation, existing.lastTick.generation))
  ) {
    return rejected(state, 'stale-generation');
  }

  const nextSeq = state.seq + 1;
  const playing = !message.paused;
  const becamePlaying = playing && !existing.playing;

  const updatedTab: ArbitratedTab = {
    ...existing,
    playing,
    lastTick: message,
    lastPlayingSeq: becamePlaying ? nextSeq : existing.lastPlayingSeq,
    lastSeenSeq: nextSeq,
  };

  const nextTabs = new Map(state.tabs);
  nextTabs.set(message.tabId, updatedTab);

  const nextActiveTabId = resolveActiveTabId(
    nextTabs,
    state.activeTabId,
    state.pinnedTabId,
  );
  const activeTabChanged = nextActiveTabId !== state.activeTabId;
  markActiveSeqIfChanged(nextTabs, nextActiveTabId, activeTabChanged, nextSeq);

  return {
    accepted: true,
    state: {
      tabs: nextTabs,
      activeTabId: nextActiveTabId,
      pinnedTabId: state.pinnedTabId,
      seq: nextSeq,
    },
    activeTabChanged,
    tabListChanged: existing.playing !== playing || activeTabChanged,
  };
}

function handleTabClosed(
  state: ArbitratorState,
  tabId: number,
): ArbitratorResult {
  if (!state.tabs.has(tabId)) {
    return rejected(state, 'unknown-tab');
  }

  const nextSeq = state.seq + 1;
  const nextTabs = new Map(state.tabs);
  nextTabs.delete(tabId);

  const nextPinnedTabId = state.pinnedTabId === tabId ? null : state.pinnedTabId;
  const survivingActiveId =
    state.activeTabId === tabId ? null : state.activeTabId;
  const nextActiveTabId = resolveActiveTabId(
    nextTabs,
    survivingActiveId,
    nextPinnedTabId,
  );
  const activeTabChanged = nextActiveTabId !== state.activeTabId;
  markActiveSeqIfChanged(nextTabs, nextActiveTabId, activeTabChanged, nextSeq);

  return {
    accepted: true,
    state: {
      tabs: nextTabs,
      activeTabId: nextActiveTabId,
      pinnedTabId: nextPinnedTabId,
      seq: nextSeq,
    },
    activeTabChanged,
    tabListChanged: true,
  };
}

function handlePinTab(
  state: ArbitratorState,
  tabId: number | null,
): ArbitratorResult {
  if (tabId !== null && !state.tabs.has(tabId)) {
    return rejected(state, 'unknown-tab');
  }

  const nextSeq = state.seq + 1;
  const nextTabs = new Map(state.tabs);
  const nextActiveTabId = resolveActiveTabId(
    nextTabs,
    state.activeTabId,
    tabId,
  );
  const activeTabChanged = nextActiveTabId !== state.activeTabId;
  markActiveSeqIfChanged(
    nextTabs,
    nextActiveTabId,
    activeTabChanged || tabId !== null,
    nextSeq,
  );

  return {
    accepted: true,
    state: {
      tabs: nextTabs,
      activeTabId: nextActiveTabId,
      pinnedTabId: tabId,
      seq: nextSeq,
    },
    activeTabChanged,
    tabListChanged: state.pinnedTabId !== tabId || activeTabChanged,
  };
}

function markActiveSeqIfChanged(
  tabs: Map<number, ArbitratedTab>,
  activeTabId: number | null,
  shouldBump: boolean,
  seq: number,
): void {
  if (!shouldBump || activeTabId === null) return;
  const tab = tabs.get(activeTabId);
  if (tab === undefined) return;
  tabs.set(activeTabId, { ...tab, lastActiveSeq: seq });
}

function resolveActiveTabId(
  tabs: ReadonlyMap<number, ArbitratedTab>,
  currentActiveTabId: number | null,
  pinnedTabId: number | null,
): number | null {
  if (pinnedTabId !== null && tabs.has(pinnedTabId)) {
    return pinnedTabId;
  }

  let bestPlaying: ArbitratedTab | undefined;
  for (const tab of tabs.values()) {
    if (!tab.playing) continue;
    if (
      bestPlaying === undefined ||
      tab.lastPlayingSeq > bestPlaying.lastPlayingSeq ||
      (tab.lastPlayingSeq === bestPlaying.lastPlayingSeq &&
        tab.tabId < bestPlaying.tabId)
    ) {
      bestPlaying = tab;
    }
  }
  if (bestPlaying !== undefined) {
    return bestPlaying.tabId;
  }

  if (currentActiveTabId !== null && tabs.has(currentActiveTabId)) {
    return currentActiveTabId;
  }

  let bestPaused: ArbitratedTab | undefined;
  for (const tab of tabs.values()) {
    if (bestPaused === undefined || isBetterPausedFallback(tab, bestPaused)) {
      bestPaused = tab;
    }
  }
  return bestPaused === undefined ? null : bestPaused.tabId;
}

function isBetterPausedFallback(
  candidate: ArbitratedTab,
  current: ArbitratedTab,
): boolean {
  if (candidate.hasSubtitles !== current.hasSubtitles) {
    return candidate.hasSubtitles;
  }
  if (candidate.lastActiveSeq !== current.lastActiveSeq) {
    return candidate.lastActiveSeq > current.lastActiveSeq;
  }
  if (candidate.lastSeenSeq !== current.lastSeenSeq) {
    return candidate.lastSeenSeq > current.lastSeenSeq;
  }
  return candidate.tabId < current.tabId;
}

function rejected(
  state: ArbitratorState,
  reason: ArbitratorRejectReason,
): ArbitratorResult {
  return {
    accepted: false,
    state,
    activeTabChanged: false,
    tabListChanged: false,
    reason,
  };
}
