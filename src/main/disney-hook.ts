import { readDisneyContentIdentity } from '../adapters/disney-location';
import {
  COMPANION_PROTOCOL_VERSION,
  DISNEY_COMPANION_PLAYBACK_CHANNEL,
  DISNEY_COMPANION_TIMEOUT_MS,
  parseCompanionPortMessage,
  type ContentCommandAction,
} from '../companion/protocol';
import {
  disneyManifestMessage,
  disneyTimelineMessage,
  isDisneyManifestUrl,
  postDuetSubMessage,
} from '../core/messages';

const MAX_MANIFEST_LENGTH = 2_000_000;
const TIMELINE_POLL_MS = 250;
const PLAYBACK_POLL_MS = 50;
const SEEK_TOLERANCE_MS = 500;
const xhrUrls = new WeakMap<XMLHttpRequest, string>();
let timelineTimer: number | undefined;

interface DisneyMediaPlayer {
  timeline?: { info?: {
    playheadPositionMs?: unknown;
    seekableStartMs?: unknown;
    seekableEndMs?: unknown;
  } };
  playbackStatus?: { paused?: boolean; playing?: boolean; buffering?: boolean };
  seek?(timeMs: number): void;
  play?(): Promise<void> | void;
  pause?(): Promise<void> | void;
}

export function startDisneyMainHook(): void {
  patchFetch();
  patchXmlHttpRequest();
  startTimelineObservation();
  window.addEventListener?.('message', (event) => {
    void handleDisneyPlaybackMessage(event);
  });
}

export function readDisneyTimelinePositionMs(
  root: { querySelector(selector: string): unknown } = document,
): number | undefined {
  return readProgramTime(readDisneyPlayer(root)?.timeline?.info?.playheadPositionMs);
}

function readDisneyPlayer(
  root: { querySelector(selector: string): unknown } = document,
): DisneyMediaPlayer | undefined {
  const element = root.querySelector('disney-web-player') as
    { mediaPlayer?: DisneyMediaPlayer } | null;
  return element?.mediaPlayer;
}

function readProgramTime(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) &&
    value >= 0 && value <= 86_400_000 ? value : undefined;
}

async function handleDisneyPlaybackMessage(event: MessageEvent<unknown>): Promise<void> {
  if (event.source !== window || event.origin !== window.location.origin ||
      typeof event.data !== 'object' || event.data === null) return;
  const message = event.data as Record<string, unknown>;
  if (message.channel !== DISNEY_COMPANION_PLAYBACK_CHANNEL) return;
  const contentIdentity = readDisneyContentIdentity(window.location.href);
  if (contentIdentity === undefined || contentIdentity !== message.contentIdentity) return;
  const command = parseCompanionPortMessage(message.payload);
  if (command?.type !== 'content-command') return;

  const player = readDisneyPlayer();
  const ownsPlayer = () => readDisneyContentIdentity(window.location.href) === contentIdentity &&
    readDisneyPlayer() === player;
  let result;
  try {
    if (player !== undefined) result = await controlDisneyPlayback(player, command, ownsPlayer);
  } catch {
    // A failed native control must not be retried against the segment clock.
  }
  if (result !== undefined) {
    postDuetSubMessage(disneyTimelineMessage(result.appliedTimeMs, contentIdentity));
  }
  window.postMessage({
    channel: DISNEY_COMPANION_PLAYBACK_CHANNEL,
    contentIdentity,
    payload: {
      version: COMPANION_PROTOCOL_VERSION,
      type: 'content-command-ack',
      cmdId: command.cmdId,
      handledAtEpochMs: Date.now(),
      ...(result === undefined
        ? { ok: false, error: 'disney-playback-unconfirmed' }
        : { ok: true, ...result }),
    },
  }, event.origin);
}

async function controlDisneyPlayback(
  player: DisneyMediaPlayer,
  command: ContentCommandAction,
  ownsPlayer: () => boolean,
): Promise<{ appliedTimeMs: number; paused: boolean } | undefined> {
  const deadline = Date.now() + DISNEY_COMPANION_TIMEOUT_MS - 200;
  const info = player.timeline?.info;
  const timeMs = readProgramTime(info?.playheadPositionMs);
  const paused = player.playbackStatus?.paused === true;
  if (timeMs === undefined || (!paused && player.playbackStatus?.playing !== true)) return;

  let targetMs: number | undefined;
  let expectedPaused: boolean | undefined;
  if (command.action === 'toggle-play') {
    const toggle = paused ? player.play : player.pause;
    if (typeof toggle !== 'function') return;
    expectedPaused = !paused;
    await toggle.call(player);
  } else if (command.action === 'seek-relative' || command.action === 'seek-to') {
    if (typeof player.seek !== 'function') return;
    const start = readProgramTime(info?.seekableStartMs) ?? 0;
    const end = readProgramTime(info?.seekableEndMs) ?? 86_400_000;
    const requested = command.action === 'seek-relative' ? timeMs + command.deltaMs : command.timeMs;
    targetMs = Math.round(Math.min(Math.max(start, requested), end));
    player.seek(targetMs);
  } else {
    return;
  }

  while (ownsPlayer() && Date.now() < deadline) {
    const status = player.playbackStatus;
    const appliedTimeMs = readProgramTime(player.timeline?.info?.playheadPositionMs);
    const isPaused = status?.paused === true;
    if ((isPaused || status?.playing === true) && status?.buffering !== true &&
        appliedTimeMs !== undefined &&
        (expectedPaused === undefined || isPaused === expectedPaused) &&
        (targetMs === undefined || Math.abs(appliedTimeMs - targetMs) <= SEEK_TOLERANCE_MS)) {
      return { appliedTimeMs: Math.round(appliedTimeMs), paused: isPaused };
    }
    await new Promise<void>((resolve) => setTimeout(resolve, PLAYBACK_POLL_MS));
  }
}

function startTimelineObservation(): void {
  if (timelineTimer !== undefined || typeof window.setInterval !== 'function') {
    return;
  }
  const forward = () => {
    const contentIdentity = readDisneyContentIdentity(window.location.href);
    const timeMs = readDisneyTimelinePositionMs();
    if (contentIdentity === undefined || timeMs === undefined) return;
    postDuetSubMessage(disneyTimelineMessage(timeMs, contentIdentity));
  };
  forward();
  timelineTimer = window.setInterval(forward, TIMELINE_POLL_MS);
  if (typeof window.addEventListener === 'function') {
    window.addEventListener(
      'pagehide',
      () => {
        if (timelineTimer !== undefined) window.clearInterval(timelineTimer);
        timelineTimer = undefined;
      },
      { once: true },
    );
  }
}

function patchFetch(): void {
  const originalFetch = window.fetch;
  window.fetch = function duetSubDisneyFetch(
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> {
    const result = originalFetch.call(this, input, init);
    const requestedUrl = requestUrl(input);
    void result.then(
      (response) => {
        const url = requestedUrl !== undefined && isDisneyManifestUrl(requestedUrl)
          ? requestedUrl
          : response.url;
        if (isDisneyManifestUrl(url)) void observeFetchResponse(response, url);
      },
      () => undefined,
    );
    return result;
  };
}

function patchXmlHttpRequest(): void {
  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function duetSubDisneyOpen(
    method: string,
    url: string | URL,
    async?: boolean,
    username?: string | null,
    password?: string | null,
  ): void {
    const resolved = resolveUrl(String(url));
    if (resolved !== undefined && isDisneyManifestUrl(resolved)) {
      xhrUrls.set(this, resolved);
    } else {
      xhrUrls.delete(this);
    }
    originalOpen.call(this, method, url, async ?? true, username, password);
  };

  XMLHttpRequest.prototype.send = function duetSubDisneySend(
    body?: Document | XMLHttpRequestBodyInit | null,
  ): void {
    const url = xhrUrls.get(this);
    if (url !== undefined) {
      this.addEventListener('load', () => observeXhrResponse(this, url), {
        once: true,
      });
    }
    originalSend.call(this, body);
  };
}

async function observeFetchResponse(
  response: Response,
  requestedUrl: string,
): Promise<void> {
  try {
    if (!response.ok) return;
    const responseUrl = isDisneyManifestUrl(response.url)
      ? response.url
      : requestedUrl;
    forwardMasterManifest(responseUrl, await response.clone().text());
  } catch {
    // Observation must never affect the page's original response.
  }
}

function observeXhrResponse(xhr: XMLHttpRequest, requestedUrl: string): void {
  try {
    if (xhr.status < 200 || xhr.status >= 300) return;
    const responseUrl = isDisneyManifestUrl(xhr.responseURL)
      ? xhr.responseURL
      : requestedUrl;
    if (typeof xhr.responseText === 'string') {
      forwardMasterManifest(responseUrl, xhr.responseText);
    }
  } catch {
    // Observation must never affect the page's original response.
  }
}

function forwardMasterManifest(url: string, raw: string): void {
  if (
    raw.length === 0 ||
    raw.length > MAX_MANIFEST_LENGTH ||
    !raw.replace(/^\uFEFF/, '').startsWith('#EXTM3U') ||
    !raw.includes('#EXT-X-MEDIA:TYPE=SUBTITLES')
  ) {
    return;
  }
  const contentIdentity = readDisneyContentIdentity(window.location.href);
  if (contentIdentity === undefined) return;
  postDuetSubMessage(
    disneyManifestMessage(
      crypto.randomUUID(),
      url,
      raw,
      contentIdentity,
    ),
  );
}

function requestUrl(input: RequestInfo | URL): string | undefined {
  return input instanceof Request
    ? resolveUrl(input.url)
    : resolveUrl(String(input));
}

function resolveUrl(value: string): string | undefined {
  try {
    return new URL(value, window.location.href).href;
  } catch {
    return undefined;
  }
}
