import type { SiteId } from '../core/contracts';
import type { PlaybackGeneration } from '../core/lifecycle';

export const COMPANION_PROTOCOL_VERSION = 1;
export const COMPANION_DEFAULT_PORT = 47821;
export const COMPANION_STABLE_EXTENSION_ID =
  'nopbidmmkeonplhniidecfeibhnanmig';
export const COMPANION_STORE_EXTENSION_ID =
  'gacjhmmjoinbahljhhnbimhdmpafhdkg';
export const COMPANION_PORT_NAME = 'duetsub-companion';
export const COMPANION_SITE_IDS: readonly SiteId[] = [
  'netflix',
  'primevideo',
  'max',
  'youtube',
  'disneyplus',
];

export interface CompanionGeneration {
  readonly contentGeneration: number;
  readonly selectionGeneration: number;
  readonly clockGeneration: number;
}

export function toCompanionGeneration(
  gen: PlaybackGeneration,
): CompanionGeneration {
  return {
    contentGeneration: gen.contentGeneration,
    selectionGeneration: gen.selectionGeneration ?? 0,
    clockGeneration: gen.clockGeneration,
  };
}

export function compareCompanionGeneration(
  left: CompanionGeneration,
  right: CompanionGeneration,
): -1 | 0 | 1 {
  if (left.contentGeneration !== right.contentGeneration) {
    return left.contentGeneration < right.contentGeneration ? -1 : 1;
  }
  if (left.selectionGeneration !== right.selectionGeneration) {
    return left.selectionGeneration < right.selectionGeneration ? -1 : 1;
  }
  if (left.clockGeneration !== right.clockGeneration) {
    return left.clockGeneration < right.clockGeneration ? -1 : 1;
  }
  return 0;
}

export function isStaleGeneration(
  incoming: CompanionGeneration,
  current: CompanionGeneration,
): boolean {
  return compareCompanionGeneration(incoming, current) < 0;
}

export interface PairedSubtitleLine {
  readonly id: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly topText: string;
  readonly bottomText: string;
  readonly machineTranslated: boolean;
}

export interface TabSummary {
  readonly tabId: number;
  readonly siteId: SiteId;
  readonly title: string;
  readonly episodeKey: string;
  readonly playing: boolean;
  readonly hasSubtitles: boolean;
}

export interface SessionSnapshotMessage {
  readonly version: typeof COMPANION_PROTOCOL_VERSION;
  readonly type: 'session-snapshot';
  readonly tabId: number;
  readonly siteId: SiteId;
  readonly title: string;
  readonly episodeKey: string;
  readonly generation: CompanionGeneration;
  readonly topLang: string;
  readonly bottomLang: string;
  readonly lines: readonly PairedSubtitleLine[];
}

export interface PlaybackTickMessage {
  readonly version: typeof COMPANION_PROTOCOL_VERSION;
  readonly type: 'playback-tick';
  readonly tabId: number;
  readonly generation: CompanionGeneration;
  readonly timeMs: number;
  readonly paused: boolean;
  readonly playbackRate: number;
  readonly sentAtEpochMs: number;
}

export interface TabListMessage {
  readonly version: typeof COMPANION_PROTOCOL_VERSION;
  readonly type: 'tab-list';
  readonly tabs: readonly TabSummary[];
  readonly activeTabId: number | null;
  readonly pinnedTabId: number | null;
}

export interface TabClosedMessage {
  readonly version: typeof COMPANION_PROTOCOL_VERSION;
  readonly type: 'tab-closed';
  readonly tabId: number;
}

export type CompanionCommandAction =
  | { readonly action: 'toggle-play' }
  | { readonly action: 'seek-relative'; readonly deltaMs: number }
  | { readonly action: 'seek-to'; readonly timeMs: number }
  | { readonly action: 'pin-tab'; readonly tabId: number | null }
  | { readonly action: 'focus-tab'; readonly tabId?: number };

export interface CommandEpisodeExpectation {
  readonly expectedEpisodeKey?: string;
  readonly expectedContentGeneration?: number;
}

export type CompanionCommandMessage =
  CompanionCommandAction & CommandEpisodeExpectation & {
    readonly version: typeof COMPANION_PROTOCOL_VERSION;
    readonly type: 'companion-command';
    readonly cmdId: string;
    readonly targetTabId?: number;
  };

export interface CommandAckMessage {
  readonly version: typeof COMPANION_PROTOCOL_VERSION;
  readonly type: 'command-ack';
  readonly cmdId: string;
  readonly ok: boolean;
  readonly appliedTimeMs?: number;
  readonly paused?: boolean;
  readonly browserHint?: string;
  readonly handledAtEpochMs: number;
  readonly error?: string;
}

export interface RequestSyncMessage {
  readonly version: typeof COMPANION_PROTOCOL_VERSION;
  readonly type: 'request-sync';
}

export interface PingMessage {
  readonly version: typeof COMPANION_PROTOCOL_VERSION;
  readonly type: 'ping';
  readonly sentAtEpochMs: number;
}

export interface PongMessage {
  readonly version: typeof COMPANION_PROTOCOL_VERSION;
  readonly type: 'pong';
  readonly sentAtEpochMs: number;
}

export type CompanionWireMessage =
  | SessionSnapshotMessage
  | PlaybackTickMessage
  | TabListMessage
  | TabClosedMessage
  | CompanionCommandMessage
  | CommandAckMessage
  | RequestSyncMessage
  | PingMessage
  | PongMessage;

export interface ContentSnapshotPortMessage {
  readonly version: typeof COMPANION_PROTOCOL_VERSION;
  readonly type: 'content-snapshot';
  readonly siteId: SiteId;
  readonly title: string;
  readonly episodeKey: string;
  readonly generation: CompanionGeneration;
  readonly topLang: string;
  readonly bottomLang: string;
  readonly lines: readonly PairedSubtitleLine[];
}

export interface ContentTickPortMessage {
  readonly version: typeof COMPANION_PROTOCOL_VERSION;
  readonly type: 'content-tick';
  readonly generation: CompanionGeneration;
  readonly timeMs: number;
  readonly paused: boolean;
  readonly playbackRate: number;
  readonly sentAtEpochMs: number;
}

export type ContentCommandAction =
  | { readonly action: 'toggle-play' }
  | { readonly action: 'seek-relative'; readonly deltaMs: number }
  | { readonly action: 'seek-to'; readonly timeMs: number };

export const DISNEY_COMPANION_PLAYBACK_CHANNEL = 'duetsub-companion-disney';
export const DISNEY_COMPANION_TIMEOUT_MS = 4_000;

export type ContentCommandPortMessage =
  ContentCommandAction & CommandEpisodeExpectation & {
    readonly version: typeof COMPANION_PROTOCOL_VERSION;
    readonly type: 'content-command';
    readonly cmdId: string;
  };

export interface ContentCommandAckPortMessage {
  readonly version: typeof COMPANION_PROTOCOL_VERSION;
  readonly type: 'content-command-ack';
  readonly cmdId: string;
  readonly ok: boolean;
  readonly appliedTimeMs?: number;
  readonly paused?: boolean;
  readonly handledAtEpochMs: number;
  readonly error?: string;
}

export type CompanionPortMessage =
  | ContentSnapshotPortMessage
  | ContentTickPortMessage
  | ContentCommandPortMessage
  | ContentCommandAckPortMessage;

export function parseCompanionWireMessage(
  raw: unknown,
): CompanionWireMessage | undefined {
  if (!isRecord(raw) || raw.version !== COMPANION_PROTOCOL_VERSION) {
    return undefined;
  }

  switch (raw.type) {
    case 'session-snapshot':
      return parseSessionSnapshotMessage(raw);
    case 'playback-tick':
      return parsePlaybackTickMessage(raw);
    case 'tab-list':
      return parseTabListMessage(raw);
    case 'tab-closed':
      return parseTabClosedMessage(raw);
    case 'companion-command':
      return parseCompanionCommandMessage(raw);
    case 'command-ack':
      return parseCommandAckMessage(raw);
    case 'request-sync':
      return {
        version: COMPANION_PROTOCOL_VERSION,
        type: 'request-sync',
      };
    case 'ping':
      if (!isNonNegativeFinite(raw.sentAtEpochMs)) return undefined;
      return {
        version: COMPANION_PROTOCOL_VERSION,
        type: 'ping',
        sentAtEpochMs: raw.sentAtEpochMs,
      };
    case 'pong':
      if (!isNonNegativeFinite(raw.sentAtEpochMs)) return undefined;
      return {
        version: COMPANION_PROTOCOL_VERSION,
        type: 'pong',
        sentAtEpochMs: raw.sentAtEpochMs,
      };
    default:
      return undefined;
  }
}

export function parseCompanionPortMessage(
  raw: unknown,
): CompanionPortMessage | undefined {
  if (!isRecord(raw) || raw.version !== COMPANION_PROTOCOL_VERSION) {
    return undefined;
  }

  switch (raw.type) {
    case 'content-snapshot':
      return parseContentSnapshotPortMessage(raw);
    case 'content-tick':
      return parseContentTickPortMessage(raw);
    case 'content-command':
      return parseContentCommandPortMessage(raw);
    case 'content-command-ack':
      return parseContentCommandAckPortMessage(raw);
    default:
      return undefined;
  }
}

function parseSessionSnapshotMessage(
  raw: Record<string, unknown>,
): SessionSnapshotMessage | undefined {
  if (!isNonNegativeInteger(raw.tabId)) return undefined;
  const content = parseSnapshotPayload(raw);
  if (content === undefined) return undefined;
  return {
    version: COMPANION_PROTOCOL_VERSION,
    type: 'session-snapshot',
    tabId: raw.tabId,
    ...content,
  };
}

function parseContentSnapshotPortMessage(
  raw: Record<string, unknown>,
): ContentSnapshotPortMessage | undefined {
  const content = parseSnapshotPayload(raw);
  if (content === undefined) return undefined;
  return {
    version: COMPANION_PROTOCOL_VERSION,
    type: 'content-snapshot',
    ...content,
  };
}

interface SnapshotPayload {
  readonly siteId: SiteId;
  readonly title: string;
  readonly episodeKey: string;
  readonly generation: CompanionGeneration;
  readonly topLang: string;
  readonly bottomLang: string;
  readonly lines: readonly PairedSubtitleLine[];
}

function parseSnapshotPayload(
  raw: Record<string, unknown>,
): SnapshotPayload | undefined {
  if (
    !isSiteId(raw.siteId) ||
    typeof raw.title !== 'string' ||
    typeof raw.episodeKey !== 'string' ||
    typeof raw.topLang !== 'string' ||
    typeof raw.bottomLang !== 'string'
  ) {
    return undefined;
  }
  const generation = parseCompanionGeneration(raw.generation);
  const lines = parsePairedSubtitleLines(raw.lines);
  if (generation === undefined || lines === undefined) return undefined;
  return {
    siteId: raw.siteId,
    title: raw.title,
    episodeKey: raw.episodeKey,
    generation,
    topLang: raw.topLang,
    bottomLang: raw.bottomLang,
    lines,
  };
}

function parsePlaybackTickMessage(
  raw: Record<string, unknown>,
): PlaybackTickMessage | undefined {
  if (!isNonNegativeInteger(raw.tabId)) return undefined;
  const tick = parseTickPayload(raw);
  if (tick === undefined) return undefined;
  return {
    version: COMPANION_PROTOCOL_VERSION,
    type: 'playback-tick',
    tabId: raw.tabId,
    ...tick,
  };
}

function parseContentTickPortMessage(
  raw: Record<string, unknown>,
): ContentTickPortMessage | undefined {
  const tick = parseTickPayload(raw);
  if (tick === undefined) return undefined;
  return {
    version: COMPANION_PROTOCOL_VERSION,
    type: 'content-tick',
    ...tick,
  };
}

interface TickPayload {
  readonly generation: CompanionGeneration;
  readonly timeMs: number;
  readonly paused: boolean;
  readonly playbackRate: number;
  readonly sentAtEpochMs: number;
}

function parseTickPayload(
  raw: Record<string, unknown>,
): TickPayload | undefined {
  const generation = parseCompanionGeneration(raw.generation);
  if (
    generation === undefined ||
    !isNonNegativeFinite(raw.timeMs) ||
    typeof raw.paused !== 'boolean' ||
    !isPositiveFinite(raw.playbackRate) ||
    !isNonNegativeFinite(raw.sentAtEpochMs)
  ) {
    return undefined;
  }
  return {
    generation,
    timeMs: raw.timeMs,
    paused: raw.paused,
    playbackRate: raw.playbackRate,
    sentAtEpochMs: raw.sentAtEpochMs,
  };
}

function parseTabListMessage(
  raw: Record<string, unknown>,
): TabListMessage | undefined {
  const tabs = parseTabSummaries(raw.tabs);
  const activeTabId = parseNullableTabId(raw.activeTabId);
  const pinnedTabId = parseNullableTabId(raw.pinnedTabId);
  if (
    tabs === undefined ||
    activeTabId === undefined ||
    pinnedTabId === undefined
  ) {
    return undefined;
  }
  return {
    version: COMPANION_PROTOCOL_VERSION,
    type: 'tab-list',
    tabs,
    activeTabId,
    pinnedTabId,
  };
}

function parseTabClosedMessage(
  raw: Record<string, unknown>,
): TabClosedMessage | undefined {
  if (!isNonNegativeInteger(raw.tabId)) return undefined;
  return {
    version: COMPANION_PROTOCOL_VERSION,
    type: 'tab-closed',
    tabId: raw.tabId,
  };
}

function parseCommandEpisodeExpectation(
  raw: Record<string, unknown>,
): CommandEpisodeExpectation | undefined {
  const { expectedEpisodeKey, expectedContentGeneration } = raw;
  if (expectedEpisodeKey !== undefined && !isNonEmptyString(expectedEpisodeKey)) {
    return undefined;
  }
  if (
    expectedContentGeneration !== undefined &&
    !isNonNegativeInteger(expectedContentGeneration)
  ) {
    return undefined;
  }
  return {
    ...(expectedEpisodeKey === undefined ? {} : { expectedEpisodeKey }),
    ...(expectedContentGeneration === undefined
      ? {}
      : { expectedContentGeneration }),
  };
}

function parseCompanionCommandMessage(
  raw: Record<string, unknown>,
): CompanionCommandMessage | undefined {
  if (!isNonEmptyString(raw.cmdId)) return undefined;
  const targetTab = parseOptionalTabId(raw.targetTabId);
  const expectation = parseCommandEpisodeExpectation(raw);
  if (!targetTab.ok || expectation === undefined) return undefined;
  const base: Omit<CompanionCommandMessage, 'action'> = {
    version: COMPANION_PROTOCOL_VERSION,
    type: 'companion-command',
    cmdId: raw.cmdId,
    ...(targetTab.value === undefined ? {} : { targetTabId: targetTab.value }),
    ...expectation,
  };

  switch (raw.action) {
    case 'toggle-play':
      return { ...base, action: 'toggle-play' };
    case 'seek-relative':
      if (!isFiniteNumber(raw.deltaMs)) return undefined;
      return { ...base, action: 'seek-relative', deltaMs: raw.deltaMs };
    case 'seek-to':
      if (!isNonNegativeFinite(raw.timeMs)) return undefined;
      return { ...base, action: 'seek-to', timeMs: raw.timeMs };
    case 'pin-tab': {
      const tabId = parseNullableTabId(raw.tabId);
      if (tabId === undefined) return undefined;
      return { ...base, action: 'pin-tab', tabId };
    }
    case 'focus-tab': {
      const tab = parseOptionalTabId(raw.tabId);
      if (!tab.ok) return undefined;
      return tab.value === undefined
        ? { ...base, action: 'focus-tab' }
        : { ...base, action: 'focus-tab', tabId: tab.value };
    }
    default:
      return undefined;
  }
}

function parseContentCommandPortMessage(
  raw: Record<string, unknown>,
): ContentCommandPortMessage | undefined {
  if (!isNonEmptyString(raw.cmdId)) return undefined;
  const expectation = parseCommandEpisodeExpectation(raw);
  if (expectation === undefined) return undefined;
  const base: Omit<ContentCommandPortMessage, 'action'> = {
    version: COMPANION_PROTOCOL_VERSION,
    type: 'content-command',
    cmdId: raw.cmdId,
    ...expectation,
  };
  switch (raw.action) {
    case 'toggle-play':
      return { ...base, action: 'toggle-play' };
    case 'seek-relative':
      if (!isFiniteNumber(raw.deltaMs)) return undefined;
      return { ...base, action: 'seek-relative', deltaMs: raw.deltaMs };
    case 'seek-to':
      if (!isNonNegativeFinite(raw.timeMs)) return undefined;
      return { ...base, action: 'seek-to', timeMs: raw.timeMs };
    default:
      return undefined;
  }
}

function parseCommandAckMessage(
  raw: Record<string, unknown>,
): CommandAckMessage | undefined {
  const base = parseCommandAckPayload(raw);
  if (base === undefined) return undefined;
  if (raw.browserHint !== undefined && typeof raw.browserHint !== 'string') {
    return undefined;
  }
  return {
    version: COMPANION_PROTOCOL_VERSION,
    type: 'command-ack',
    ...base,
    ...(raw.browserHint === undefined ? {} : { browserHint: raw.browserHint }),
  };
}

function parseContentCommandAckPortMessage(
  raw: Record<string, unknown>,
): ContentCommandAckPortMessage | undefined {
  const base = parseCommandAckPayload(raw);
  if (base === undefined) return undefined;
  return {
    version: COMPANION_PROTOCOL_VERSION,
    type: 'content-command-ack',
    ...base,
  };
}

interface CommandAckPayload {
  readonly cmdId: string;
  readonly ok: boolean;
  readonly appliedTimeMs?: number;
  readonly paused?: boolean;
  readonly handledAtEpochMs: number;
  readonly error?: string;
}

function parseCommandAckPayload(
  raw: Record<string, unknown>,
): CommandAckPayload | undefined {
  if (
    !isNonEmptyString(raw.cmdId) ||
    typeof raw.ok !== 'boolean' ||
    !isNonNegativeFinite(raw.handledAtEpochMs)
  ) {
    return undefined;
  }
  if (
    raw.appliedTimeMs !== undefined &&
    !isNonNegativeFinite(raw.appliedTimeMs)
  ) {
    return undefined;
  }
  if (raw.paused !== undefined && typeof raw.paused !== 'boolean') {
    return undefined;
  }
  if (raw.error !== undefined && typeof raw.error !== 'string') {
    return undefined;
  }
  return {
    cmdId: raw.cmdId,
    ok: raw.ok,
    handledAtEpochMs: raw.handledAtEpochMs,
    ...(raw.appliedTimeMs === undefined
      ? {}
      : { appliedTimeMs: raw.appliedTimeMs }),
    ...(raw.paused === undefined ? {} : { paused: raw.paused }),
    ...(raw.error === undefined ? {} : { error: raw.error }),
  };
}

function parseCompanionGeneration(
  value: unknown,
): CompanionGeneration | undefined {
  if (
    !isRecord(value) ||
    !isNonNegativeInteger(value.contentGeneration) ||
    !isNonNegativeInteger(value.selectionGeneration) ||
    !isNonNegativeInteger(value.clockGeneration)
  ) {
    return undefined;
  }
  return {
    contentGeneration: value.contentGeneration,
    selectionGeneration: value.selectionGeneration,
    clockGeneration: value.clockGeneration,
  };
}

function parsePairedSubtitleLines(
  value: unknown,
): PairedSubtitleLine[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const lines: PairedSubtitleLine[] = [];
  for (const item of value) {
    const parsed = parsePairedSubtitleLine(item);
    if (parsed === undefined) return undefined;
    lines.push(parsed);
  }
  return lines;
}

function parsePairedSubtitleLine(
  value: unknown,
): PairedSubtitleLine | undefined {
  if (
    !isRecord(value) ||
    !isNonEmptyString(value.id) ||
    !isNonNegativeFinite(value.startMs) ||
    !isNonNegativeFinite(value.endMs) ||
    value.endMs <= value.startMs ||
    typeof value.topText !== 'string' ||
    typeof value.bottomText !== 'string' ||
    typeof value.machineTranslated !== 'boolean'
  ) {
    return undefined;
  }
  return {
    id: value.id,
    startMs: value.startMs,
    endMs: value.endMs,
    topText: value.topText,
    bottomText: value.bottomText,
    machineTranslated: value.machineTranslated,
  };
}

function parseTabSummaries(value: unknown): TabSummary[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const tabs: TabSummary[] = [];
  for (const item of value) {
    const parsed = parseTabSummary(item);
    if (parsed === undefined) return undefined;
    tabs.push(parsed);
  }
  return tabs;
}

function parseTabSummary(value: unknown): TabSummary | undefined {
  if (
    !isRecord(value) ||
    !isNonNegativeInteger(value.tabId) ||
    !isSiteId(value.siteId) ||
    typeof value.title !== 'string' ||
    typeof value.episodeKey !== 'string' ||
    typeof value.playing !== 'boolean' ||
    typeof value.hasSubtitles !== 'boolean'
  ) {
    return undefined;
  }
  return {
    tabId: value.tabId,
    siteId: value.siteId,
    title: value.title,
    episodeKey: value.episodeKey,
    playing: value.playing,
    hasSubtitles: value.hasSubtitles,
  };
}

function parseNullableTabId(value: unknown): number | null | undefined {
  if (value === null) return null;
  return isNonNegativeInteger(value) ? value : undefined;
}

function parseOptionalTabId(
  value: unknown,
): { readonly ok: true; readonly value?: number } | { readonly ok: false } {
  if (value === undefined) return { ok: true };
  if (isNonNegativeInteger(value)) return { ok: true, value };
  return { ok: false };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSiteId(value: unknown): value is SiteId {
  return (
    value === 'netflix' ||
    value === 'primevideo' ||
    value === 'max' ||
    value === 'youtube' ||
    value === 'disneyplus'
  );
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isNonNegativeFinite(value: unknown): value is number {
  return isFiniteNumber(value) && value >= 0;
}

function isPositiveFinite(value: unknown): value is number {
  return isFiniteNumber(value) && value > 0;
}

function isNonNegativeInteger(value: unknown): value is number {
  return (
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
  );
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}
