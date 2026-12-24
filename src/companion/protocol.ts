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
  /** Extension-to-hub only. Never restored from a routed tab ID. */
  readonly browserSessionId?: string;
  readonly browserPinned?: boolean;
  readonly tabId: number;
  readonly siteId: SiteId;
  readonly title: string;
  readonly episodeKey: string;
  /** Stable site video identity, never a title or generic page URL. */
  readonly episodeVerified?: boolean;
  /** Content script enforces selection-bound commands. Absent on legacy peers. */
  readonly selectionGuard?: boolean;
  readonly generation: CompanionGeneration;
  readonly topLang: string;
  readonly bottomLang: string;
  readonly lines: readonly PairedSubtitleLine[];
}

export interface PipState {
  readonly active: boolean;
  readonly aspectRatio?: number;
}

export type DockStatus =
  | 'disabled'
  | 'unavailable'
  | 'waiting-for-pip'
  | 'suspended'
  | 'docked'
  | 'undocked';

export interface PlaybackTickMessage {
  readonly version: typeof COMPANION_PROTOCOL_VERSION;
  readonly type: 'playback-tick';
  readonly tabId: number;
  readonly generation: CompanionGeneration;
  readonly timeMs: number;
  readonly paused: boolean;
  readonly playbackRate: number;
  readonly sentAtEpochMs: number;
  readonly pip?: PipState;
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
  | { readonly action: 'focus-tab'; readonly tabId?: number }
  | { readonly action: 'exit-pip' }
  | { readonly action: 'prompt-pip' };

export interface CommandEpisodeExpectation {
  readonly expectedEpisodeKey?: string;
  readonly expectedContentGeneration?: number;
  readonly expectedSelectionGeneration?: number;
}

export function matchesPlaybackSource(
  command: CommandEpisodeExpectation,
  snapshot: Pick<SessionSnapshotMessage, 'selectionGuard' | 'episodeKey' | 'generation'> | undefined,
): boolean {
  return snapshot?.selectionGuard === true &&
    snapshot.episodeKey.length > 0 &&
    command.expectedEpisodeKey === snapshot.episodeKey &&
    command.expectedContentGeneration === snapshot.generation.contentGeneration &&
    command.expectedSelectionGeneration === snapshot.generation.selectionGeneration;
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

export interface PaneLayoutMessage {
  readonly version: typeof COMPANION_PROTOCOL_VERSION;
  readonly type: 'pane-layout';
  readonly dockSlotVisible: boolean;
  readonly dockEnabled: boolean;
  readonly paneWidth: number;
  readonly slotTopOffset: number;
  readonly slotInsetX: number;
}

export type SubtitleDisplayMode =
  | 'bilingual'
  | 'top-only'
  | 'bottom-only';

export type DesktopHost = 'antigravity' | 'codex';
export const DOCK_RENEW_MS = 2_000;
export const DOCK_LEASE_MS = DOCK_RENEW_MS * 3;
export type DockMessage =
  | { kind: 'request'; marker: string }
  | { kind: 'cancel'; marker: string }
  | { kind: 'capture'; marker: string; claim: number; host: DesktopHost }
  | { kind: 'accepted' | 'commit' | 'renew' | 'release'; claim: number; marker: string }
  | { kind: 'rejected' | 'lost'; claim: number; marker: string; reason: string }
  | { kind: 'arm' | 'restore'; claim: number; marker: string; tabId: number; browserPid: number };

function parseDockMessage(raw: unknown): DockMessage | undefined {
  if (!isRecord(raw) || typeof raw.marker !== 'string' ||
      !/^DuetSub-[0-9a-f]{32}$/.test(raw.marker)) return undefined;
  const { marker, kind, claim, host, reason, tabId, browserPid } = raw;
  if (kind === 'request' || kind === 'cancel') return { kind, marker };
  if (!isNonNegativeInteger(claim) || !Number.isSafeInteger(claim) || claim === 0) return undefined;
  switch (kind) {
    case 'capture':
      if (host !== 'antigravity' && host !== 'codex') return undefined;
      return { kind, marker, claim, host };
    case 'accepted': case 'commit': case 'renew': case 'release':
      return { kind, marker, claim };
    case 'rejected': case 'lost':
      if (!isNonEmptyString(reason) || reason.length > 64) return undefined;
      return { kind, marker, claim, reason };
    case 'arm': case 'restore':
      if (!isNonNegativeInteger(tabId) || !Number.isSafeInteger(tabId) ||
          !isNonNegativeInteger(browserPid) || browserPid <= 0 || browserPid > 2147483647) return undefined;
      return { kind, marker, claim, tabId, browserPid };
    default: return undefined;
  }
}

export interface OverlayControlMessage {
  readonly docking?: DockMessage;
  readonly version: typeof COMPANION_PROTOCOL_VERSION;
  readonly type: 'overlay-control';
  readonly visible?: boolean;
  readonly toggleVisible?: boolean;
  readonly dockEnabled?: boolean;
  readonly redock?: boolean;
  readonly browserPid?: number;
  readonly dockStatus?: DockStatus;
  readonly overlayVisible?: boolean;
  readonly displayMode?: SubtitleDisplayMode;
  readonly locked?: boolean;
}

export type CompanionWireMessage =
  | SessionSnapshotMessage
  | PlaybackTickMessage
  | TabListMessage
  | TabClosedMessage
  | CompanionCommandMessage
  | CommandAckMessage
  | PaneLayoutMessage
  | OverlayControlMessage
  | RequestSyncMessage
  | PingMessage
  | PongMessage;

export interface ContentSnapshotPortMessage {
  readonly version: typeof COMPANION_PROTOCOL_VERSION;
  readonly type: 'content-snapshot';
  readonly siteId: SiteId;
  readonly title: string;
  readonly episodeKey: string;
  /** Stable site video identity, never a title or generic page URL. */
  readonly episodeVerified?: boolean;
  /** Content script enforces selection-bound commands. Absent on legacy peers. */
  readonly selectionGuard?: boolean;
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
  readonly pip?: PipState;
}

export type ContentCommandAction =
  | { readonly action: 'toggle-play' }
  | { readonly action: 'seek-relative'; readonly deltaMs: number }
  | { readonly action: 'seek-to'; readonly timeMs: number }
  | { readonly action: 'exit-pip' }
  | { readonly action: 'prompt-pip' };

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
    case 'pane-layout':
      return parsePaneLayoutMessage(raw);
    case 'overlay-control':
      return parseOverlayControlMessage(raw);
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
  if (
    (raw.browserSessionId !== undefined &&
      (!isNonEmptyString(raw.browserSessionId) || raw.browserSessionId.length > 64)) ||
    (raw.browserPinned !== undefined && typeof raw.browserPinned !== 'boolean')
  ) return undefined;
  const content = parseSnapshotPayload(raw);
  if (content === undefined) return undefined;
  return {
    version: COMPANION_PROTOCOL_VERSION,
    type: 'session-snapshot',
    tabId: raw.tabId,
    ...(raw.browserSessionId === undefined ? {} : { browserSessionId: raw.browserSessionId }),
    ...(raw.browserPinned === undefined ? {} : { browserPinned: raw.browserPinned }),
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
  /** Stable site video identity, never a title or generic page URL. */
  readonly episodeVerified?: boolean;
  /** Content script enforces selection-bound commands. Absent on legacy peers. */
  readonly selectionGuard?: boolean;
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
    (raw.episodeVerified !== undefined && typeof raw.episodeVerified !== 'boolean') ||
    (raw.selectionGuard !== undefined && typeof raw.selectionGuard !== 'boolean') ||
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
    ...(raw.episodeVerified === undefined ? {} : { episodeVerified: raw.episodeVerified }),
    ...(raw.selectionGuard === undefined ? {} : { selectionGuard: raw.selectionGuard }),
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
  readonly pip?: PipState;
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
  const pip = parseOptionalPipState(raw.pip);
  if (!pip.ok) return undefined;
  return {
    generation,
    timeMs: raw.timeMs,
    paused: raw.paused,
    playbackRate: raw.playbackRate,
    sentAtEpochMs: raw.sentAtEpochMs,
    ...(pip.value === undefined ? {} : { pip: pip.value }),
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
  const { expectedEpisodeKey, expectedContentGeneration, expectedSelectionGeneration } = raw;
  if (expectedEpisodeKey !== undefined && !isNonEmptyString(expectedEpisodeKey)) {
    return undefined;
  }
  if (
    (expectedContentGeneration !== undefined && !isNonNegativeInteger(expectedContentGeneration)) ||
    (expectedSelectionGeneration !== undefined && !isNonNegativeInteger(expectedSelectionGeneration))
  ) {
    return undefined;
  }
  return {
    ...(expectedEpisodeKey === undefined ? {} : { expectedEpisodeKey }),
    ...(expectedContentGeneration === undefined
      ? {}
      : { expectedContentGeneration }),
    ...(expectedSelectionGeneration === undefined
      ? {}
      : { expectedSelectionGeneration }),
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
    case 'exit-pip':
      return { ...base, action: 'exit-pip' };
    case 'prompt-pip':
      return { ...base, action: 'prompt-pip' };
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
    case 'exit-pip':
      return { ...base, action: 'exit-pip' };
    case 'prompt-pip':
      return { ...base, action: 'prompt-pip' };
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

function parsePaneLayoutMessage(
  raw: Record<string, unknown>,
): PaneLayoutMessage | undefined {
  if (
    typeof raw.dockSlotVisible !== 'boolean' ||
    typeof raw.dockEnabled !== 'boolean' ||
    !isNonNegativeFinite(raw.paneWidth) ||
    !isNonNegativeFinite(raw.slotTopOffset) ||
    !isNonNegativeFinite(raw.slotInsetX)
  ) {
    return undefined;
  }
  return {
    version: COMPANION_PROTOCOL_VERSION,
    type: 'pane-layout',
    dockSlotVisible: raw.dockSlotVisible,
    dockEnabled: raw.dockEnabled,
    paneWidth: raw.paneWidth,
    slotTopOffset: raw.slotTopOffset,
    slotInsetX: raw.slotInsetX,
  };
}

function parseOverlayControlMessage(
  raw: Record<string, unknown>,
): OverlayControlMessage | undefined {
  const docking = parseDockMessage(raw.docking);
  if (raw.docking !== undefined && docking === undefined) return undefined;
  if (raw.visible !== undefined && typeof raw.visible !== 'boolean') {
    return undefined;
  }
  if (
    raw.toggleVisible !== undefined &&
    typeof raw.toggleVisible !== 'boolean'
  ) {
    return undefined;
  }
  if (raw.dockEnabled !== undefined && typeof raw.dockEnabled !== 'boolean') {
    return undefined;
  }
  if (raw.redock !== undefined && typeof raw.redock !== 'boolean') {
    return undefined;
  }
  if (
    raw.browserPid !== undefined &&
    (!isNonNegativeInteger(raw.browserPid) || raw.browserPid <= 0)
  ) {
    return undefined;
  }
  if (raw.dockStatus !== undefined && !isDockStatus(raw.dockStatus)) {
    return undefined;
  }
  if (
    raw.overlayVisible !== undefined &&
    typeof raw.overlayVisible !== 'boolean'
  ) {
    return undefined;
  }
  if (
    raw.displayMode !== undefined &&
    !isSubtitleDisplayMode(raw.displayMode)
  ) {
    return undefined;
  }
  if (raw.locked !== undefined && typeof raw.locked !== 'boolean') {
    return undefined;
  }
  return {
    version: COMPANION_PROTOCOL_VERSION,
    type: 'overlay-control',
    ...(docking === undefined ? {} : { docking }),
    ...(raw.visible === undefined ? {} : { visible: raw.visible }),
    ...(raw.toggleVisible === undefined
      ? {}
      : { toggleVisible: raw.toggleVisible }),
    ...(raw.dockEnabled === undefined ? {} : { dockEnabled: raw.dockEnabled }),
    ...(raw.redock === undefined ? {} : { redock: raw.redock }),
    ...(raw.browserPid === undefined ? {} : { browserPid: raw.browserPid }),
    ...(raw.dockStatus === undefined ? {} : { dockStatus: raw.dockStatus }),
    ...(raw.overlayVisible === undefined
      ? {}
      : { overlayVisible: raw.overlayVisible }),
    ...(raw.displayMode === undefined ? {} : { displayMode: raw.displayMode }),
    ...(raw.locked === undefined ? {} : { locked: raw.locked }),
  };
}

function parseOptionalPipState(
  value: unknown,
): { readonly ok: true; readonly value?: PipState } | { readonly ok: false } {
  if (value === undefined) return { ok: true };
  if (!isRecord(value) || typeof value.active !== 'boolean') {
    return { ok: false };
  }
  if (
    value.aspectRatio !== undefined &&
    (!isPositiveFinite(value.aspectRatio) ||
      value.aspectRatio < 0.25 ||
      value.aspectRatio > 4.0)
  ) {
    return { ok: false };
  }
  return {
    ok: true,
    value: {
      active: value.active,
      ...(value.aspectRatio === undefined
        ? {}
        : { aspectRatio: value.aspectRatio }),
    },
  };
}

function isDockStatus(value: unknown): value is DockStatus {
  return (
    value === 'disabled' ||
    value === 'unavailable' ||
    value === 'waiting-for-pip' ||
    value === 'suspended' ||
    value === 'docked' ||
    value === 'undocked'
  );
}

function isSubtitleDisplayMode(value: unknown): value is SubtitleDisplayMode {
  return (
    value === 'bilingual' ||
    value === 'top-only' ||
    value === 'bottom-only'
  );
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
