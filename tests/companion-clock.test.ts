import { describe, expect, it } from 'vitest';

import {
  CLOCK_DEADBAND_MS,
  CLOCK_MAX_TRANSIT_MS,
  CLOCK_SMOOTH_DURATION_MS,
  CLOCK_SNAP_THRESHOLD_MS,
  estimatePlaybackTimeMs,
  reconcileClockTick,
} from '../src/companion/clock';
import type {
  CompanionGeneration,
  PlaybackTickMessage,
} from '../src/companion/protocol';

const baseGen: CompanionGeneration = {
  contentGeneration: 1,
  selectionGeneration: 0,
  clockGeneration: 1,
};

function makeTick(
  overrides: Partial<PlaybackTickMessage> = {},
): PlaybackTickMessage {
  return {
    version: 1,
    type: 'playback-tick',
    tabId: 10,
    generation: baseGen,
    timeMs: 10_000,
    paused: false,
    playbackRate: 1,
    sentAtEpochMs: 1_700_000_000_000,
    ...overrides,
  };
}

describe('companion local clock interpolator', () => {
  it('interpolates steady-state playback at 1x and 1.5x and returns 0 when uninitialized', () => {
    expect(estimatePlaybackTimeMs(undefined, 5_000)).toBe(0);

    const state1x = reconcileClockTick(undefined, makeTick({ timeMs: 10_000 }), 1_000);
    expect(estimatePlaybackTimeMs(state1x, 1_000)).toBe(10_000);
    expect(estimatePlaybackTimeMs(state1x, 1_250)).toBe(10_250);

    const state15x = reconcileClockTick(
      state1x,
      makeTick({ timeMs: 20_000, playbackRate: 1.5 }),
      2_000,
    );
    expect(estimatePlaybackTimeMs(state15x, 2_000)).toBe(20_000);
    expect(estimatePlaybackTimeMs(state15x, 2_200)).toBe(20_300);
  });

  it('keeps the previous anchor unchanged inside the 40ms deadband', () => {
    const initial = reconcileClockTick(undefined, makeTick({ timeMs: 10_000 }), 1_000);

    const withinPositive = reconcileClockTick(
      initial,
      makeTick({ timeMs: 10_250 + CLOCK_DEADBAND_MS }),
      1_250,
    );
    expect(withinPositive).toBe(initial);

    const withinNegative = reconcileClockTick(
      initial,
      makeTick({ timeMs: 10_250 - CLOCK_DEADBAND_MS }),
      1_250,
    );
    expect(withinNegative).toBe(initial);
  });

  it('smoothly blends 80ms positive and negative drift without jumping and converges within 160ms', () => {
    const initial = reconcileClockTick(undefined, makeTick({ timeMs: 10_000 }), 1_000);

    const forwardDrift = reconcileClockTick(
      initial,
      makeTick({ timeMs: 10_330 }),
      1_250,
    );
    expect(estimatePlaybackTimeMs(forwardDrift, 1_250)).toBe(10_250);
    expect(estimatePlaybackTimeMs(forwardDrift, 1_330)).toBe(10_370);
    expect(
      estimatePlaybackTimeMs(forwardDrift, 1_250 + CLOCK_SMOOTH_DURATION_MS),
    ).toBe(10_330 + CLOCK_SMOOTH_DURATION_MS);

    const backwardDrift = reconcileClockTick(
      initial,
      makeTick({ timeMs: 10_170 }),
      1_250,
    );
    expect(estimatePlaybackTimeMs(backwardDrift, 1_250)).toBe(10_250);
    expect(estimatePlaybackTimeMs(backwardDrift, 1_330)).toBe(10_290);
    expect(
      estimatePlaybackTimeMs(backwardDrift, 1_250 + CLOCK_SMOOTH_DURATION_MS),
    ).toBe(10_170 + CLOCK_SMOOTH_DURATION_MS);
  });

  it('keeps forward playback monotonic when correcting a negative 200ms drift at 1x', () => {
    const initial = reconcileClockTick(undefined, makeTick(), 1_000);
    const corrected = reconcileClockTick(initial, makeTick({ timeMs: 10_050 }), 1_250);

    let previous = estimatePlaybackTimeMs(corrected, 1_250);
    expect(previous).toBe(10_250);
    for (let elapsed = 1; elapsed <= 400; elapsed += 1) {
      const estimate = estimatePlaybackTimeMs(corrected, 1_250 + elapsed);
      expect(estimate).toBeGreaterThanOrEqual(previous + 0.5);
      previous = estimate;
    }
    expect(previous).toBe(10_450);
    expect(estimatePlaybackTimeMs(corrected, 1_750)).toBe(10_550);
  });

  it('snaps immediately on seeks >= 250ms, generation bumps, tab switches, and pause transitions', () => {
    const initial = reconcileClockTick(undefined, makeTick({ timeMs: 10_000 }), 1_000);

    const seekForward = reconcileClockTick(
      initial,
      makeTick({ timeMs: 10_250 + CLOCK_SNAP_THRESHOLD_MS }),
      1_250,
    );
    expect(estimatePlaybackTimeMs(seekForward, 1_250)).toBe(10_500);

    const seekBackward = reconcileClockTick(
      initial,
      makeTick({ timeMs: 9_000 }),
      1_250,
    );
    expect(estimatePlaybackTimeMs(seekBackward, 1_250)).toBe(9_000);

    const bumpedGen = reconcileClockTick(
      initial,
      makeTick({
        timeMs: 10_310,
        generation: { ...baseGen, clockGeneration: 2 },
      }),
      1_250,
    );
    expect(estimatePlaybackTimeMs(bumpedGen, 1_250)).toBe(10_310);

    const switchedTab = reconcileClockTick(
      initial,
      makeTick({ tabId: 99, timeMs: 10_310 }),
      1_250,
    );
    expect(estimatePlaybackTimeMs(switchedTab, 1_250)).toBe(10_310);

    const paused = reconcileClockTick(
      initial,
      makeTick({ timeMs: 10_300, paused: true }),
      1_250,
    );
    expect(estimatePlaybackTimeMs(paused, 1_250)).toBe(10_300);
    expect(estimatePlaybackTimeMs(paused, 5_000)).toBe(10_300);

    const resumed = reconcileClockTick(
      paused,
      makeTick({ timeMs: 10_320, paused: false }),
      5_000,
    );
    expect(estimatePlaybackTimeMs(resumed, 5_000)).toBe(10_320);
    expect(estimatePlaybackTimeMs(resumed, 5_100)).toBe(10_420);
  });

  it('compensates one-way transit delay clamped to [0, 500]ms when playing and skips it when paused', () => {
    const sentAt = 1_700_000_000_000;

    const normal = reconcileClockTick(
      undefined,
      makeTick({ timeMs: 10_000, playbackRate: 1.5, sentAtEpochMs: sentAt }),
      1_000,
      sentAt + 100,
    );
    expect(estimatePlaybackTimeMs(normal, 1_000)).toBe(10_150);

    const clampedHigh = reconcileClockTick(
      undefined,
      makeTick({ timeMs: 10_000, playbackRate: 1, sentAtEpochMs: sentAt }),
      1_000,
      sentAt + 2_000,
    );
    expect(estimatePlaybackTimeMs(clampedHigh, 1_000)).toBe(
      10_000 + CLOCK_MAX_TRANSIT_MS,
    );

    const clampedLow = reconcileClockTick(
      undefined,
      makeTick({ timeMs: 10_000, playbackRate: 1, sentAtEpochMs: sentAt }),
      1_000,
      sentAt - 300,
    );
    expect(estimatePlaybackTimeMs(clampedLow, 1_000)).toBe(10_000);

    const pausedWithTransit = reconcileClockTick(
      undefined,
      makeTick({ timeMs: 10_000, paused: true, sentAtEpochMs: sentAt }),
      1_000,
      sentAt + 250,
    );
    expect(estimatePlaybackTimeMs(pausedWithTransit, 1_000)).toBe(10_000);
  });
});
