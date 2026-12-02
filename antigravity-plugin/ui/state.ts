import type { SiteId } from '../../src/core/contracts';
import {
  parseCompanionWireMessage,
  type PlaybackTickMessage,
  type SessionSnapshotMessage,
  type TabListMessage,
} from '../../src/companion/protocol';

export interface PaneBootstrapPayload {
  readonly wsUrl: string;
  readonly sessionToken: string;
  readonly port: number;
  readonly tabList: TabListMessage;
  readonly activeSnapshot: SessionSnapshotMessage | null;
  readonly activeTick: PlaybackTickMessage | null;
}

export type SubtitleDisplayMode = 'bilingual' | 'top-only' | 'bottom-only';

export const SCROLL_GUARD_PAUSE_MS = 4_000;

export interface ScrollGuardState {
  readonly pausedUntilMs: number | null;
}

export interface SiteDisplayBadge {
  readonly label: string;
  readonly code: string;
}

export function parsePaneBootstrapPayload(
  raw: unknown,
): PaneBootstrapPayload | undefined {
  if (!isRecord(raw)) return undefined;
  if (
    !isValidWebSocketUrl(raw.wsUrl) ||
    !isNonEmptyString(raw.sessionToken) ||
    !isValidPort(raw.port)
  ) {
    return undefined;
  }

  const parsedTabList = parseCompanionWireMessage(raw.tabList);
  if (parsedTabList === undefined || parsedTabList.type !== 'tab-list') {
    return undefined;
  }

  let activeSnapshot: SessionSnapshotMessage | null;
  if (raw.activeSnapshot === null) {
    activeSnapshot = null;
  } else {
    const parsedSnapshot = parseCompanionWireMessage(raw.activeSnapshot);
    if (
      parsedSnapshot === undefined ||
      parsedSnapshot.type !== 'session-snapshot'
    ) {
      return undefined;
    }
    activeSnapshot = parsedSnapshot;
  }

  let activeTick: PlaybackTickMessage | null;
  if (raw.activeTick === null) {
    activeTick = null;
  } else {
    const parsedTick = parseCompanionWireMessage(raw.activeTick);
    if (parsedTick === undefined || parsedTick.type !== 'playback-tick') {
      return undefined;
    }
    activeTick = parsedTick;
  }

  return {
    wsUrl: raw.wsUrl,
    sessionToken: raw.sessionToken,
    port: raw.port,
    tabList: parsedTabList,
    activeSnapshot,
    activeTick,
  };
}

export function nextSubtitleDisplayMode(
  mode: SubtitleDisplayMode,
): SubtitleDisplayMode {
  switch (mode) {
    case 'bilingual':
      return 'top-only';
    case 'top-only':
      return 'bottom-only';
    case 'bottom-only':
      return 'bilingual';
    default: {
      const exhaustive: never = mode;
      return exhaustive;
    }
  }
}

export function subtitleDisplayModeLabel(mode: SubtitleDisplayMode): string {
  switch (mode) {
    case 'bilingual':
      return '双语';
    case 'top-only':
      return '仅原文';
    case 'bottom-only':
      return '仅译文';
    default: {
      const exhaustive: never = mode;
      return exhaustive;
    }
  }
}

export function createScrollGuardState(): ScrollGuardState {
  return { pausedUntilMs: null };
}

export function markManualScroll(
  state: ScrollGuardState,
  nowMs: number,
): ScrollGuardState {
  if (!Number.isFinite(nowMs)) return state;
  const nextDeadline = nowMs + SCROLL_GUARD_PAUSE_MS;
  const pausedUntilMs =
    state.pausedUntilMs === null
      ? nextDeadline
      : Math.max(state.pausedUntilMs, nextDeadline);
  return { pausedUntilMs };
}

export function clearManualScroll(state: ScrollGuardState): ScrollGuardState {
  return state.pausedUntilMs === null ? state : { pausedUntilMs: null };
}

export function remainingScrollPauseMs(
  state: ScrollGuardState,
  nowMs: number,
): number {
  if (state.pausedUntilMs === null || !Number.isFinite(nowMs)) {
    return 0;
  }
  return Math.max(0, state.pausedUntilMs - nowMs);
}

export function isAutoScrollPaused(
  state: ScrollGuardState,
  nowMs: number,
): boolean {
  return remainingScrollPauseMs(state, nowMs) > 0;
}

export function formatTimestampMs(ms: number): string {
  const safeMs = Number.isFinite(ms) ? Math.max(0, ms) : 0;
  const totalSeconds = Math.floor(safeMs / 1_000);
  const hours = Math.floor(totalSeconds / 3_600);
  const minutes = Math.floor((totalSeconds % 3_600) / 60);
  const seconds = totalSeconds % 60;
  const paddedSeconds = String(seconds).padStart(2, '0');
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${paddedSeconds}`;
  }
  return `${minutes}:${paddedSeconds}`;
}

export function siteDisplayBadge(siteId: SiteId): SiteDisplayBadge {
  switch (siteId) {
    case 'netflix':
      return { label: 'Netflix', code: 'NF' };
    case 'max':
      return { label: 'Max', code: 'MAX' };
    case 'disneyplus':
      return { label: 'Disney+', code: 'D+' };
    case 'youtube':
      return { label: 'YouTube', code: 'YT' };
    case 'primevideo':
      return { label: 'Prime Video', code: 'PV' };
    default: {
      const exhaustive: never = siteId;
      return exhaustive;
    }
  }
}

export function buildPaneWsUrl(wsUrl: string, sessionToken: string): string {
  const parsed = new URL(wsUrl);
  parsed.searchParams.set('token', sessionToken);
  return parsed.toString();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isValidPort(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 1 &&
    value <= 65_535
  );
}

function isValidWebSocketUrl(value: unknown): value is string {
  if (!isNonEmptyString(value)) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'ws:' || parsed.protocol === 'wss:';
  } catch {
    return false;
  }
}
