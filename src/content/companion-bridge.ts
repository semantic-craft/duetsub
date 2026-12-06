import { readDisneyContentIdentity } from '../adapters/disney-location';
import { youtubeVideoIdFromUrl } from '../adapters/youtube-url';
import {
  COMPANION_PORT_NAME,
  COMPANION_PROTOCOL_VERSION,
  DISNEY_COMPANION_PLAYBACK_CHANNEL,
  DISNEY_COMPANION_TIMEOUT_MS,
  compareCompanionGeneration,
  parseCompanionPortMessage,
  toCompanionGeneration,
  type ContentCommandAckPortMessage,
  type ContentCommandPortMessage,
  type ContentSnapshotPortMessage,
  type ContentTickPortMessage,
  type PairedSubtitleLine,
  type PipState,
} from '../companion/protocol';
import { pairBilingualTimeline } from '../companion/pairing';
import type { Cue, SiteId } from '../core/contracts';
import type { PlaybackGeneration } from '../core/lifecycle';

export const NETFLIX_COMPANION_SEEK_CHANNEL = 'duetsub-companion-netflix';

const DEFAULT_RECONNECT_DELAYS_MS: readonly number[] = [300, 600, 1_200, 2_000];
const DEFAULT_TICK_INTERVAL_MS = 1_000;
const DEFAULT_NETFLIX_SEEK_TIMEOUT_MS = 80;
const HEALTHY_CONNECTION_RESET_MS = 5_000;

let fallbackSeekSequence = 0;

export interface CompanionContentPortLike {
  readonly name?: string;
  postMessage(message: unknown): void;
  disconnect(): void;
  readonly onMessage: {
    addListener(callback: (message: unknown) => void): void;
    removeListener(callback: (message: unknown) => void): void;
  };
  readonly onDisconnect: {
    addListener(callback: () => void): void;
    removeListener(callback: () => void): void;
  };
}

type CompanionPlaybackTransport =
  | 'html-video'
  | 'netflix-cadmium-seek'
  | 'disney-main-player';

const SITE_PLAYBACK_TRANSPORT: Readonly<Record<SiteId, CompanionPlaybackTransport>> = {
  youtube: 'html-video',
  max: 'html-video',
  primevideo: 'html-video',
  netflix: 'netflix-cadmium-seek',
  disneyplus: 'disney-main-player',
};

export interface CompanionVideoLike extends CompanionPictureInPictureVideo {
  currentTime: number;
  readonly duration: number;
  readonly paused: boolean;
  readonly playbackRate: number;
  play(): Promise<void> | void;
  pause(): void;
}

export interface CompanionPictureInPictureVideo {
  disablePictureInPicture?: boolean;
  requestPictureInPicture?: () => Promise<unknown>;
  getRootNode?: () => unknown;
  readonly videoWidth?: number;
  readonly videoHeight?: number;
}

export interface CompanionPictureInPictureDocument {
  readonly pictureInPictureEnabled?: boolean;
  readonly pictureInPictureElement?: unknown;
  exitPictureInPicture?: () => Promise<void>;
}

export interface CompanionWindowLike {
  readonly location: { readonly origin: string; readonly href?: string };
  postMessage(message: unknown, targetOrigin: string): void;
  addEventListener(
    type: 'message',
    listener: (event: MessageEvent<unknown>) => void,
  ): void;
  removeEventListener(
    type: 'message',
    listener: (event: MessageEvent<unknown>) => void,
  ): void;
}

export interface CompanionSnapshotSyncInput {
  readonly enabled: boolean;
  readonly siteId: SiteId;
  readonly title: string;
  readonly episodeKey: string;
  readonly generation: PlaybackGeneration;
  readonly topLang: string;
  readonly bottomLang: string;
  readonly topCues: readonly Cue[];
  readonly bottomCues: readonly Cue[];
  readonly topMachineTranslated: boolean;
  readonly bottomMachineTranslated: boolean;
}

export interface CompanionTickSyncInput {
  readonly generation: PlaybackGeneration;
  readonly timeMs: number;
  readonly paused: boolean;
  readonly playbackRate: number;
  readonly pip?: PipState;
}

export interface CompanionPlaybackDriver {
  readonly siteId: SiteId;
  getVideo(): CompanionVideoLike;
  getPlaybackTimeMs(): number;
  getGeneration(): PlaybackGeneration;
  getPaused?(): boolean;
  seekToMs?(timeMs: number): Promise<void> | void;
  onPromptPip?(): void;
}

export interface CompanionContentBridgeOptions {
  readonly connectPort?: () => CompanionContentPortLike;
  readonly now?: () => number;
  readonly reconnectDelaysMs?: readonly number[];
  readonly tickIntervalMs?: number;
  readonly netflixSeekTimeoutMs?: number;
  readonly window?: CompanionWindowLike;
  readonly document?: CompanionPictureInPictureDocument;
}

interface CachedPairingInput {
  readonly enabled: boolean;
  readonly topCues: readonly Cue[];
  readonly bottomCues: readonly Cue[];
  readonly topMachineTranslated: boolean;
  readonly bottomMachineTranslated: boolean;
  readonly lines: readonly PairedSubtitleLine[];
}

export class CompanionContentBridge {
  readonly #driver: CompanionPlaybackDriver;
  readonly #connectPort: (() => CompanionContentPortLike) | undefined;
  readonly #now: () => number;
  readonly #reconnectDelaysMs: readonly number[];
  readonly #tickIntervalMs: number;
  readonly #netflixSeekTimeoutMs: number;
  readonly #win: CompanionWindowLike | undefined;
  readonly #doc: CompanionPictureInPictureDocument | undefined;

  #port: CompanionContentPortLike | undefined;
  #connectedAtMs = 0;
  #reconnectAttempt = 0;
  #reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  #destroyed = false;
  #seekSequence = 0;

  #cachedPairing: CachedPairingInput | undefined;
  #lastSnapshot: ContentSnapshotPortMessage | undefined;
  #lastTick: ContentTickPortMessage | undefined;
  #lastTickSentAtMs: number | undefined;

  constructor(
    driver: CompanionPlaybackDriver,
    options: CompanionContentBridgeOptions = {},
  ) {
    this.#driver = driver;
    this.#connectPort = options.connectPort ?? createDefaultPortConnector();
    this.#now = options.now ?? (() => Date.now());
    this.#reconnectDelaysMs =
      options.reconnectDelaysMs !== undefined &&
      options.reconnectDelaysMs.length > 0
        ? options.reconnectDelaysMs
        : DEFAULT_RECONNECT_DELAYS_MS;
    this.#tickIntervalMs = options.tickIntervalMs ?? DEFAULT_TICK_INTERVAL_MS;
    this.#netflixSeekTimeoutMs =
      options.netflixSeekTimeoutMs ?? DEFAULT_NETFLIX_SEEK_TIMEOUT_MS;
    this.#win = options.window;
    this.#doc = options.document;

    this.#connect();
  }

  syncSnapshot(input: CompanionSnapshotSyncInput): void {
    if (this.#destroyed) return;

    const lines = this.#resolvePairedLines(input);
    const next: ContentSnapshotPortMessage = {
      version: COMPANION_PROTOCOL_VERSION,
      type: 'content-snapshot',
      siteId: input.siteId,
      title: input.title,
      episodeKey: input.episodeKey,
      generation: toCompanionGeneration(input.generation),
      topLang: input.topLang,
      bottomLang: input.bottomLang,
      lines,
    };

    if (
      this.#lastSnapshot !== undefined &&
      areSnapshotsEqual(this.#lastSnapshot, next)
    ) {
      this.#lastSnapshot = next;
      return;
    }

    this.#lastSnapshot = next;
    this.#post(next);
  }

  syncTick(input: CompanionTickSyncInput, force = false): void {
    if (this.#destroyed) return;

    const nowMs = this.#now();
    const generation = toCompanionGeneration(input.generation);
    const timeMs = normalizeNonNegativeMs(input.timeMs);
    const paused = Boolean(input.paused);
    const playbackRate = normalizePlaybackRate(input.playbackRate);
    const pip = normalizePipState(input.pip);
    const prev = this.#lastTick;

    const shouldEmit =
      force ||
      prev === undefined ||
      compareCompanionGeneration(prev.generation, generation) !== 0 ||
      prev.paused !== paused ||
      prev.playbackRate !== playbackRate ||
      !arePipStatesEqual(prev.pip, pip) ||
      (!paused &&
        (this.#lastTickSentAtMs === undefined ||
          nowMs - this.#lastTickSentAtMs >= this.#tickIntervalMs));

    if (!shouldEmit) return;

    const next: ContentTickPortMessage = {
      version: COMPANION_PROTOCOL_VERSION,
      type: 'content-tick',
      generation,
      timeMs,
      paused,
      playbackRate,
      sentAtEpochMs: normalizeNonNegativeMs(nowMs),
      ...(pip === undefined ? {} : { pip }),
    };

    this.#lastTick = next;
    this.#lastTickSentAtMs = nowMs;
    this.#post(next);
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.#clearReconnectTimer();
    const port = this.#port;
    this.#port = undefined;
    if (port !== undefined) {
      port.onMessage.removeListener(this.#onPortMessage);
      port.onDisconnect.removeListener(this.#onPortDisconnect);
      try {
        port.disconnect();
      } catch {
        // Port may already be disconnected by service worker teardown.
      }
    }
  }

  #resolvePairedLines(
    input: CompanionSnapshotSyncInput,
  ): readonly PairedSubtitleLine[] {
    const cached = this.#cachedPairing;
    if (
      cached !== undefined &&
      cached.enabled === input.enabled &&
      cached.topCues === input.topCues &&
      cached.bottomCues === input.bottomCues &&
      cached.topMachineTranslated === input.topMachineTranslated &&
      cached.bottomMachineTranslated === input.bottomMachineTranslated
    ) {
      return cached.lines;
    }

    const lines: readonly PairedSubtitleLine[] = input.enabled
      ? pairBilingualTimeline(input.topCues, input.bottomCues, {
          topMachineTranslated: input.topMachineTranslated,
          bottomMachineTranslated: input.bottomMachineTranslated,
        })
      : [];

    this.#cachedPairing = {
      enabled: input.enabled,
      topCues: input.topCues,
      bottomCues: input.bottomCues,
      topMachineTranslated: input.topMachineTranslated,
      bottomMachineTranslated: input.bottomMachineTranslated,
      lines,
    };
    return lines;
  }

  #connect(): void {
    if (
      this.#destroyed ||
      this.#port !== undefined ||
      this.#connectPort === undefined
    ) {
      return;
    }

    let port: CompanionContentPortLike;
    try {
      port = this.#connectPort();
    } catch {
      this.#scheduleReconnect();
      return;
    }

    this.#port = port;
    this.#connectedAtMs = this.#now();
    port.onMessage.addListener(this.#onPortMessage);
    port.onDisconnect.addListener(this.#onPortDisconnect);

    if (this.#lastSnapshot !== undefined) {
      this.#post(this.#lastSnapshot);
    }
    if (this.#lastTick !== undefined) {
      this.#post(this.#lastTick);
    }
  }

  readonly #onPortMessage = (raw: unknown): void => {
    if (this.#destroyed) return;
    this.#reconnectAttempt = 0;
    const message = parseCompanionPortMessage(raw);
    if (message === undefined || message.type !== 'content-command') return;
    void this.#handleCommand(message);
  };

  readonly #onPortDisconnect = (): void => {
    const port = this.#port;
    if (port === undefined) return;
    this.#handleDisconnect(port);
  };

  #handleDisconnect(port: CompanionContentPortLike): void {
    if (this.#port !== port) return;
    this.#port = undefined;
    port.onMessage.removeListener(this.#onPortMessage);
    port.onDisconnect.removeListener(this.#onPortDisconnect);
    if (this.#destroyed) return;

    if (this.#now() - this.#connectedAtMs >= HEALTHY_CONNECTION_RESET_MS) {
      this.#reconnectAttempt = 0;
    }
    this.#scheduleReconnect();
  }

  #scheduleReconnect(): void {
    if (
      this.#destroyed ||
      this.#reconnectTimer !== undefined ||
      this.#connectPort === undefined
    ) {
      return;
    }

    const delayIndex = Math.min(
      this.#reconnectAttempt,
      this.#reconnectDelaysMs.length - 1,
    );
    const delayMs = this.#reconnectDelaysMs[delayIndex];
    this.#reconnectAttempt += 1;
    this.#reconnectTimer = setTimeout(() => {
      this.#reconnectTimer = undefined;
      this.#connect();
    }, delayMs);
  }

  #clearReconnectTimer(): void {
    if (this.#reconnectTimer !== undefined) {
      clearTimeout(this.#reconnectTimer);
      this.#reconnectTimer = undefined;
    }
  }

  #post(message: unknown): void {
    const port = this.#port;
    if (this.#destroyed || port === undefined) return;
    try {
      port.postMessage(message);
    } catch {
      this.#handleDisconnect(port);
    }
  }

  async #handleCommand(command: ContentCommandPortMessage): Promise<void> {
    if (this.#destroyed) return;
    const video = this.#driver.getVideo();
    const episodeKey = this.#lastSnapshot?.episodeKey;
    const snapshotContentGeneration = this.#lastSnapshot?.generation.contentGeneration;
    const contentGeneration = this.#driver.getGeneration().contentGeneration;
    const hasExpectation =
      command.expectedEpisodeKey !== undefined ||
      command.expectedContentGeneration !== undefined;

    if (
      (command.expectedEpisodeKey !== undefined &&
        command.expectedEpisodeKey !== episodeKey) ||
      (command.expectedContentGeneration !== undefined &&
        command.expectedContentGeneration !== contentGeneration) ||
      (hasExpectation &&
        snapshotContentGeneration !== undefined &&
        snapshotContentGeneration !== contentGeneration)
    ) {
      this.#rejectCommand(command.cmdId, 'stale-episode');
      return;
    }

    const seekSequence =
      command.action === 'seek-relative' || command.action === 'seek-to'
        ? ++this.#seekSequence
        : undefined;
    const getInvalidation = (): 'superseded' | 'stale-episode' | undefined => {
      if (
        seekSequence !== undefined &&
        (this.#destroyed || seekSequence !== this.#seekSequence)
      ) {
        return 'superseded';
      }
      if (
        this.#destroyed ||
        this.#driver.getVideo() !== video ||
        this.#driver.getGeneration().contentGeneration !== contentGeneration ||
        this.#lastSnapshot?.episodeKey !== episodeKey ||
        this.#lastSnapshot?.generation.contentGeneration !== snapshotContentGeneration
      ) {
        return 'stale-episode';
      }
      return undefined;
    };

    const targetDoc =
      this.#doc ?? (typeof document !== 'undefined' ? document : undefined);

    let appliedTimeMs: number | undefined;
    let appliedPaused: boolean | undefined;
    let error: string | undefined;
    try {
      if (command.action === 'exit-pip') {
        if (
          targetDoc !== undefined &&
          (isElementInPictureInPicture(video, targetDoc) ||
            targetDoc.pictureInPictureElement != null) &&
          typeof targetDoc.exitPictureInPicture === 'function'
        ) {
          try {
            await targetDoc.exitPictureInPicture();
          } catch (exitError) {
            if (
              isElementInPictureInPicture(video, targetDoc) ||
              targetDoc.pictureInPictureElement != null
            ) {
              throw exitError;
            }
          }
        }
      } else if (command.action === 'prompt-pip') {
        if (!isElementInPictureInPicture(video, targetDoc)) {
          this.#driver.onPromptPip?.();
        }
      } else {
        const transport = SITE_PLAYBACK_TRANSPORT[this.#driver.siteId];
        switch (transport) {
          case 'disney-main-player': {
            const result = await requestDisneyPlayback(command, episodeKey, this.#win);
            appliedTimeMs = result.appliedTimeMs;
            appliedPaused = result.paused;
            break;
          }
          case 'netflix-cadmium-seek':
          case 'html-video': {
            if (command.action === 'toggle-play') {
              if (video.paused) {
                await video.play();
              } else {
                video.pause();
              }
            } else {
              const currentMs = normalizeNonNegativeMs(
                this.#driver.getPlaybackTimeMs(),
              );
              const rawTargetMs =
                command.action === 'seek-relative'
                  ? currentMs + command.deltaMs
                  : command.timeMs;
              const targetMs = clampSeekTargetMs(rawTargetMs, video.duration);
              await this.#seekToMs(
                video,
                targetMs,
                transport,
                () => getInvalidation() === undefined,
              );
              appliedTimeMs = targetMs;
            }
            break;
          }
          default: {
            const exhaustive: never = transport;
            throw new Error(`unsupported-transport:${String(exhaustive)}`);
          }
        }
      }
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    }

    const invalidation = getInvalidation();
    if (invalidation !== undefined) {
      this.#rejectCommand(command.cmdId, invalidation);
      return;
    }

    const timeMs =
      error === undefined && appliedTimeMs !== undefined
        ? appliedTimeMs
        : normalizeNonNegativeMs(this.#driver.getPlaybackTimeMs());
    const ack: ContentCommandAckPortMessage = {
      version: COMPANION_PROTOCOL_VERSION,
      type: 'content-command-ack',
      cmdId: command.cmdId,
      ok: error === undefined,
      appliedTimeMs: timeMs,
      paused: appliedPaused ?? video.paused,
      handledAtEpochMs: normalizeNonNegativeMs(this.#now()),
      ...(error === undefined ? {} : { error }),
    };
    this.#post(ack);
    const shouldIncludePip =
      command.action === 'exit-pip' ||
      command.action === 'prompt-pip' ||
      this.#lastTick?.pip !== undefined;
    this.syncTick(
      {
        generation: this.#driver.getGeneration(),
        timeMs,
        paused: appliedPaused ?? this.#driver.getPaused?.() ?? video.paused,
        playbackRate: video.playbackRate,
        ...(shouldIncludePip
          ? { pip: readVideoPipState(video, targetDoc) }
          : {}),
      },
      true,
    );
  }

  #rejectCommand(cmdId: string, error: string): void {
    const ack: ContentCommandAckPortMessage = {
      version: COMPANION_PROTOCOL_VERSION,
      type: 'content-command-ack',
      cmdId,
      ok: false,
      handledAtEpochMs: normalizeNonNegativeMs(this.#now()),
      error,
    };
    this.#post(ack);
  }

  async #seekToMs(
    video: CompanionVideoLike,
    targetMs: number,
    transport: Exclude<CompanionPlaybackTransport, 'disney-main-player'>,
    canApply: () => boolean,
  ): Promise<void> {
    if (this.#driver.seekToMs !== undefined) {
      await this.#driver.seekToMs(targetMs);
      return;
    }
    if (transport === 'netflix-cadmium-seek') {
      const handled = await requestNetflixCadmiumSeek(
        targetMs,
        this.#win,
        this.#netflixSeekTimeoutMs,
      );
      if (handled) return;
    }
    if (canApply()) {
      video.currentTime = targetMs / 1_000;
    }
  }
}

function requestDisneyPlayback(
  command: ContentCommandPortMessage,
  episodeKey: string | undefined,
  win: CompanionWindowLike | undefined = typeof window === 'undefined' ? undefined : window,
): Promise<ContentCommandAckPortMessage> {
  const contentIdentity = readDisneyContentIdentity(win?.location.href ?? '');
  if (win === undefined || contentIdentity === undefined) {
    return Promise.reject(new Error('disney-player-unavailable'));
  }
  if (episodeKey !== undefined && episodeKey !== contentIdentity) {
    return Promise.reject(new Error('stale-episode'));
  }
  const requestId = crypto.randomUUID();
  const origin = win.location.origin;
  return new Promise((resolve, reject) => {
    const finish = (result?: ContentCommandAckPortMessage): void => {
      clearTimeout(timer);
      win.removeEventListener('message', onMessage);
      if (result?.ok && result.appliedTimeMs !== undefined && result.paused !== undefined) {
        resolve(result);
      } else {
        reject(new Error(result?.error ?? 'disney-playback-unconfirmed'));
      }
    };
    const onMessage = (event: MessageEvent<unknown>): void => {
      if (event.source !== win || event.origin !== origin || !isRecord(event.data) ||
          event.data.channel !== DISNEY_COMPANION_PLAYBACK_CHANNEL ||
          event.data.contentIdentity !== contentIdentity) return;
      const result = parseCompanionPortMessage(event.data.payload);
      if (result?.type === 'content-command-ack' && result.cmdId === requestId) finish(result);
    };
    const timer = setTimeout(finish, DISNEY_COMPANION_TIMEOUT_MS);
    win.addEventListener('message', onMessage);
    try {
      win.postMessage({
        channel: DISNEY_COMPANION_PLAYBACK_CHANNEL,
        contentIdentity,
        payload: { ...command, cmdId: requestId },
      }, origin);
    } catch {
      finish();
    }
  });
}

const MIN_PIP_ASPECT_RATIO = 0.25;
const MAX_PIP_ASPECT_RATIO = 4.0;

export function isElementInPictureInPicture(
  video: CompanionPictureInPictureVideo,
  doc?: CompanionPictureInPictureDocument,
): boolean {
  // Check both shadow root (e.g. Disney+ Shadow DOM player) and document.
  const root = video.getRootNode?.() as
    | { readonly pictureInPictureElement?: unknown }
    | undefined;
  if (root?.pictureInPictureElement === video) return true;
  const targetDoc =
    doc ?? (typeof document !== 'undefined' ? document : undefined);
  return targetDoc?.pictureInPictureElement === video;
}

export function readVideoPipState(
  video: CompanionPictureInPictureVideo,
  doc?: CompanionPictureInPictureDocument,
): PipState {
  const active = isElementInPictureInPicture(video, doc);
  const width = video.videoWidth;
  const height = video.videoHeight;
  if (
    typeof width === 'number' &&
    typeof height === 'number' &&
    Number.isFinite(width) &&
    Number.isFinite(height) &&
    width > 0 &&
    height > 0
  ) {
    return {
      active,
      aspectRatio: clampPipAspectRatio(width / height),
    };
  }
  return { active };
}

export async function toggleNativePictureInPicture(
  video: CompanionPictureInPictureVideo,
  doc?: CompanionPictureInPictureDocument,
): Promise<boolean> {
  const targetDoc =
    doc ?? (typeof document !== 'undefined' ? document : undefined);
  if (targetDoc === undefined) return false;

  try {
    if (isElementInPictureInPicture(video, targetDoc)) {
      if (typeof targetDoc.exitPictureInPicture === 'function') {
        await targetDoc.exitPictureInPicture();
      }
      return false;
    }
    if (
      targetDoc.pictureInPictureEnabled &&
      typeof video.requestPictureInPicture === 'function'
    ) {
      if (video.disablePictureInPicture) {
        video.disablePictureInPicture = false;
      }
      await video.requestPictureInPicture();
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function requestNetflixCadmiumSeek(
  timeMs: number,
  win?: CompanionWindowLike,
  timeoutMs = DEFAULT_NETFLIX_SEEK_TIMEOUT_MS,
): Promise<boolean> {
  if (!Number.isFinite(timeMs) || timeMs < 0) {
    return Promise.resolve(false);
  }
  const targetWin: CompanionWindowLike | undefined =
    win ?? (typeof window !== 'undefined' ? window : undefined);
  if (targetWin === undefined) {
    return Promise.resolve(false);
  }

  const requestId =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `nf-seek-${Date.now()}-${++fallbackSeekSequence}`;

  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (handled: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      targetWin.removeEventListener('message', onMessage);
      resolve(handled);
    };

    const onMessage = (event: MessageEvent<unknown>): void => {
      if (event.source !== targetWin || !isRecord(event.data)) return;
      if (
        event.data.channel !== NETFLIX_COMPANION_SEEK_CHANNEL ||
        event.data.version !== 1 ||
        event.data.type !== 'seek-ack' ||
        event.data.requestId !== requestId ||
        typeof event.data.handled !== 'boolean'
      ) {
        return;
      }
      finish(event.data.handled);
    };

    const timer = setTimeout(() => {
      finish(false);
    }, Math.max(0, timeoutMs));

    targetWin.addEventListener('message', onMessage);
    try {
      targetWin.postMessage(
        {
          channel: NETFLIX_COMPANION_SEEK_CHANNEL,
          version: 1,
          type: 'seek',
          requestId,
          timeMs: Math.round(timeMs),
        },
        targetWin.location.origin,
      );
    } catch {
      finish(false);
    }
  });
}

export function readCompanionTitle(
  siteId: SiteId,
  doc: Pick<Document, 'title'> & {
    querySelector?(selector: string): { textContent: string | null } | null;
  } | undefined = typeof document === 'undefined' ? undefined : document,
): string {
  const raw = (doc?.title ?? '').trim();
  if (siteId === 'netflix' && (raw === '' || /^netflix$/i.test(raw))) {
    const watchTitle = doc?.querySelector?.('[data-uia="video-title"]')
      ?.textContent?.replace(/\s+/g, ' ').trim();
    if (watchTitle) return watchTitle;
  }
  if (raw.length === 0) return '';

  const stripped = stripSiteTitleSuffix(siteId, raw).trim();
  return stripped.length > 0 ? stripped : raw;
}

export function resolveCompanionEpisodeKey(
  siteId: SiteId,
  contentIdentity: string | undefined,
  href: string,
): string {
  const trimmedIdentity = contentIdentity?.trim();
  if (trimmedIdentity !== undefined && trimmedIdentity.length > 0) {
    return trimmedIdentity;
  }
  if (siteId === 'youtube') {
    const videoId = youtubeVideoIdFromUrl(href);
    if (videoId !== undefined) return videoId;
  }
  try {
    const url = new URL(href);
    return `${siteId}:${url.pathname}${url.search}`;
  } catch {
    return `${siteId}:${href}`;
  }
}

function stripSiteTitleSuffix(siteId: SiteId, title: string): string {
  switch (siteId) {
    case 'youtube':
      return title.replace(/\s+-\s+YouTube$/i, '');
    case 'netflix':
      return title.replace(/\s+\|\s+Netflix$/i, '');
    case 'max':
      return title.replace(/\s+\|\s+Max$/i, '');
    case 'disneyplus':
      return title.replace(/\s+\|\s+Disney\+$/i, '');
    case 'primevideo':
      return title.replace(/\s+-\s+Prime Video$/i, '');
    default: {
      const exhaustive: never = siteId;
      return exhaustive;
    }
  }
}

function clampSeekTargetMs(targetMs: number, durationSec: number): number {
  const safeTarget = Number.isFinite(targetMs) ? targetMs : 0;
  const maxMs =
    Number.isFinite(durationSec) && durationSec > 0
      ? durationSec * 1_000
      : Number.POSITIVE_INFINITY;
  return Math.min(Math.max(0, safeTarget), maxMs);
}

function normalizeNonNegativeMs(value: number): number {
  return Number.isFinite(value) && value >= 0 ? value : 0;
}

function normalizePlaybackRate(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 1;
}

function clampPipAspectRatio(ratio: number): number {
  return Math.min(MAX_PIP_ASPECT_RATIO, Math.max(MIN_PIP_ASPECT_RATIO, ratio));
}

function normalizePipState(pip: PipState | undefined): PipState | undefined {
  if (pip === undefined) return undefined;
  const active = Boolean(pip.active);
  if (
    pip.aspectRatio !== undefined &&
    Number.isFinite(pip.aspectRatio) &&
    pip.aspectRatio > 0
  ) {
    return {
      active,
      aspectRatio: clampPipAspectRatio(pip.aspectRatio),
    };
  }
  return { active };
}

function arePipStatesEqual(
  left: PipState | undefined,
  right: PipState | undefined,
): boolean {
  if (left === undefined && right === undefined) return true;
  if (left === undefined || right === undefined) return false;
  return left.active === right.active && left.aspectRatio === right.aspectRatio;
}

function areSnapshotsEqual(
  left: ContentSnapshotPortMessage,
  right: ContentSnapshotPortMessage,
): boolean {
  if (
    left.siteId !== right.siteId ||
    left.title !== right.title ||
    left.episodeKey !== right.episodeKey ||
    left.topLang !== right.topLang ||
    left.bottomLang !== right.bottomLang ||
    left.generation.contentGeneration !== right.generation.contentGeneration ||
    left.generation.selectionGeneration !== right.generation.selectionGeneration ||
    left.lines.length !== right.lines.length
  ) {
    return false;
  }
  for (let i = 0; i < left.lines.length; i += 1) {
    const a = left.lines[i];
    const b = right.lines[i];
    if (
      a.id !== b.id ||
      a.startMs !== b.startMs ||
      a.endMs !== b.endMs ||
      a.topText !== b.topText ||
      a.bottomText !== b.bottomText ||
      a.machineTranslated !== b.machineTranslated
    ) {
      return false;
    }
  }
  return true;
}

function createDefaultPortConnector():
  | (() => CompanionContentPortLike)
  | undefined {
  const root: unknown = globalThis;
  if (!isRecord(root)) return undefined;
  const chromeValue = root.chrome;
  if (!isRecord(chromeValue)) return undefined;
  const runtime = chromeValue.runtime;
  if (!isRecord(runtime) || typeof runtime.connect !== 'function') {
    return undefined;
  }
  const connectFn = runtime.connect;
  return () => {
    const port: unknown = Reflect.apply(connectFn, runtime, [
      { name: COMPANION_PORT_NAME },
    ]);
    if (!isContentPortLike(port)) {
      throw new Error('chrome.runtime.connect did not return a valid Port');
    }
    return port;
  };
}

function isContentPortLike(value: unknown): value is CompanionContentPortLike {
  if (!isRecord(value)) return false;
  return (
    typeof value.postMessage === 'function' &&
    typeof value.disconnect === 'function' &&
    isEventTargetLike(value.onMessage) &&
    isEventTargetLike(value.onDisconnect)
  );
}

function isEventTargetLike(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.addListener === 'function' &&
    typeof value.removeListener === 'function'
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
