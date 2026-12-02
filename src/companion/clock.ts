import {
  compareCompanionGeneration,
  type CompanionGeneration,
  type PlaybackTickMessage,
} from './protocol';

export const CLOCK_DEADBAND_MS = 40;
export const CLOCK_SNAP_THRESHOLD_MS = 250;
export const CLOCK_SMOOTH_DURATION_MS = 160;
export const CLOCK_MAX_TRANSIT_MS = 500;

export interface PlaybackClockState {
  readonly tabId: number;
  readonly generation: CompanionGeneration;
  readonly anchorTimeMs: number;
  readonly anchorPerfMs: number;
  readonly paused: boolean;
  readonly playbackRate: number;
  readonly blendOffsetMs: number;
  readonly blendStartPerfMs: number;
  readonly blendDurationMs: number;
}

export function reconcileClockTick(
  previous: PlaybackClockState | undefined,
  tick: PlaybackTickMessage,
  nowPerfMs: number,
  nowEpochMs?: number,
): PlaybackClockState {
  const transitMs =
    nowEpochMs !== undefined && Number.isFinite(nowEpochMs) && !tick.paused
      ? Math.min(CLOCK_MAX_TRANSIT_MS, Math.max(0, nowEpochMs - tick.sentAtEpochMs))
      : 0;
  const targetTimeMs = Math.max(0, tick.timeMs + transitMs * tick.playbackRate);

  const shouldSnap =
    previous === undefined ||
    previous.tabId !== tick.tabId ||
    compareCompanionGeneration(tick.generation, previous.generation) !== 0 ||
    previous.paused !== tick.paused ||
    previous.playbackRate !== tick.playbackRate;

  if (shouldSnap) {
    return createSnappedClock(tick, targetTimeMs, nowPerfMs);
  }

  const currentEstimate = estimatePlaybackTimeMs(previous, nowPerfMs);
  const deltaMs = targetTimeMs - currentEstimate;
  const absDeltaMs = Math.abs(deltaMs);

  if (absDeltaMs >= CLOCK_SNAP_THRESHOLD_MS) {
    return createSnappedClock(tick, targetTimeMs, nowPerfMs);
  }

  if (absDeltaMs <= CLOCK_DEADBAND_MS) {
    return previous;
  }

  if (tick.paused) {
    return createSnappedClock(tick, targetTimeMs, nowPerfMs);
  }

  const blendOffsetMs = currentEstimate - targetTimeMs;
  const blendDurationMs = blendOffsetMs > 0
    ? Math.max(
        CLOCK_SMOOTH_DURATION_MS,
        Math.ceil(blendOffsetMs / (tick.playbackRate * 0.5)),
      )
    : CLOCK_SMOOTH_DURATION_MS;

  return {
    tabId: tick.tabId,
    generation: tick.generation,
    anchorTimeMs: targetTimeMs,
    anchorPerfMs: nowPerfMs,
    paused: tick.paused,
    playbackRate: tick.playbackRate,
    blendOffsetMs,
    blendStartPerfMs: nowPerfMs,
    blendDurationMs,
  };
}

export function estimatePlaybackTimeMs(
  state: PlaybackClockState | undefined,
  nowPerfMs: number,
): number {
  if (state === undefined) return 0;

  const elapsedMs = Math.max(0, nowPerfMs - state.anchorPerfMs);
  const baseTimeMs = state.paused
    ? state.anchorTimeMs
    : state.anchorTimeMs + elapsedMs * state.playbackRate;

  if (state.blendDurationMs <= 0 || state.blendOffsetMs === 0) {
    return Math.max(0, baseTimeMs);
  }

  const blendElapsedMs = Math.max(0, nowPerfMs - state.blendStartPerfMs);
  const progress = Math.min(1, blendElapsedMs / state.blendDurationMs);
  const remainingOffsetMs = state.blendOffsetMs * (1 - progress);
  return Math.max(0, baseTimeMs + remainingOffsetMs);
}

function createSnappedClock(
  tick: PlaybackTickMessage,
  targetTimeMs: number,
  nowPerfMs: number,
): PlaybackClockState {
  return {
    tabId: tick.tabId,
    generation: tick.generation,
    anchorTimeMs: targetTimeMs,
    anchorPerfMs: nowPerfMs,
    paused: tick.paused,
    playbackRate: tick.playbackRate,
    blendOffsetMs: 0,
    blendStartPerfMs: nowPerfMs,
    blendDurationMs: 0,
  };
}
