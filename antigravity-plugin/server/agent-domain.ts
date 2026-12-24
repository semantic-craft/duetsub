import {
  estimatePlaybackTimeMs,
  reconcileClockTick,
} from '../../src/companion/clock';
import {
  COMPANION_PROTOCOL_VERSION,
  type CommandEpisodeExpectation,
  type CompanionCommandAction,
  type CompanionGeneration,
  type DockStatus,
  type OverlayControlMessage,
  type PairedSubtitleLine,
  type PaneLayoutMessage,
  type PipState,
  type PlaybackTickMessage,
  type SessionSnapshotMessage,
  type SubtitleDisplayMode,
  type TabListMessage,
} from '../../src/companion/protocol';

export const MAX_TITLE_LENGTH = 200;
export const MAX_SUBTITLE_TEXT_LENGTH = 500;
export const DEFAULT_QUERY_LIMIT = 10;
export const MAX_QUERY_LIMIT = 50;
export const DEFAULT_WINDOW_BEFORE = 2;
export const DEFAULT_WINDOW_AFTER = 2;
export const MAX_WINDOW_RADIUS = 25;

export const AGENT_ACTION_NAMES = [
  'toggle-play',
  'seek-relative',
  'seek-to',
  'pin-tab',
  'focus-tab',
  'prompt-pip',
  'exit-pip',
  'overlay-show',
  'overlay-hide',
  'overlay-toggle',
  'overlay-dock',
  'overlay-redock',
  'overlay-mode',
  'overlay-lock',
] as const;

export type AgentActionName = (typeof AGENT_ACTION_NAMES)[number];

export const AGENT_SUBTITLE_DISPLAY_MODES = [
  'bilingual',
  'top-only',
  'bottom-only',
] as const satisfies readonly SubtitleDisplayMode[];

export type AgentErrorCode =
  | 'OK'
  | 'INVALID_ARGS'
  | 'ACTION_NOT_ALLOWED'
  | 'HUB_UNREACHABLE'
  | 'NO_ACTIVE_TAB'
  | 'UNKNOWN_TAB'
  | 'STALE_EPISODE'
  | 'EXTENSION_DISCONNECTED'
  | 'COMMAND_TIMEOUT'
  | 'COMMAND_FAILED';

export type AgentHubRole = 'primary' | 'follower';

export interface AgentRuntimeState {
  readonly port: number;
  readonly role: AgentHubRole;
  readonly overlayConnected: boolean | null;
  readonly tabList: TabListMessage;
  readonly activeSnapshot: SessionSnapshotMessage | null;
  readonly activeTick: PlaybackTickMessage | null;
  readonly paneLayout: PaneLayoutMessage | null;
  readonly overlayControl: OverlayControlMessage | null;
}

export interface AgentTabSummary {
  readonly tabId: number;
  readonly siteId: TabListMessage['tabs'][number]['siteId'];
  readonly title: string;
  readonly episodeKey: string;
  readonly paused: boolean;
  readonly hasSubtitles: boolean;
  readonly active: boolean;
  readonly pinned: boolean;
}

export interface AgentActiveTabSummary {
  readonly tabId: number;
  readonly siteId: SessionSnapshotMessage['siteId'];
  readonly title: string;
  readonly episodeKey: string;
  readonly topLang: string;
  readonly bottomLang: string;
  readonly lineCount: number;
  readonly generation: CompanionGeneration;
}

export interface AgentPlaybackSummary {
  readonly timeMs: number;
  readonly paused: boolean;
  readonly playbackRate: number;
  readonly pip: PipState;
}

export interface AgentSubtitleCue {
  readonly index: number;
  readonly id: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly topText: string;
  readonly bottomText: string;
  readonly machineTranslated: boolean;
}

export interface AgentActiveCueWindow {
  readonly activeIndex: number;
  readonly prev: AgentSubtitleCue | null;
  readonly current: AgentSubtitleCue | null;
  readonly next: AgentSubtitleCue | null;
}

export interface AgentOverlaySummary {
  readonly visible: boolean | null;
  readonly dockEnabled: boolean | null;
  readonly dockStatus: DockStatus | null;
  readonly displayMode: SubtitleDisplayMode | null;
  readonly locked: boolean | null;
  readonly browserPid: number | null;
}

export interface AgentPaneLayoutSummary {
  readonly dockSlotVisible: boolean;
  readonly dockEnabled: boolean;
  readonly paneWidth: number;
  readonly slotTopOffset: number;
  readonly slotInsetX: number;
}

export interface AgentSnapshot {
  readonly hub: {
    readonly port: number;
    readonly role: AgentHubRole;
    readonly overlayConnected: boolean | null;
    readonly trackedTabs: number;
  };
  readonly tabs: readonly AgentTabSummary[];
  readonly activeTab: AgentActiveTabSummary | null;
  readonly playback: AgentPlaybackSummary | null;
  readonly activeCueWindow: AgentActiveCueWindow | null;
  readonly overlay: AgentOverlaySummary;
  readonly paneLayout: AgentPaneLayoutSummary | null;
  readonly availableActions: readonly AgentActionName[];
  readonly untrustedExternalData: true;
}

export type SubtitleSearchField = 'top' | 'bottom' | 'both';

export type SubtitleQuery =
  | {
      readonly mode: 'window';
      readonly aroundMs?: number;
      readonly before?: number;
      readonly after?: number;
      readonly limit?: number;
      readonly offset?: number;
    }
  | {
      readonly mode: 'search';
      readonly text: string;
      readonly field?: SubtitleSearchField;
      readonly limit?: number;
      readonly offset?: number;
    }
  | {
      readonly mode: 'range';
      readonly startMs: number;
      readonly endMs: number;
      readonly limit?: number;
      readonly offset?: number;
    };

export interface SubtitleQueryData {
  readonly mode: SubtitleQuery['mode'];
  readonly tabId: number;
  readonly episodeKey: string;
  readonly totalLines: number;
  readonly matchedCount: number;
  readonly offset: number;
  readonly limit: number;
  readonly truncated: boolean;
  readonly items: readonly AgentSubtitleCue[];
  readonly untrustedExternalData: true;
}

export type SubtitleQueryResult =
  | { readonly ok: true; readonly code: 'OK'; readonly data: SubtitleQueryData }
  | { readonly ok: false; readonly code: AgentErrorCode; readonly error: string };

export interface AgentActionCommon extends CommandEpisodeExpectation {
  readonly targetTabId?: number;
  readonly dryRun?: boolean;
}

export type AgentAction = AgentActionCommon &
  (
    | { readonly action: 'toggle-play' }
    | { readonly action: 'seek-relative'; readonly deltaMs: number }
    | { readonly action: 'seek-to'; readonly timeMs: number }
    | { readonly action: 'pin-tab'; readonly tabId: number | null }
    | { readonly action: 'focus-tab'; readonly tabId?: number }
    | { readonly action: 'prompt-pip' }
    | { readonly action: 'exit-pip' }
    | { readonly action: 'overlay-show' }
    | { readonly action: 'overlay-hide' }
    | { readonly action: 'overlay-toggle' }
    | { readonly action: 'overlay-dock'; readonly dockEnabled: boolean }
    | { readonly action: 'overlay-redock' }
    | { readonly action: 'overlay-mode'; readonly displayMode: SubtitleDisplayMode }
    | { readonly action: 'overlay-lock'; readonly locked: boolean }
  );

export interface RawAgentActionInput extends AgentActionCommon {
  readonly action: AgentActionName;
  readonly deltaMs?: number;
  readonly timeMs?: number;
  readonly tabId?: number | null;
  readonly dockEnabled?: boolean;
  readonly displayMode?: SubtitleDisplayMode;
  readonly locked?: boolean;
}

export type ParseAgentActionResult =
  | { readonly ok: true; readonly action: AgentAction }
  | { readonly ok: false; readonly code: 'INVALID_ARGS'; readonly error: string };

export type ActionPolicyDecision =
  | { readonly allowed: true }
  | {
      readonly allowed: false;
      readonly code: AgentErrorCode;
      readonly reason: string;
    };

export type HubOverlayControlPayload = Omit<
  OverlayControlMessage,
  'version' | 'type'
>;

export type AgentHubDispatch =
  | {
      readonly kind: 'command';
      readonly command: CompanionCommandAction;
      readonly target: CommandEpisodeExpectation & { readonly targetTabId?: number };
    }
  | {
      readonly kind: 'overlay-control';
      readonly control: HubOverlayControlPayload;
    };

const WHITESPACE_CONTROLS = /[\t\n\v\f\r]+/gu;
const STRIPPED_CONTROLS_AND_BIDI =
  /[\u0000-\u0008\u000E-\u001F\u007F\u200E\u200F\u202A-\u202E\u2066-\u2069]+/gu;
const WHITESPACE_RUNS = /\s+/gu;

export function sanitizeUntrustedText(text: string, maxLength: number): string {
  if (!Number.isFinite(maxLength) || maxLength <= 0) {
    return '';
  }
  const cleaned = text
    .replace(WHITESPACE_CONTROLS, ' ')
    .replace(STRIPPED_CONTROLS_AND_BIDI, '')
    .replace(WHITESPACE_RUNS, ' ')
    .trim();

  const limit = Math.floor(maxLength);
  if (cleaned.length <= limit) {
    return cleaned;
  }

  let cut = limit;
  const trailingCode = cleaned.charCodeAt(cut - 1);
  if (trailingCode >= 0xd800 && trailingCode <= 0xdbff) {
    cut -= 1;
  }
  return cleaned.slice(0, Math.max(0, cut)).trimEnd();
}

export function buildAgentSnapshot(
  state: AgentRuntimeState,
  nowMs = Date.now(),
): AgentSnapshot {
  const activeTabId = state.tabList.activeTabId;
  const activeSnapshot =
    state.activeSnapshot !== null && state.activeSnapshot.tabId === activeTabId
      ? state.activeSnapshot
      : null;
  const activeTick =
    state.activeTick !== null && state.activeTick.tabId === activeTabId
      ? state.activeTick
      : null;

  const tabs: AgentTabSummary[] = state.tabList.tabs.map((tab) => ({
    tabId: tab.tabId,
    siteId: tab.siteId,
    title: sanitizeUntrustedText(tab.title, MAX_TITLE_LENGTH),
    episodeKey: sanitizeUntrustedText(tab.episodeKey, MAX_TITLE_LENGTH),
    paused:
      activeTick !== null && activeTick.tabId === tab.tabId
        ? activeTick.paused
        : !tab.playing,
    hasSubtitles: tab.hasSubtitles,
    active: tab.tabId === activeTabId,
    pinned: tab.tabId === state.tabList.pinnedTabId,
  }));

  const activeTab: AgentActiveTabSummary | null =
    activeSnapshot === null
      ? null
      : {
          tabId: activeSnapshot.tabId,
          siteId: activeSnapshot.siteId,
          title: sanitizeUntrustedText(activeSnapshot.title, MAX_TITLE_LENGTH),
          episodeKey: sanitizeUntrustedText(
            activeSnapshot.episodeKey,
            MAX_TITLE_LENGTH,
          ),
          topLang: sanitizeUntrustedText(activeSnapshot.topLang, 64),
          bottomLang: sanitizeUntrustedText(activeSnapshot.bottomLang, 64),
          lineCount: activeSnapshot.lines.length,
          generation: activeSnapshot.generation,
        };

  const playback: AgentPlaybackSummary | null =
    activeTick === null
      ? null
      : {
          timeMs: estimateTickTimeMs(activeTick, nowMs),
          paused: activeTick.paused,
          playbackRate: activeTick.playbackRate,
          pip: activeTick.pip ?? { active: false },
        };

  const activeCueWindow: AgentActiveCueWindow | null =
    activeSnapshot === null ||
    activeSnapshot.lines.length === 0 ||
    playback === null
      ? null
      : buildActiveCueWindow(activeSnapshot.lines, playback.timeMs);

  const overlay: AgentOverlaySummary = {
    visible:
      state.overlayControl?.overlayVisible ??
      state.overlayControl?.visible ??
      null,
    dockEnabled:
      state.overlayControl?.dockEnabled ?? state.paneLayout?.dockEnabled ?? null,
    dockStatus: state.overlayControl?.dockStatus ?? null,
    displayMode: state.overlayControl?.displayMode ?? null,
    locked: state.overlayControl?.locked ?? null,
    browserPid: state.overlayControl?.browserPid ?? null,
  };

  const paneLayout: AgentPaneLayoutSummary | null =
    state.paneLayout === null
      ? null
      : {
          dockSlotVisible: state.paneLayout.dockSlotVisible,
          dockEnabled: state.paneLayout.dockEnabled,
          paneWidth: state.paneLayout.paneWidth,
          slotTopOffset: state.paneLayout.slotTopOffset,
          slotInsetX: state.paneLayout.slotInsetX,
        };

  return {
    hub: {
      port: state.port,
      role: state.role,
      overlayConnected: state.overlayConnected,
      trackedTabs: state.tabList.tabs.length,
    },
    tabs,
    activeTab,
    playback,
    activeCueWindow,
    overlay,
    paneLayout,
    availableActions: listAvailableActions(state),
    untrustedExternalData: true,
  };
}

export function matchesSubtitle(
  cue: Pick<PairedSubtitleLine, 'topText' | 'bottomText'>,
  needle: string,
  field: SubtitleSearchField = 'both',
): boolean {
  return ((field === 'top' || field === 'both') && cue.topText.toLowerCase().includes(needle)) ||
    ((field === 'bottom' || field === 'both') && cue.bottomText.toLowerCase().includes(needle));
}

export function querySubtitles(
  state: AgentRuntimeState,
  query: SubtitleQuery,
  nowMs = Date.now(),
): SubtitleQueryResult {
  const limit = query.limit ?? DEFAULT_QUERY_LIMIT;
  if (!isSafeIntInRange(limit, 1, MAX_QUERY_LIMIT)) {
    return invalidQuery(
      `limit must be an integer between 1 and ${MAX_QUERY_LIMIT}.`,
    );
  }

  const offset = query.offset ?? 0;
  if (!isNonNegativeSafeInteger(offset)) {
    return invalidQuery('offset must be a non-negative integer.');
  }

  switch (query.mode) {
    case 'window': {
      if (
        query.aroundMs !== undefined &&
        (!Number.isFinite(query.aroundMs) || query.aroundMs < 0)
      ) {
        return invalidQuery('aroundMs must be a non-negative finite number.');
      }
      if (
        query.before !== undefined &&
        (!Number.isFinite(query.before) || query.before < 0)
      ) {
        return invalidQuery('before must be a non-negative finite number.');
      }
      if (
        query.after !== undefined &&
        (!Number.isFinite(query.after) || query.after < 0)
      ) {
        return invalidQuery('after must be a non-negative finite number.');
      }
      break;
    }
    case 'search': {
      if (
        typeof query.text !== 'string' ||
        sanitizeUntrustedText(query.text, MAX_SUBTITLE_TEXT_LENGTH).length === 0
      ) {
        return invalidQuery('search text must be a non-empty string.');
      }
      const field = query.field ?? 'both';
      if (field !== 'top' && field !== 'bottom' && field !== 'both') {
        return invalidQuery("field must be 'top', 'bottom', or 'both'.");
      }
      break;
    }
    case 'range': {
      if (
        !Number.isFinite(query.startMs) ||
        !Number.isFinite(query.endMs) ||
        query.startMs < 0 ||
        query.endMs < 0 ||
        query.startMs > query.endMs
      ) {
        return invalidQuery(
          'range requires finite non-negative startMs <= endMs.',
        );
      }
      break;
    }
    default: {
      const _exhaustive: never = query;
      return invalidQuery(`Unsupported query mode: ${String(_exhaustive)}`);
    }
  }

  const activeSnapshot =
    state.activeSnapshot !== null &&
    state.activeSnapshot.tabId === state.tabList.activeTabId
      ? state.activeSnapshot
      : null;

  if (activeSnapshot === null) {
    return {
      ok: false,
      code: 'NO_ACTIVE_TAB',
      error: 'No active subtitle snapshot is currently available.',
    };
  }

  const lines = activeSnapshot.lines;
  const matched: AgentSubtitleCue[] = [];

  if (query.mode === 'window') {
    const before = clampWindowRadius(query.before ?? DEFAULT_WINDOW_BEFORE);
    const after = clampWindowRadius(query.after ?? DEFAULT_WINDOW_AFTER);
    const activeTick =
      state.activeTick !== null && state.activeTick.tabId === activeSnapshot.tabId
        ? state.activeTick
        : null;
    const aroundMs =
      query.aroundMs ??
      (activeTick === null ? 0 : estimateTickTimeMs(activeTick, nowMs));

    if (lines.length > 0) {
      const cursor = locateCueCursor(lines, aroundMs);
      let startIdx: number;
      let endIdx: number;
      if (cursor.activeIndex >= 0) {
        startIdx = Math.max(0, cursor.activeIndex - before);
        endIdx = Math.min(lines.length - 1, cursor.activeIndex + after);
      } else {
        startIdx = Math.max(0, cursor.upper - before);
        endIdx = Math.min(lines.length - 1, cursor.upper + after - 1);
      }
      for (let i = startIdx; i <= endIdx; i += 1) {
        matched.push(sanitizeSubtitleCue(lines[i], i));
      }
    }
  } else if (query.mode === 'search') {
    const needle = sanitizeUntrustedText(
      query.text,
      MAX_SUBTITLE_TEXT_LENGTH,
    ).toLowerCase();
    const field = query.field ?? 'both';
    if (needle.length > 0) {
      for (let i = 0; i < lines.length; i += 1) {
        const cue = sanitizeSubtitleCue(lines[i], i);
        if (matchesSubtitle(cue, needle, field)) {
          matched.push(cue);
        }
      }
    }
  } else {
    const { startMs, endMs } = query;
    const pointQuery = startMs === endMs;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const overlaps = pointQuery
        ? line.startMs <= startMs && startMs < line.endMs
        : line.startMs < endMs && line.endMs > startMs;
      if (overlaps) {
        matched.push(sanitizeSubtitleCue(line, i));
      }
    }
  }

  const items = matched.slice(offset, offset + limit);
  const truncated = offset + items.length < matched.length;

  return {
    ok: true,
    code: 'OK',
    data: {
      mode: query.mode,
      tabId: activeSnapshot.tabId,
      episodeKey: sanitizeUntrustedText(
        activeSnapshot.episodeKey,
        MAX_TITLE_LENGTH,
      ),
      totalLines: lines.length,
      matchedCount: matched.length,
      offset,
      limit,
      truncated,
      items,
      untrustedExternalData: true,
    },
  };
}

export function parseAgentActionInput(
  input: RawAgentActionInput,
): ParseAgentActionResult {
  const common: AgentActionCommon = {
    ...(input.targetTabId === undefined
      ? {}
      : { targetTabId: input.targetTabId }),
    ...(input.expectedEpisodeKey === undefined
      ? {}
      : { expectedEpisodeKey: input.expectedEpisodeKey }),
    ...(input.expectedContentGeneration === undefined
      ? {}
      : { expectedContentGeneration: input.expectedContentGeneration }),
    ...(input.expectedSelectionGeneration === undefined
      ? {}
      : { expectedSelectionGeneration: input.expectedSelectionGeneration }),
    ...(input.dryRun === undefined ? {} : { dryRun: input.dryRun }),
  };

  switch (input.action) {
    case 'toggle-play':
      return { ok: true, action: { ...common, action: 'toggle-play' } };
    case 'seek-relative':
      if (typeof input.deltaMs !== 'number' || !Number.isFinite(input.deltaMs)) {
        return invalidAction('seek-relative requires a finite deltaMs.');
      }
      return {
        ok: true,
        action: { ...common, action: 'seek-relative', deltaMs: input.deltaMs },
      };
    case 'seek-to':
      if (
        typeof input.timeMs !== 'number' ||
        !Number.isFinite(input.timeMs) ||
        input.timeMs < 0
      ) {
        return invalidAction('seek-to requires a finite non-negative timeMs.');
      }
      return {
        ok: true,
        action: { ...common, action: 'seek-to', timeMs: input.timeMs },
      };
    case 'pin-tab':
      if (
        input.tabId === undefined ||
        (input.tabId !== null && !isNonNegativeSafeInteger(input.tabId))
      ) {
        return invalidAction(
          'pin-tab requires tabId to be a non-negative integer or null.',
        );
      }
      return {
        ok: true,
        action: { ...common, action: 'pin-tab', tabId: input.tabId },
      };
    case 'focus-tab':
      if (input.tabId === null) {
        return invalidAction('focus-tab does not accept tabId: null.');
      }
      if (
        input.tabId !== undefined &&
        !isNonNegativeSafeInteger(input.tabId)
      ) {
        return invalidAction('focus-tab tabId must be a non-negative integer.');
      }
      return {
        ok: true,
        action: {
          ...common,
          action: 'focus-tab',
          ...(input.tabId === undefined ? {} : { tabId: input.tabId }),
        },
      };
    case 'prompt-pip':
      return { ok: true, action: { ...common, action: 'prompt-pip' } };
    case 'exit-pip':
      return { ok: true, action: { ...common, action: 'exit-pip' } };
    case 'overlay-show':
      return { ok: true, action: { ...common, action: 'overlay-show' } };
    case 'overlay-hide':
      return { ok: true, action: { ...common, action: 'overlay-hide' } };
    case 'overlay-toggle':
      return { ok: true, action: { ...common, action: 'overlay-toggle' } };
    case 'overlay-dock':
      if (typeof input.dockEnabled !== 'boolean') {
        return invalidAction('overlay-dock requires boolean dockEnabled.');
      }
      return {
        ok: true,
        action: {
          ...common,
          action: 'overlay-dock',
          dockEnabled: input.dockEnabled,
        },
      };
    case 'overlay-redock':
      return { ok: true, action: { ...common, action: 'overlay-redock' } };
    case 'overlay-mode':
      if (!isSubtitleDisplayMode(input.displayMode)) {
        return invalidAction(
          "overlay-mode requires displayMode ('bilingual' | 'top-only' | 'bottom-only').",
        );
      }
      return {
        ok: true,
        action: {
          ...common,
          action: 'overlay-mode',
          displayMode: input.displayMode,
        },
      };
    case 'overlay-lock':
      if (typeof input.locked !== 'boolean') {
        return invalidAction('overlay-lock requires boolean locked.');
      }
      return {
        ok: true,
        action: { ...common, action: 'overlay-lock', locked: input.locked },
      };
    default: {
      const _exhaustive: never = input.action;
      return invalidAction(`Unsupported action: ${String(_exhaustive)}`);
    }
  }
}

export function evaluateActionPolicy(
  action: AgentAction,
  state: AgentRuntimeState,
): ActionPolicyDecision {
  if (
    action.targetTabId !== undefined &&
    !isNonNegativeSafeInteger(action.targetTabId)
  ) {
    return deny('INVALID_ARGS', 'targetTabId must be a non-negative integer.');
  }
  if (
    action.expectedEpisodeKey !== undefined &&
    (typeof action.expectedEpisodeKey !== 'string' ||
      action.expectedEpisodeKey.trim().length === 0)
  ) {
    return deny(
      'INVALID_ARGS',
      'expectedEpisodeKey must be a non-empty string.',
    );
  }
  if (
    action.expectedContentGeneration !== undefined &&
    !isNonNegativeSafeInteger(action.expectedContentGeneration)
  ) {
    return deny(
      'INVALID_ARGS',
      'expectedContentGeneration must be a non-negative integer.',
    );
  }
  if (
    action.expectedSelectionGeneration !== undefined &&
    !isNonNegativeSafeInteger(action.expectedSelectionGeneration)
  ) {
    return deny('INVALID_ARGS', 'expectedSelectionGeneration must be a non-negative integer.');
  }

  switch (action.action) {
    case 'toggle-play':
    case 'prompt-pip':
      return validateTabScopedPreconditions(action, state, action.targetTabId);

    case 'seek-relative':
      if (!Number.isFinite(action.deltaMs)) {
        return deny('INVALID_ARGS', 'deltaMs must be a finite number.');
      }
      return validateTabScopedPreconditions(action, state, action.targetTabId);

    case 'seek-to':
      if (!Number.isFinite(action.timeMs) || action.timeMs < 0) {
        return deny(
          'INVALID_ARGS',
          'timeMs must be a finite non-negative number.',
        );
      }
      return validateTabScopedPreconditions(action, state, action.targetTabId);

    case 'pin-tab': {
      if (
        action.tabId !== null &&
        !isNonNegativeSafeInteger(action.tabId)
      ) {
        return deny(
          'INVALID_ARGS',
          'tabId must be a non-negative integer or null.',
        );
      }
      if (action.tabId === null) {
        return validateOptionalEpisodeExpectation(
          action,
          state,
          state.tabList.activeTabId,
        );
      }
      const tab = state.tabList.tabs.find((item) => item.tabId === action.tabId);
      if (tab === undefined) {
        return deny('UNKNOWN_TAB', `Tab ${action.tabId} is not tracked.`);
      }
      return validateEpisodeForTab(action, state, tab.tabId, tab.episodeKey);
    }

    case 'focus-tab': {
      if (
        action.tabId !== undefined &&
        !isNonNegativeSafeInteger(action.tabId)
      ) {
        return deny('INVALID_ARGS', 'tabId must be a non-negative integer.');
      }
      if (
        action.targetTabId !== undefined &&
        action.tabId !== undefined &&
        action.targetTabId !== action.tabId
      ) {
        return deny(
          'INVALID_ARGS',
          'focus-tab targetTabId and tabId disagree.',
        );
      }
      return validateTabScopedPreconditions(
        action,
        state,
        action.targetTabId ?? action.tabId,
      );
    }

    case 'exit-pip': {
      const tabDecision = validateTabScopedPreconditions(
        action,
        state,
        action.targetTabId,
      );
      if (!tabDecision.allowed) return tabDecision;
      const resolvedTabId = action.targetTabId ?? state.tabList.activeTabId;
      const pipActive =
        resolvedTabId !== null &&
        state.activeTick?.tabId === resolvedTabId &&
        state.activeTick.pip?.active === true;
      if (!pipActive) {
        return deny(
          'ACTION_NOT_ALLOWED',
          'exit-pip requires Picture-in-Picture to be active on the target tab.',
        );
      }
      return { allowed: true };
    }

    case 'overlay-show':
    case 'overlay-hide':
    case 'overlay-toggle':
      return validateOptionalEpisodeExpectation(
        action,
        state,
        action.targetTabId ?? state.tabList.activeTabId,
      );

    case 'overlay-dock':
      if (typeof action.dockEnabled !== 'boolean') {
        return deny('INVALID_ARGS', 'dockEnabled must be a boolean.');
      }
      return validateOptionalEpisodeExpectation(
        action,
        state,
        action.targetTabId ?? state.tabList.activeTabId,
      );

    case 'overlay-redock': {
      const expectationDecision = validateOptionalEpisodeExpectation(
        action,
        state,
        action.targetTabId ?? state.tabList.activeTabId,
      );
      if (!expectationDecision.allowed) return expectationDecision;
      const activePip =
        state.tabList.activeTabId !== null &&
        state.activeTick?.tabId === state.tabList.activeTabId &&
        state.activeTick.pip?.active === true;
      if (!activePip) {
        return deny(
          'ACTION_NOT_ALLOWED',
          'overlay-redock requires Picture-in-Picture to be active.',
        );
      }
      return { allowed: true };
    }

    case 'overlay-mode':
      if (!isSubtitleDisplayMode(action.displayMode)) {
        return deny(
          'INVALID_ARGS',
          "displayMode must be 'bilingual', 'top-only', or 'bottom-only'.",
        );
      }
      return validateOptionalEpisodeExpectation(
        action,
        state,
        action.targetTabId ?? state.tabList.activeTabId,
      );

    case 'overlay-lock':
      if (typeof action.locked !== 'boolean') {
        return deny('INVALID_ARGS', 'locked must be a boolean.');
      }
      return validateOptionalEpisodeExpectation(
        action,
        state,
        action.targetTabId ?? state.tabList.activeTabId,
      );

    default: {
      const _exhaustive: never = action;
      return deny('INVALID_ARGS', `Unsupported action: ${String(_exhaustive)}`);
    }
  }
}

export function toHubDispatch(action: AgentAction, state?: AgentRuntimeState): AgentHubDispatch {
  const snapshot = state?.activeSnapshot;
  const target: CommandEpisodeExpectation & { readonly targetTabId?: number } = {
    ...(snapshot && action.action !== 'pin-tab' && action.action !== 'focus-tab'
      ? {
          targetTabId: snapshot.tabId,
          expectedEpisodeKey: snapshot.episodeKey,
          expectedContentGeneration: snapshot.generation.contentGeneration,
          expectedSelectionGeneration: snapshot.generation.selectionGeneration,
        }
      : {}),
    ...(action.targetTabId === undefined
      ? {}
      : { targetTabId: action.targetTabId }),
    ...(action.expectedEpisodeKey === undefined
      ? {}
      : { expectedEpisodeKey: action.expectedEpisodeKey }),
    ...(action.expectedContentGeneration === undefined
      ? {}
      : { expectedContentGeneration: action.expectedContentGeneration }),
    ...(action.expectedSelectionGeneration === undefined
      ? {}
      : { expectedSelectionGeneration: action.expectedSelectionGeneration }),
  };

  switch (action.action) {
    case 'toggle-play':
      return { kind: 'command', command: { action: 'toggle-play' }, target };
    case 'seek-relative':
      return {
        kind: 'command',
        command: { action: 'seek-relative', deltaMs: action.deltaMs },
        target,
      };
    case 'seek-to':
      return {
        kind: 'command',
        command: { action: 'seek-to', timeMs: action.timeMs },
        target,
      };
    case 'pin-tab':
      return {
        kind: 'command',
        command: { action: 'pin-tab', tabId: action.tabId },
        target,
      };
    case 'focus-tab':
      return {
        kind: 'command',
        command:
          action.tabId === undefined
            ? { action: 'focus-tab' }
            : { action: 'focus-tab', tabId: action.tabId },
        target,
      };
    case 'prompt-pip':
      return { kind: 'command', command: { action: 'prompt-pip' }, target };
    case 'exit-pip':
      return { kind: 'command', command: { action: 'exit-pip' }, target };
    case 'overlay-show':
      return {
        kind: 'overlay-control',
        control: { visible: true, overlayVisible: true },
      };
    case 'overlay-hide':
      return {
        kind: 'overlay-control',
        control: { visible: false, overlayVisible: false },
      };
    case 'overlay-toggle':
      return {
        kind: 'overlay-control',
        control: { toggleVisible: true },
      };
    case 'overlay-dock':
      return {
        kind: 'overlay-control',
        control: { dockEnabled: action.dockEnabled },
      };
    case 'overlay-redock':
      return {
        kind: 'overlay-control',
        control: { redock: true, dockEnabled: true },
      };
    case 'overlay-mode':
      return {
        kind: 'overlay-control',
        control: { displayMode: action.displayMode },
      };
    case 'overlay-lock':
      return {
        kind: 'overlay-control',
        control: { locked: action.locked },
      };
    default: {
      const _exhaustive: never = action;
      return _exhaustive;
    }
  }
}

export function mapCommandErrorToAgentCode(error?: string): AgentErrorCode {
  if (typeof error !== 'string' || error.trim().length === 0) {
    return 'COMMAND_FAILED';
  }
  const normalized = error.trim().toLowerCase();
  if (normalized === 'invalid-args') return 'INVALID_ARGS';
  if (normalized === 'action-not-allowed') return 'ACTION_NOT_ALLOWED';
  if (normalized === 'hub-unreachable') return 'HUB_UNREACHABLE';
  if (normalized === 'no-active-tab') return 'NO_ACTIVE_TAB';
  if (normalized === 'unknown-tab') return 'UNKNOWN_TAB';
  if (
    normalized === 'stale-episode' ||
    normalized === 'stale-generation' ||
    normalized === 'superseded'
  ) {
    return 'STALE_EPISODE';
  }
  if (normalized === 'extension-disconnected') return 'EXTENSION_DISCONNECTED';
  if (normalized === 'command-timeout' || normalized === 'timeout') {
    return 'COMMAND_TIMEOUT';
  }
  return 'COMMAND_FAILED';
}

export function createOverlayControlWireMessage(
  control: HubOverlayControlPayload,
): OverlayControlMessage {
  return {
    version: COMPANION_PROTOCOL_VERSION,
    type: 'overlay-control',
    ...control,
  };
}

function estimateTickTimeMs(tick: PlaybackTickMessage, nowMs: number): number {
  const safeNowMs = Number.isFinite(nowMs) ? nowMs : tick.sentAtEpochMs;
  const clock = reconcileClockTick(undefined, tick, safeNowMs, safeNowMs);
  return estimatePlaybackTimeMs(clock, safeNowMs);
}

function sanitizeSubtitleCue(
  line: PairedSubtitleLine,
  index: number,
): AgentSubtitleCue {
  return {
    index,
    id: sanitizeUntrustedText(line.id, MAX_TITLE_LENGTH),
    startMs: line.startMs,
    endMs: line.endMs,
    topText: sanitizeUntrustedText(line.topText, MAX_SUBTITLE_TEXT_LENGTH),
    bottomText: sanitizeUntrustedText(line.bottomText, MAX_SUBTITLE_TEXT_LENGTH),
    machineTranslated: line.machineTranslated,
  };
}

function buildActiveCueWindow(
  lines: readonly PairedSubtitleLine[],
  timeMs: number,
): AgentActiveCueWindow {
  const cursor = locateCueCursor(lines, timeMs);
  if (cursor.activeIndex >= 0) {
    const idx = cursor.activeIndex;
    return {
      activeIndex: idx,
      prev: idx > 0 ? sanitizeSubtitleCue(lines[idx - 1], idx - 1) : null,
      current: sanitizeSubtitleCue(lines[idx], idx),
      next:
        idx + 1 < lines.length
          ? sanitizeSubtitleCue(lines[idx + 1], idx + 1)
          : null,
    };
  }
  return {
    activeIndex: -1,
    prev:
      cursor.upper > 0
        ? sanitizeSubtitleCue(lines[cursor.upper - 1], cursor.upper - 1)
        : null,
    current: null,
    next:
      cursor.upper < lines.length
        ? sanitizeSubtitleCue(lines[cursor.upper], cursor.upper)
        : null,
  };
}

function locateCueCursor(
  lines: readonly PairedSubtitleLine[],
  timeMs: number,
): { readonly activeIndex: number; readonly upper: number } {
  let low = 0;
  let high = lines.length;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (lines[mid].startMs <= timeMs) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }
  const upper = low;
  for (let idx = upper - 1; idx >= 0; idx -= 1) {
    if (timeMs < lines[idx].endMs) {
      return { activeIndex: idx, upper };
    }
  }
  return { activeIndex: -1, upper };
}

function listAvailableActions(
  state: AgentRuntimeState,
): readonly AgentActionName[] {
  const pinProbeTabId =
    state.tabList.pinnedTabId !== null
      ? null
      : (state.tabList.tabs[0]?.tabId ?? 0);

  const probes: readonly AgentAction[] = [
    { action: 'toggle-play' },
    { action: 'seek-relative', deltaMs: 0 },
    { action: 'seek-to', timeMs: 0 },
    { action: 'pin-tab', tabId: pinProbeTabId },
    { action: 'focus-tab' },
    { action: 'prompt-pip' },
    { action: 'exit-pip' },
    { action: 'overlay-show' },
    { action: 'overlay-hide' },
    { action: 'overlay-toggle' },
    { action: 'overlay-dock', dockEnabled: true },
    { action: 'overlay-redock' },
    { action: 'overlay-mode', displayMode: 'bilingual' },
    { action: 'overlay-lock', locked: false },
  ];

  const allowed: AgentActionName[] = [];
  for (const probe of probes) {
    if (evaluateActionPolicy(probe, state).allowed) {
      allowed.push(probe.action);
    }
  }
  return allowed;
}

function validateTabScopedPreconditions(
  action: AgentAction,
  state: AgentRuntimeState,
  explicitTabId: number | undefined,
): ActionPolicyDecision {
  const resolvedTabId = explicitTabId ?? state.tabList.activeTabId;
  if (resolvedTabId === null) {
    return deny('NO_ACTIVE_TAB', 'No active DuetSub tab is currently tracked.');
  }
  const tab = state.tabList.tabs.find((item) => item.tabId === resolvedTabId);
  if (tab === undefined) {
    return deny('UNKNOWN_TAB', `Tab ${resolvedTabId} is not tracked.`);
  }
  if (action.action !== 'focus-tab') {
    const snapshot = state.activeSnapshot;
    if (state.tabList.activeTabId !== tab.tabId || snapshot?.tabId !== tab.tabId ||
        snapshot.episodeKey !== tab.episodeKey) {
      return deny('STALE_EPISODE', 'Pin the target tab and refresh before controlling playback.');
    }
    if (!snapshot.selectionGuard || !snapshot.episodeKey) {
      return deny('ACTION_NOT_ALLOWED', 'Update DuetSub and reload the video to enable playback controls.');
    }
  }
  return validateEpisodeForTab(action, state, tab.tabId, tab.episodeKey);
}

function validateOptionalEpisodeExpectation(
  action: AgentActionCommon,
  state: AgentRuntimeState,
  resolvedTabId: number | null,
): ActionPolicyDecision {
  if (
    action.expectedEpisodeKey === undefined &&
    action.expectedContentGeneration === undefined &&
    action.expectedSelectionGeneration === undefined
  ) {
    return { allowed: true };
  }
  if (resolvedTabId === null) {
    return deny('NO_ACTIVE_TAB', 'No active DuetSub tab is currently tracked.');
  }
  const tab = state.tabList.tabs.find((item) => item.tabId === resolvedTabId);
  if (tab === undefined) {
    return deny('UNKNOWN_TAB', `Tab ${resolvedTabId} is not tracked.`);
  }
  return validateEpisodeForTab(action, state, tab.tabId, tab.episodeKey);
}

function validateEpisodeForTab(
  action: AgentActionCommon,
  state: AgentRuntimeState,
  tabId: number,
  episodeKey: string,
): ActionPolicyDecision {
  if (
    action.expectedEpisodeKey !== undefined &&
    episodeKey !== action.expectedEpisodeKey
  ) {
    return deny(
      'STALE_EPISODE',
      `Active episode key mismatch for tab ${tabId}.`,
    );
  }
  const generation = state.activeSnapshot?.tabId === tabId
    ? state.activeSnapshot.generation
    : undefined;
  if (
    (action.expectedContentGeneration !== undefined &&
      generation?.contentGeneration !== action.expectedContentGeneration) ||
    (action.expectedSelectionGeneration !== undefined &&
      generation?.selectionGeneration !== action.expectedSelectionGeneration)
  ) {
    return deny('STALE_EPISODE', `Playback generation mismatch for tab ${tabId}.`);
  }
  return { allowed: true };
}

function clampWindowRadius(value: number): number {
  return Math.min(MAX_WINDOW_RADIUS, Math.max(0, Math.floor(value)));
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isSafeIntInRange(value: unknown, min: number, max: number): boolean {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= min &&
    value <= max
  );
}

function isSubtitleDisplayMode(value: unknown): value is SubtitleDisplayMode {
  return (
    value === 'bilingual' || value === 'top-only' || value === 'bottom-only'
  );
}

function deny(code: AgentErrorCode, reason: string): ActionPolicyDecision {
  return { allowed: false, code, reason };
}

function invalidQuery(error: string): SubtitleQueryResult {
  return { ok: false, code: 'INVALID_ARGS', error };
}

function invalidAction(error: string): ParseAgentActionResult {
  return { ok: false, code: 'INVALID_ARGS', error };
}
