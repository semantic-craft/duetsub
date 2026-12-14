import type {
  DockStatus,
  PairedSubtitleLine,
  TabSummary,
} from '../../src/companion/protocol';
import {
  SUBTITLE_DISPLAY_MODES,
  type SubtitleDisplayMode,
} from './state';
import type { PaneConnectionStatus } from './ws-client';

export const PANE_TEST_IDS = {
  app: 'pane-app',
  statusDot: 'pane-status-dot',
  title: 'pane-title',
  pinBtn: 'pane-pin-btn',
  tabSelect: 'pane-tab-select',
  dockBanner: 'pane-dock-banner',
  dockRedockBtn: 'pane-dock-redock-btn',
  lyricsPanel: 'pane-lyrics-panel',
  lyricsList: 'pane-lyrics-list',
  resumeFollowBtn: 'pane-resume-follow-btn',
  modeTablist: 'pane-mode-tablist',
  modeBilingual: 'pane-mode-bilingual',
  modeTopOnly: 'pane-mode-top-only',
  modeBottomOnly: 'pane-mode-bottom-only',
  rewindBtn: 'pane-rewind-btn',
  playPauseBtn: 'pane-play-pause-btn',
  focusBtn: 'pane-focus-btn',
  pipBtn: 'pane-pip-btn',
  dockBtn: 'pane-dock-btn',
  overlayBtn: 'pane-overlay-btn',
  dockToast: 'pane-dock-toast',
} as const;

export type PaneTestId = (typeof PANE_TEST_IDS)[keyof typeof PANE_TEST_IDS];

export const PANE_MODE_TEST_IDS: Readonly<Record<SubtitleDisplayMode, PaneTestId>> = {
  bilingual: PANE_TEST_IDS.modeBilingual,
  'top-only': PANE_TEST_IDS.modeTopOnly,
  'bottom-only': PANE_TEST_IDS.modeBottomOnly,
};

export const PANE_STATE_ATTRS = {
  connectionStatus: 'data-connection-status',
  activeTabId: 'data-active-tab-id',
  pipActive: 'data-pip-active',
  dockStatus: 'data-dock-status',
  dockEnabled: 'data-dock-enabled',
  overlayVisible: 'data-overlay-visible',
  displayMode: 'data-display-mode',
} as const;

export type PaneStateAttr =
  (typeof PANE_STATE_ATTRS)[keyof typeof PANE_STATE_ATTRS];

export const PANE_QUERY_DEFAULT_LIMIT = 10;
export const PANE_QUERY_MAX_LIMIT = 50;

export type PaneAgentAction =
  | { readonly type: 'toggle-play' }
  | { readonly type: 'seek-relative'; readonly deltaMs: number }
  | { readonly type: 'seek-to'; readonly timeMs: number }
  | { readonly type: 'pin-tab'; readonly tabId: number | null }
  | { readonly type: 'focus-tab'; readonly tabId?: number }
  | { readonly type: 'prompt-pip' }
  | { readonly type: 'exit-pip' }
  | { readonly type: 'set-display-mode'; readonly mode: SubtitleDisplayMode }
  | { readonly type: 'resume-follow' }
  | { readonly type: 'set-dock-enabled'; readonly enabled: boolean }
  | { readonly type: 'redock' }
  | { readonly type: 'toggle-overlay' };

export type PaneAgentActionType = PaneAgentAction['type'];

export interface PaneActionPolicyState {
  readonly connectionStatus: PaneConnectionStatus;
  readonly activeTabId: number | null;
  readonly pinnedTabId: number | null;
  readonly tabs: readonly Pick<TabSummary, 'tabId'>[];
  readonly hasSnapshot: boolean;
  readonly autoFollowPaused: boolean;
  readonly pipActive: boolean;
  readonly dockStatus: DockStatus;
  readonly dockEnabled: boolean;
  readonly overlayVisible: boolean;
  readonly displayMode: SubtitleDisplayMode;
}

export type PaneActionPolicyDecision =
  | { readonly allowed: true }
  | {
      readonly allowed: false;
      readonly code: 'ACTION_NOT_ALLOWED';
      readonly reason: string;
    };

export interface PaneAgentSnapshot extends PaneActionPolicyState {
  readonly tabs: readonly TabSummary[];
  readonly title: string;
  readonly episodeKey: string | null;
  readonly topLang: string | null;
  readonly bottomLang: string | null;
  readonly paused: boolean | null;
  readonly currentTimeMs: number | null;
  readonly lineCount: number;
  readonly activeLineIndex: number;
  readonly anchorLineIndex: number;
  readonly activeLine: PairedSubtitleLine | null;
  readonly dockSlotVisible: boolean;
  readonly toast: {
    readonly message: string;
    readonly tone: 'info' | 'error';
  } | null;
  readonly allowedActions: readonly PaneAgentActionType[];
}

export interface PaneAgentQuery {
  readonly text?: string;
  readonly aroundActive?: boolean;
  readonly offset?: number;
  readonly limit?: number;
  readonly fromMs?: number;
  readonly toMs?: number;
}

export interface PaneAgentQueriedLine {
  readonly index: number;
  readonly line: PairedSubtitleLine;
  readonly isActive: boolean;
}

export interface PaneAgentQueryResult {
  readonly total: number;
  readonly matched: number;
  readonly offset: number;
  readonly limit: number;
  readonly activeIndex: number;
  readonly truncated: boolean;
  readonly items: readonly PaneAgentQueriedLine[];
}

export type PaneAgentActionResult =
  | {
      readonly ok: true;
      readonly action: PaneAgentActionType;
      readonly snapshot: PaneAgentSnapshot;
    }
  | {
      readonly ok: false;
      readonly action: string;
      readonly code: 'ACTION_NOT_ALLOWED' | 'ACTION_FAILED';
      readonly reason: string;
      readonly snapshot: PaneAgentSnapshot;
    };

export interface PaneAgentHandle {
  snapshot(): PaneAgentSnapshot;
  query(input?: PaneAgentQuery): PaneAgentQueryResult;
  act(action: PaneAgentAction): Promise<PaneAgentActionResult>;
}

const ALLOW: PaneActionPolicyDecision = { allowed: true };
const NOT_CONNECTED = deny('Pane is not connected');
const NO_ACTIVE_TAB = deny('No active browser tab');
const NO_SNAPSHOT = deny('No synchronized subtitle snapshot');
const PIP_INACTIVE = deny('Picture-in-Picture is not active');
const BAD_TAB_ID = deny('tabId must be a non-negative integer');
const TAB_UNAVAILABLE = deny('Target tab is not available');

function deny(reason: string): PaneActionPolicyDecision {
  return { allowed: false, code: 'ACTION_NOT_ALLOWED', reason };
}

function checkKnownTabId(
  state: PaneActionPolicyState,
  tabId: number,
): PaneActionPolicyDecision {
  if (!Number.isSafeInteger(tabId) || tabId < 0) return BAD_TAB_ID;
  return state.activeTabId === tabId || state.tabs.some((tab) => tab.tabId === tabId)
    ? ALLOW
    : TAB_UNAVAILABLE;
}

export function evaluatePaneActionPolicy(
  action: PaneAgentAction,
  state: PaneActionPolicyState,
): PaneActionPolicyDecision {
  if (action.type === 'set-display-mode') {
    return isSubtitleDisplayMode(action.mode)
      ? ALLOW
      : deny('Unsupported display mode');
  }
  if (action.type === 'resume-follow') {
    return state.autoFollowPaused
      ? ALLOW
      : deny('Auto-follow is not paused');
  }
  if (state.connectionStatus !== 'connected') return NOT_CONNECTED;

  switch (action.type) {
    case 'toggle-overlay':
      return ALLOW;

    case 'toggle-play':
    case 'seek-relative':
    case 'seek-to':
      if (state.activeTabId === null) return NO_ACTIVE_TAB;
      if (!state.hasSnapshot) return NO_SNAPSHOT;
      if (action.type === 'seek-relative' && !Number.isFinite(action.deltaMs)) {
        return deny('deltaMs must be finite');
      }
      if (
        action.type === 'seek-to' &&
        (!Number.isFinite(action.timeMs) || action.timeMs < 0)
      ) {
        return deny('timeMs must be non-negative');
      }
      return ALLOW;

    case 'focus-tab':
      return action.tabId === undefined
        ? state.activeTabId !== null
          ? ALLOW
          : NO_ACTIVE_TAB
        : checkKnownTabId(state, action.tabId);

    case 'pin-tab':
      return action.tabId === null
        ? state.pinnedTabId !== null
          ? ALLOW
          : deny('No tab is pinned')
        : checkKnownTabId(state, action.tabId);

    case 'prompt-pip':
      if (state.activeTabId === null) return NO_ACTIVE_TAB;
      return state.pipActive ? deny('Picture-in-Picture is already active') : ALLOW;

    case 'exit-pip':
      if (state.activeTabId === null) return NO_ACTIVE_TAB;
      return state.pipActive ? ALLOW : PIP_INACTIVE;

    case 'set-dock-enabled':
      if (!state.pipActive) return PIP_INACTIVE;
      return state.dockStatus === 'unavailable'
        ? deny('Video docking is unavailable')
        : ALLOW;

    case 'redock':
      if (!state.pipActive) return PIP_INACTIVE;
      return state.dockStatus === 'undocked'
        ? ALLOW
        : deny('Picture-in-Picture is not undocked');

    default: {
      const exhaustive: never = action;
      return exhaustive;
    }
  }
}

const STATIC_POLICY_PROBES: readonly PaneAgentAction[] = [
  { type: 'toggle-play' },
  { type: 'seek-relative', deltaMs: -5_000 },
  { type: 'seek-to', timeMs: 0 },
  { type: 'focus-tab' },
  { type: 'prompt-pip' },
  { type: 'exit-pip' },
  { type: 'set-display-mode', mode: 'bilingual' },
  { type: 'resume-follow' },
  { type: 'set-dock-enabled', enabled: true },
  { type: 'redock' },
  { type: 'toggle-overlay' },
];

export function listAllowedPaneActions(
  state: PaneActionPolicyState,
): readonly PaneAgentActionType[] {
  const allowed: PaneAgentActionType[] = [];
  for (const probe of STATIC_POLICY_PROBES) {
    if (evaluatePaneActionPolicy(probe, state).allowed) {
      allowed.push(probe.type);
    }
  }
  const pinTabTarget =
    state.pinnedTabId !== null
      ? null
      : state.activeTabId ?? state.tabs[0]?.tabId;
  if (
    pinTabTarget !== undefined &&
    evaluatePaneActionPolicy({ type: 'pin-tab', tabId: pinTabTarget }, state)
      .allowed
  ) {
    allowed.push('pin-tab');
  }
  return allowed;
}

export function queryPaneLines(
  lines: readonly PairedSubtitleLine[],
  rawQuery?: PaneAgentQuery,
  activeIndex = -1,
): PaneAgentQueryResult {
  const query: PaneAgentQuery = isRecord(rawQuery) ? rawQuery : {};
  const safeActiveIndex =
    Number.isSafeInteger(activeIndex) &&
    activeIndex >= 0 &&
    activeIndex < lines.length
      ? activeIndex
      : -1;

  const limit =
    typeof query.limit === 'number' && !Number.isNaN(query.limit)
      ? Math.max(0, Math.min(PANE_QUERY_MAX_LIMIT, Math.floor(query.limit)))
      : PANE_QUERY_DEFAULT_LIMIT;

  const needle =
    typeof query.text === 'string' && query.text.trim().length > 0
      ? query.text.trim().toLowerCase()
      : null;

  const fromMs =
    typeof query.fromMs === 'number' && Number.isFinite(query.fromMs)
      ? query.fromMs
      : null;
  const toMs =
    typeof query.toMs === 'number' && Number.isFinite(query.toMs)
      ? query.toMs
      : null;

  const filtered: PaneAgentQueriedLine[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (fromMs !== null && line.endMs < fromMs) continue;
    if (toMs !== null && line.startMs > toMs) continue;
    if (
      needle !== null &&
      !line.topText.toLowerCase().includes(needle) &&
      !line.bottomText.toLowerCase().includes(needle)
    ) {
      continue;
    }
    filtered.push({ index, line: { ...line }, isActive: index === safeActiveIndex });
  }

  const matched = filtered.length;
  let offset: number;
  if (
    query.aroundActive === true &&
    query.offset === undefined &&
    safeActiveIndex >= 0 &&
    matched > 0
  ) {
    const foundPos = filtered.findIndex((item) => item.index >= safeActiveIndex);
    const centerPos = foundPos === -1 ? matched - 1 : foundPos;
    offset = Math.max(
      0,
      Math.min(Math.max(0, matched - limit), centerPos - Math.floor(limit / 2)),
    );
  } else {
    offset =
      typeof query.offset === 'number' && Number.isFinite(query.offset)
        ? Math.max(0, Math.floor(query.offset))
        : 0;
  }

  const items = filtered.slice(offset, offset + limit);
  return {
    total: lines.length,
    matched,
    offset,
    limit,
    activeIndex: safeActiveIndex,
    truncated: offset + items.length < matched,
    items,
  };
}

export function parsePaneAgentAction(raw: unknown): PaneAgentAction | undefined {
  if (!isRecord(raw) || typeof raw.type !== 'string') return undefined;
  switch (raw.type) {
    case 'toggle-play':
    case 'prompt-pip':
    case 'exit-pip':
    case 'resume-follow':
    case 'redock':
    case 'toggle-overlay':
      return { type: raw.type };
    case 'seek-relative':
      return typeof raw.deltaMs === 'number'
        ? { type: 'seek-relative', deltaMs: raw.deltaMs }
        : undefined;
    case 'seek-to':
      return typeof raw.timeMs === 'number'
        ? { type: 'seek-to', timeMs: raw.timeMs }
        : undefined;
    case 'pin-tab':
      return raw.tabId === null || typeof raw.tabId === 'number'
        ? { type: 'pin-tab', tabId: raw.tabId }
        : undefined;
    case 'focus-tab':
      return raw.tabId === undefined
        ? { type: 'focus-tab' }
        : typeof raw.tabId === 'number'
          ? { type: 'focus-tab', tabId: raw.tabId }
          : undefined;
    case 'set-display-mode':
      return isSubtitleDisplayMode(raw.mode)
        ? { type: 'set-display-mode', mode: raw.mode }
        : undefined;
    case 'set-dock-enabled':
      return typeof raw.enabled === 'boolean'
        ? { type: 'set-dock-enabled', enabled: raw.enabled }
        : undefined;
    default:
      return undefined;
  }
}

function isSubtitleDisplayMode(value: unknown): value is SubtitleDisplayMode {
  return (
    typeof value === 'string' &&
    SUBTITLE_DISPLAY_MODES.some((mode) => mode === value)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
