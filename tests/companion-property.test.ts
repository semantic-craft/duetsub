import assert from 'node:assert/strict';
import { describe, it } from 'vitest';

import type { Cue } from '../src/core/contracts';
import {
  INITIAL_ARBITRATOR_STATE,
  reduceArbitrator,
  selectTabListMessage,
  type ArbitratorEvent,
  type ArbitratorState,
} from '../src/companion/arbitrator';
import {
  CLOCK_DEADBAND_MS,
  CLOCK_MAX_TRANSIT_MS,
  CLOCK_SMOOTH_DURATION_MS,
  CLOCK_SNAP_THRESHOLD_MS,
  estimatePlaybackTimeMs,
  reconcileClockTick,
  type PlaybackClockState,
} from '../src/companion/clock';
import {
  locateLyricsCursor,
  pairBilingualTimeline,
  type LyricsCursor,
  type PairBilingualOptions,
} from '../src/companion/pairing';
import {
  COMPANION_PROTOCOL_VERSION,
  COMPANION_SITE_IDS,
  compareCompanionGeneration,
  isStaleGeneration,
  parseCompanionPortMessage,
  parseCompanionWireMessage,
  toCompanionGeneration,
  type CommandAckMessage,
  type CompanionGeneration,
  type CompanionPortMessage,
  type CompanionWireMessage,
  type PairedSubtitleLine,
  type PlaybackTickMessage,
  type SessionSnapshotMessage,
  type TabSummary,
} from '../src/companion/protocol';

function seeded(seed: number) {
  let state = seed >>> 0;
  return (min: number, max: number): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return min + Math.floor((state / 0x100000000) * (max - min + 1));
  };
}

type RandomInt = ReturnType<typeof seeded>;

function shuffle<T>(items: readonly T[], random: RandomInt): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = random(0, i);
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function fragments(text: string): string[] {
  return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

function referenceNormalize(input: readonly Cue[]): Cue[] {
  const sorted = input
    .filter((cue) => Number.isFinite(cue.start) && Number.isFinite(cue.end)
      && cue.start >= 0 && cue.end > cue.start && cue.text.trim() !== '')
    .map((cue) => ({ ...cue, text: cue.text.trim() }))
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const groups: Cue[] = [];
  for (const cue of sorted) {
    const match = groups.findLast((group) =>
      Math.abs(cue.start - group.start) <= 50 && Math.abs(cue.end - group.end) <= 50,
    );
    if (match === undefined) {
      groups.push(cue);
    } else {
      const lines = fragments(match.text);
      for (const line of fragments(cue.text)) {
        if (!lines.includes(line)) lines.push(line);
      }
      match.text = lines.join('\n');
      match.end = Math.max(match.end, cue.end);
    }
  }
  return groups.sort((a, b) => a.start - b.start || a.end - b.end);
}

function intersection(a: Cue, b: Cue): number {
  return Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
}

function exhaustiveBest(source: Cue, candidates: readonly Cue[]): number {
  const ranked = candidates.map((candidate, index) => ({
    index,
    overlap: intersection(source, candidate),
    length: candidate.end - candidate.start,
    midpointDelta: Math.abs(source.start + source.end - candidate.start - candidate.end),
  })).filter(({ overlap, length }) =>
    overlap > 0 && overlap >= Math.min(150, Math.min(source.end - source.start, length) / 4),
  );
  ranked.sort((a, b) => b.overlap - a.overlap
    || b.overlap / b.length - a.overlap / a.length
    || a.midpointDelta - b.midpointDelta || a.index - b.index);
  return ranked[0]?.index ?? -1;
}

function referencePair(
  topInput: readonly Cue[],
  bottomInput: readonly Cue[],
  options: PairBilingualOptions,
): PairedSubtitleLine[] {
  const top = referenceNormalize(topInput);
  const bottom = referenceNormalize(bottomInput);
  const topMatches = top.map((cue) => exhaustiveBest(cue, bottom));
  const bottomMatches = bottom.map((cue) => exhaustiveBest(cue, top));
  const usedTop = new Set<number>();
  const usedBottom = new Set<number>();
  type Draft = Omit<PairedSubtitleLine, 'id' | 'machineTranslated'>;
  const drafts: Draft[] = [];

  for (const [bi, bc] of bottom.entries()) {
    const runs: number[][] = [];
    for (const [ti, tc] of top.entries()) {
      if (topMatches[ti] !== bi || intersection(tc, bc) < (tc.end - tc.start) / 2) continue;
      const previous = runs[runs.length - 1];
      if (previous !== undefined && previous[previous.length - 1] === ti - 1) {
        previous.push(ti);
      } else {
        runs.push([ti]);
      }
    }
    const run = runs.filter((indices) => indices.length >= 2 && indices.length <= 4)
      .map((indices) => ({
        indices,
        score: indices.reduce((sum, ti) => sum + intersection(top[ti], bc), 0),
      }))
      .sort((a, b) => b.score - a.score)[0]?.indices;
    if (run === undefined) continue;
    run.forEach((ti) => usedTop.add(ti));
    usedBottom.add(bi);
    drafts.push({
      startMs: Math.min(top[run[0]].start, bc.start),
      endMs: Math.max(bc.end, ...run.map((ti) => top[ti].end)),
      topText: run.map((ti) => top[ti].text).join('\n'),
      bottomText: bc.text,
    });
  }

  for (const [ti, tc] of top.entries()) {
    if (usedTop.has(ti)) continue;
    const matches = bottom.filter((_, bi) => {
      if (usedBottom.has(bi) || bottomMatches[bi] !== ti) return false;
      usedBottom.add(bi);
      return true;
    });
    drafts.push({
      startMs: Math.min(tc.start, ...matches.map((cue) => cue.start)),
      endMs: Math.max(tc.end, ...matches.map((cue) => cue.end)),
      topText: tc.text,
      bottomText: matches.map((cue) => cue.text).join('\n'),
    });
  }

  for (const [bi, bc] of bottom.entries()) {
    if (!usedBottom.has(bi)) {
      drafts.push({ startMs: bc.start, endMs: bc.end, topText: '', bottomText: bc.text });
    }
  }

  return drafts.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs)
    .map((draft, index) => ({
      id: `line-${index}-${draft.startMs}-${draft.endMs}`,
      ...draft,
      machineTranslated: Boolean(
        (options.topMachineTranslated && draft.topText)
          || (options.bottomMachineTranslated && draft.bottomText),
      ),
    }));
}

function bruteCursor(lines: readonly PairedSubtitleLine[], time: number): LyricsCursor {
  if (lines.length === 0) return { activeIndex: -1, anchorIndex: -1, nextIndex: -1 };
  let started = -1;
  let active = -1;
  for (const [index, line] of lines.entries()) {
    if (line.startMs <= time) {
      started = index;
      if (time < line.endMs) active = index;
    }
  }
  const anchorIndex = active >= 0 ? active : Math.max(0, started);
  const next = (active >= 0 ? active : started) + 1;
  return { activeIndex: active, anchorIndex, nextIndex: next < lines.length ? next : -1 };
}

function makeCue(start: number, end: number, text: string, language = 'en'): Cue {
  return { start, end, text, language };
}

function generatedTracks(seed: number, random: RandomInt): [Cue[], Cue[]] {
  const top: Cue[] = [];
  const bottom: Cue[] = [];
  const alphabet = ['[SDH] 🎵', '多言語', 'مرحبا', '👩🏽‍💻', 'Speaker —'];
  const add = (track: Cue[], start: number, end: number, suffix = '') => {
    const side = track === top ? 'T' : 'B';
    const text = ` ${side}${track.length} ${alphabet[random(0, alphabet.length - 1)]}${suffix} `;
    track.push(makeCue(start, end, text, side === 'T' ? 'en' : 'zh-Hans'));
  };

  let start = random(0, 200);
  const segments = random(4, 14);
  for (let i = 0; i < segments; i += 1) {
    const duration = random(600, 2400);
    const end = start + duration;
    switch ((seed + i) % 6) {
      case 0:
        add(top, start, end + 50);
        add(bottom, start, end);
        break;
      case 1:
        add(top, start, end);
        add(top, start + 20, end + 30, '\r\nanother speaker');
        top.push({ ...top[top.length - 1] });
        add(bottom, start + 40, end + 20);
        break;
      case 2:
        add(top, start, end);
        add(bottom, start, start + Math.floor(duration / 2));
        add(bottom, start + Math.floor(duration / 2), end);
        break;
      case 3: {
        const count = random(2, 5);
        for (let j = 0; j < count; j += 1) {
          add(top, start + Math.floor(duration * j / count), start + Math.floor(duration * (j + 1) / count));
        }
        add(bottom, start, end);
        break;
      }
      case 4:
        add(top, start, end + random(0, 5000));
        add(top, start + 100, start + 300);
        add(bottom, start + random(0, 120), end);
        break;
      case 5:
        add(top, start, end);
        add(bottom, start + 100, end + 100);
        add(bottom, Math.max(0, start - 100), end - 100);
        break;
    }
    start = end + random(0, 250);
  }
  for (const track of [top, bottom]) {
    for (let j = 0; j < 5; j += 1) {
      const s = random(0, start);
      add(track, s, s + random(1, 4000), '\nsecond line');
    }
    for (const [s, e] of [[NaN, 100], [0, Infinity], [-10, 100], [10, 10], [20, 10]]) {
      add(track, s, e, 'invalid');
    }
    track.push(makeCue(0, 100, ' \r\n\t '));
  }
  if (seed % 7 === 0) {
    for (const track of [top, bottom]) {
      for (const cue of track) {
        if (Number.isFinite(cue.start) && Number.isFinite(cue.end)
          && cue.start >= 0 && cue.end > cue.start) {
          cue.start += random(0, 3) / 4;
          cue.end += random(0, 3) / 4;
        }
      }
    }
  }
  return [
    seed % 13 === 0 ? [] : shuffle(top, random),
    seed % 17 === 0 ? [] : shuffle(bottom, random),
  ];
}

function verifyPair(
  top: readonly Cue[],
  bottom: readonly Cue[],
  options: PairBilingualOptions,
  random: RandomInt,
  context: string,
): PairedSubtitleLine[] {
  const lines = pairBilingualTimeline(top, bottom, options);
  assert.deepEqual(lines, referencePair(top, bottom, options), context);
  assert.equal(JSON.stringify(pairBilingualTimeline(top, bottom, options)), JSON.stringify(lines), context);
  assert.equal(new Set(lines.map((line) => line.id)).size, lines.length, context);
  for (const [index, line] of lines.entries()) {
    assert.ok(Number.isFinite(line.startMs) && Number.isFinite(line.endMs)
      && line.startMs >= 0 && line.startMs < line.endMs, context);
    assert.ok(line.topText.length > 0 || line.bottomText.length > 0, context);
    const previous = lines[index - 1];
    if (previous !== undefined) {
      assert.ok(previous.startMs < line.startMs
        || (previous.startMs === line.startMs && previous.endMs <= line.endMs), context);
    }
  }
  const tracks: [readonly Cue[], 'topText' | 'bottomText'][] = [[top, 'topText'], [bottom, 'bottomText']];
  for (const [input, field] of tracks) {
    const actual = lines.flatMap((line) => fragments(line[field])).sort();
    assert.deepEqual(actual, referenceNormalize(input).flatMap((cue) => fragments(cue.text)).sort(), context);
    const preserved = new Set(actual);
    for (const cue of input) {
      if (!Number.isFinite(cue.start) || !Number.isFinite(cue.end) || cue.start < 0 || cue.end <= cue.start) continue;
      for (const fragment of fragments(cue.text)) assert.ok(preserved.has(fragment), context);
    }
  }

  const maxEnd = Math.ceil(Math.max(0, ...lines.map((line) => line.endMs)));
  const times = [
    NaN, -Infinity, Infinity,
    ...Array.from({ length: 50 }, () => random(-1000, maxEnd + 1000)),
    ...lines.flatMap(({ startMs, endMs }) => [startMs - 1, startMs, endMs - 1, endMs, (startMs + endMs) / 2]),
  ];
  for (const time of times) {
    assert.deepEqual(locateLyricsCursor(lines, time), bruteCursor(lines, time), `${context} t=${time}`);
  }
  return lines;
}

describe('deterministic companion pairing properties', () => {
  it('matches the exhaustive oracle, preserves texts and cursor semantics on 600 seeds and MT replacements', () => {
    for (let seed = 1; seed <= 600; seed += 1) {
      const random = seeded(seed);
      const [top, bottom] = generatedTracks(seed, random);
      const options = { topMachineTranslated: seed % 2 === 0, bottomMachineTranslated: seed % 3 !== 0 };
      if (seed % 5 === 0) {
        const mtOptions = { ...options, bottomMachineTranslated: true };
        verifyPair(top, [], mtOptions, random, `pair seed=${seed} MT empty`);
        verifyPair(top, bottom.slice(0, Math.ceil(bottom.length / 2)), mtOptions, random, `pair seed=${seed} MT partial`);
        verifyPair(top, bottom, mtOptions, random, `pair seed=${seed} MT full`);
      } else {
        verifyPair(top, bottom, options, random, `pair seed=${seed}`);
      }
      const count = random(5, 40);
      const spacing = random(800, 2400);
      const chainTop = Array.from({ length: count }, (_, i) =>
        makeCue(i * spacing, (i + 1) * spacing + 50, `chain top ${i}`));
      const chainBottom = Array.from({ length: count }, (_, i) =>
        makeCue(i * spacing, (i + 1) * spacing, `chain bottom ${i}`));
      const chain = verifyPair(shuffle(chainTop, random), shuffle(chainBottom, random), {}, random, `chain seed=${seed}`);
      assert.equal(chain.length, count, `chain seed=${seed}`);
      for (const [i, line] of chain.entries()) {
        assert.equal(line.topText, chainTop[i].text);
        assert.equal(line.bottomText, chainBottom[i].text);
        assert.equal(line.endMs - line.startMs, spacing + 50);
      }
    }
  }, 60_000);
});

function movieTracks(): [Cue[], Cue[]] {
  const top = Array.from({ length: 3000 }, (_, i) => {
    const start = i * 2400 + (i * 137 % 101);
    return makeCue(start, start + 1200 + (i * 97 % 1100), `Dialogue ${i} 🎬`);
  });
  const bottom = top.map((cue, i) =>
    makeCue(cue.start + (i * 17 % 41), cue.end + (i * 31 % 61), `对白 ${i} 中文`, 'zh-Hans'));
  return [top, bottom];
}

describe('movie pairing performance', () => {
  it('pairs all 3000 cues on both tracks within the P95 wall-clock budget', () => {
    const [top, bottom] = movieTracks();
    const expected = top.map((cue, i): PairedSubtitleLine => ({
      id: `line-${i}-${cue.start}-${bottom[i].end}`,
      startMs: cue.start,
      endMs: bottom[i].end,
      topText: cue.text,
      bottomText: bottom[i].text,
      machineTranslated: false,
    }));
    const wall: number[] = [];
    const cpu: number[] = [];
    const lowContentionWall: number[] = [];
    const cpuUsage = typeof process.threadCpuUsage === 'function'
      ? process.threadCpuUsage.bind(process)
      : process.cpuUsage.bind(process);
    for (let run = -10; run < 20; run += 1) {
      const cpuStarted = cpuUsage();
      const started = performance.now();
      const lines = pairBilingualTimeline(top, bottom);
      const elapsed = performance.now() - started;
      const used = cpuUsage(cpuStarted);
      assert.deepEqual(lines, expected);
      if (run >= 0) {
        const cpuMs = (used.user + used.system) / 1000;
        wall.push(elapsed);
        cpu.push(cpuMs);
        if (elapsed - cpuMs <= 5) lowContentionWall.push(elapsed);
      }
    }
    const series: [string, number[]][] = [
      ['wall', wall], ['CPU', cpu], ['wall (off-CPU gap <= 5ms)', lowContentionWall],
    ];
    for (const [label, samples] of series) {
      samples.sort((a, b) => a - b);
      const n = samples.length;
      if (n === 0) {
        console.log(`movie pairing ${label}: n=0`);
        continue;
      }
      const p50 = (samples[Math.floor((n - 1) / 2)] + samples[Math.floor(n / 2)]) / 2;
      console.log(`movie pairing ${label}: n=${n} min=${samples[0].toFixed(3)}ms P50=${p50.toFixed(3)}ms P95=${samples[Math.ceil(n * 0.95) - 1].toFixed(3)}ms Max=${samples[n - 1].toFixed(3)}ms`);
    }
    assert.ok(cpu[18] < 15, 'movie pairing CPU P95 must be below 15ms');
    assert.ok(wall[0] < 15, 'at least one complete movie pairing must finish within 15ms wall-clock');
    assert.ok(lowContentionWall.length > 0, 'no low-contention samples; wall-clock verification is inconclusive');
    assert.ok(lowContentionWall[Math.ceil(lowContentionWall.length * 0.95) - 1] < 15,
      'movie pairing wall-clock P95 must be below 15ms without significant scheduler contention');
  }, 60_000);
});

function generationOrder(a: CompanionGeneration, b: CompanionGeneration): number {
  const difference = a.contentGeneration - b.contentGeneration
    || a.selectionGeneration - b.selectionGeneration
    || a.clockGeneration - b.clockGeneration;
  return Math.sign(difference);
}

function randomGeneration(random: RandomInt): CompanionGeneration {
  return {
    contentGeneration: random(0, 12),
    selectionGeneration: random(0, 12),
    clockGeneration: random(0, 12),
  };
}

function advanceGeneration(gen: CompanionGeneration, random: RandomInt): CompanionGeneration {
  switch (random(0, 2)) {
    case 0: return { contentGeneration: gen.contentGeneration + 1, selectionGeneration: 0, clockGeneration: 0 };
    case 1: return { ...gen, selectionGeneration: gen.selectionGeneration + 1, clockGeneration: 0 };
    default: return { ...gen, clockGeneration: gen.clockGeneration + 1 };
  }
}

function snapshot(tabId: number, generation: CompanionGeneration, step: number, random: RandomInt): SessionSnapshotMessage {
  return {
    version: COMPANION_PROTOCOL_VERSION,
    type: 'session-snapshot',
    tabId,
    generation,
    siteId: COMPANION_SITE_IDS[random(0, COMPANION_SITE_IDS.length - 1)],
    title: `Show ${random(0, 9)} 🎬`,
    episodeKey: `ep-${random(0, 9)}`,
    topLang: 'en',
    bottomLang: 'zh-Hans',
    lines: random(0, 1) === 0 ? [] : [{
      id: `line-${step}`, startMs: step, endMs: step + 1000,
      topText: 'Hello 👋', bottomText: '你好 مرحبا', machineTranslated: random(0, 1) === 1,
    }],
  };
}

function tick(tabId: number, generation: CompanionGeneration, random: RandomInt): PlaybackTickMessage {
  return {
    version: COMPANION_PROTOCOL_VERSION,
    type: 'playback-tick',
    tabId,
    generation,
    timeMs: random(0, 7_200_000),
    paused: random(0, 1) === 1,
    playbackRate: random(2, 8) / 4,
    sentAtEpochMs: 1_700_000_000_000 + random(0, 100_000),
  };
}

interface ModelTab extends TabSummary {
  generation: CompanionGeneration;
  lastPlayingSeq: number;
  lastActiveSeq: number;
  lastSeenSeq: number;
  lastTick?: PlaybackTickMessage;
}

function summary(tab: TabSummary): TabSummary {
  return {
    tabId: tab.tabId, siteId: tab.siteId, title: tab.title, episodeKey: tab.episodeKey,
    playing: tab.playing, hasSubtitles: tab.hasSubtitles,
  };
}

function modelActive(tabs: readonly ModelTab[], previous: number | null, pinned: number | null): number | null {
  if (pinned !== null) return pinned;
  const playing = tabs.filter((tab) => tab.playing)
    .sort((a, b) => b.lastPlayingSeq - a.lastPlayingSeq || a.tabId - b.tabId);
  if (playing.length > 0) return playing[0].tabId;
  if (tabs.some((tab) => tab.tabId === previous)) return previous;
  return [...tabs].sort((a, b) => Number(b.hasSubtitles) - Number(a.hasSubtitles)
    || b.lastActiveSeq - a.lastActiveSeq || b.lastSeenSeq - a.lastSeenSeq
    || a.tabId - b.tabId)[0]?.tabId ?? null;
}

describe('arbitrator state machine', () => {
  it('matches an independent model after 5000 interleaved events across 1–8 tabs', () => {
    const coverage = { stale: 0, replay: 0, unknown: 0, backwards: 0, pinned: 0, playing: 0, empty: 0 };
    for (let tabCount = 1; tabCount <= 8; tabCount += 1) {
      const random = seeded(0x91f000 + tabCount);
      let state = INITIAL_ARBITRATOR_STATE;
      let active: number | null = null;
      let pinned: number | null = null;
      let seq = 0;
      const model: ModelTab[] = [];
      const history = new Map<number, (SessionSnapshotMessage | PlaybackTickMessage)[]>();
      for (let step = 0; step < 625; step += 1) {
        const context = `arbitrator seed=${0x91f000 + tabCount} step=${step}`;
        const tabId = random(1, tabCount);
        const existing = model.find((tab) => tab.tabId === tabId);
        const current = existing?.lastTick?.generation ?? existing?.generation ?? randomGeneration(random);
        const genMode = random(0, 4);
        const generation = genMode === 0 ? advanceGeneration(current, random)
          : genMode === 1 ? { contentGeneration: 0, selectionGeneration: 0, clockGeneration: 0 }
            : genMode === 2 ? randomGeneration(random) : current;
        const kind = random(0, 9);
        let event: ArbitratorEvent;
        if (kind < 4) event = { type: 'snapshot', message: snapshot(tabId, generation, step, random) };
        else if (kind < 8) event = { type: 'tick', message: tick(tabId, generation, random) };
        else if (kind === 8) event = { type: 'pin-tab', tabId: random(0, 2) === 0 ? null : tabId };
        else event = { type: 'tab-closed', tabId };

        const staleReplay = existing === undefined ? undefined
          : history.get(tabId)?.find((message) => generationOrder(message.generation, existing.generation) < 0);
        if (genMode === 1 && staleReplay !== undefined && kind < 8) {
          event = staleReplay.type === 'session-snapshot'
            ? { type: 'snapshot', message: staleReplay }
            : { type: 'tick', message: staleReplay };
          coverage.replay += 1;
        }
        const before = state;
        const beforeList = selectTabListMessage(before);
        const result = reduceArbitrator(before, event);
        const stale = (event.type === 'tick' || event.type === 'snapshot')
          && existing !== undefined
          && generationOrder(event.message.generation, event.type === 'tick' && existing.lastTick
            ? existing.lastTick.generation : existing.generation) < 0;
        const unknown = existing === undefined && (event.type === 'tick' || event.type === 'tab-closed'
          || (event.type === 'pin-tab' && event.tabId !== null));
        if (stale || unknown) {
          assert.equal(result.accepted, false, context);
          if (result.accepted) throw new Error(context);
          assert.equal(result.reason, stale ? 'stale-generation' : 'unknown-tab', context);
          assert.equal(result.state, before, context);
          assert.equal(result.activeTabChanged, false, context);
          assert.equal(result.tabListChanged, false, context);
          if (stale) coverage.stale += 1;
          else coverage.unknown += 1;
        } else {
          assert.equal(result.accepted, true, context);
          if (event.type === 'snapshot' || event.type === 'tick') {
            const messages = history.get(tabId) ?? [];
            messages.push(event.message);
            history.set(tabId, messages);
          }
          seq += 1;
          const previousActive: number | null = active;
          if (event.type === 'snapshot') {
            if (existing === undefined) {
              model.push({
                ...summary({ ...event.message, playing: false, hasSubtitles: event.message.lines.length > 0 }),
                generation: event.message.generation,
                lastPlayingSeq: 0, lastActiveSeq: 0, lastSeenSeq: seq,
              });
            } else {
              const { contentGeneration: content, selectionGeneration: selection, clockGeneration: clock } =
                event.message.generation;
              const cached = existing.lastTick?.generation;
              if (cached && (cached.contentGeneration !== content || cached.selectionGeneration !== selection
                || cached.clockGeneration < clock)) delete existing.lastTick;
              Object.assign(existing, {
                ...summary({ ...event.message, playing: existing.playing, hasSubtitles: event.message.lines.length > 0 }),
                generation: event.message.generation, lastSeenSeq: seq,
              });
            }
          } else if (event.type === 'tick' && existing !== undefined) {
            if (existing.lastTick !== undefined && generationOrder(event.message.generation, existing.lastTick.generation) === 0
              && event.message.timeMs < existing.lastTick.timeMs) coverage.backwards += 1;
            const playing = !event.message.paused;
            if (playing && !existing.playing) existing.lastPlayingSeq = seq;
            Object.assign(existing, {
              playing, lastTick: event.message, lastSeenSeq: seq,
            });
          } else if (event.type === 'tab-closed' && existing !== undefined) {
            model.splice(model.indexOf(existing), 1);
            if (pinned === tabId) pinned = null;
          } else if (event.type === 'pin-tab') {
            pinned = event.tabId;
          }
          active = modelActive(model, previousActive, pinned);
          const selected = model.find((tab) => tab.tabId === active);
          if (selected !== undefined && (previousActive !== active || (event.type === 'pin-tab' && pinned !== null))) {
            selected.lastActiveSeq = seq;
          }
          assert.equal(result.activeTabChanged, previousActive !== active, context);
        }
        state = result.state;
        assert.equal(state.seq, seq, context);
        assert.equal(state.activeTabId, active, context);
        assert.equal(state.pinnedTabId, pinned, context);
        assert.equal(state.tabs.size, model.length, context);
        assert.equal(state.activeTabId === null, state.tabs.size === 0, context);
        if (state.activeTabId !== null) assert.ok(state.tabs.has(state.activeTabId), context);
        else coverage.empty += 1;
        if (state.pinnedTabId !== null) {
          assert.ok(state.tabs.has(state.pinnedTabId), context);
          assert.equal(state.activeTabId, state.pinnedTabId, context);
          coverage.pinned += 1;
        } else {
          const playing = [...state.tabs.values()].filter((tab) => tab.playing);
          if (playing.length > 0) {
            const selected = state.activeTabId === null ? undefined : state.tabs.get(state.activeTabId);
            assert.equal(selected?.playing, true, context);
            assert.equal(selected?.lastPlayingSeq, Math.max(...playing.map((tab) => tab.lastPlayingSeq)), context);
            coverage.playing += 1;
          }
        }

        for (const expected of model) {
          const actual = state.tabs.get(expected.tabId);
          assert.ok(actual !== undefined, context);
          assert.deepEqual(summary(actual), summary(expected), context);
          assert.deepEqual(actual.generation, expected.generation, context);
          assert.equal(actual.lastPlayingSeq, expected.lastPlayingSeq, context);
          assert.equal(actual.lastSeenSeq, expected.lastSeenSeq, context);
          assert.equal(actual.lastActiveSeq, expected.lastActiveSeq, context);
          assert.deepEqual(actual.lastTick, expected.lastTick, context);
          const old = before.tabs.get(actual.tabId);
          if (old !== undefined) assert.ok(generationOrder(actual.generation, old.generation) >= 0, context);
        }
        const list = selectTabListMessage(state);
        assert.deepEqual(list, {
          version: COMPANION_PROTOCOL_VERSION, type: 'tab-list',
          activeTabId: active, pinnedTabId: pinned,
          tabs: model.map(summary).sort((a, b) => a.tabId - b.tabId),
        }, context);
        assert.equal(result.tabListChanged, JSON.stringify(beforeList) !== JSON.stringify(list), context);
        assert.deepEqual(selectTabListMessage(before), beforeList, context);
        assert.deepEqual(parseCompanionWireMessage(list), list, context);
      }
    }
    for (const [kind, count] of Object.entries(coverage)) assert.ok(count > 0, `missing ${kind} coverage`);
  }, 60_000);
});

interface ClockModel {
  readonly target: number;
  readonly since: number;
  readonly paused: boolean;
  readonly rate: number;
  readonly correction: number;
  readonly duration: number;
}

function modelTime(model: ClockModel, now: number): number {
  const elapsed = Math.max(0, now - model.since);
  const drift = model.duration > 0
    ? model.correction * Math.max(0, (model.duration - elapsed) / model.duration)
    : 0;
  return Math.max(0, model.target + (model.paused ? 0 : elapsed * model.rate) + drift);
}

describe('playback clock tick streams', () => {
  it('remains finite, freezes while paused and converges without overshoot in 200 seeded streams', () => {
    const counts = { blend: 0, positive: 0, negative: 0, deadband: 0, pauseCorrection: 0, snap: 0 };
    for (let seed = 1; seed <= 200; seed += 1) {
      const random = seeded(0x4c0c00 + seed);
      let state: PlaybackClockState | undefined;
      let model: ClockModel | undefined;
      let previousTick: PlaybackTickMessage | undefined;
      let now = 0;
      let generation = randomGeneration(random);
      let paused = false;
      let rate = 1;
      for (let step = 0; step < 60; step += 1) {
        const context = `clock seed=${0x4c0c00 + seed} step=${step}`;
        now += random(1, 400);
        const mode = random(0, 7);
        if (mode === 0) paused = !paused;
        if (mode === 1) rate = random(2, 8) / 4;
        if (mode === 2) generation = advanceGeneration(generation, random);
        const predicted = model === undefined ? 10_000 : modelTime(model, now);
        const transit = random(-100, 800);
        const nowEpoch = 1_700_000_000_000 + now;
        const compensated: number = paused ? 0 : Math.min(CLOCK_MAX_TRANSIT_MS, Math.max(0, transit)) * rate;
        const target = mode === 2 ? random(0, 7_200_000) : predicted + random(-280, 280);
        const message: PlaybackTickMessage = {
          version: COMPANION_PROTOCOL_VERSION, type: 'playback-tick', tabId: 1,
          generation, timeMs: Math.max(0, target - compensated),
          paused, playbackRate: rate, sentAtEpochMs: nowEpoch - transit,
        };
        const targetAtArrival: number = message.timeMs + compensated;
        const delta = targetAtArrival - predicted;
        const changed = previousTick === undefined || generationOrder(generation, previousTick.generation) !== 0
          || paused !== previousTick.paused || rate !== previousTick.playbackRate;
        if (model === undefined || changed || Math.abs(delta) >= CLOCK_SNAP_THRESHOLD_MS) {
          counts.snap += 1;
          model = { target: targetAtArrival, since: now, paused, rate, correction: 0, duration: 0 };
        } else if (Math.abs(delta) <= CLOCK_DEADBAND_MS) {
          counts.deadband += 1;
        } else if (paused) {
          counts.pauseCorrection += 1;
          model = { target: targetAtArrival, since: now, paused, rate, correction: 0, duration: 0 };
        } else {
          counts.blend += 1;
          counts[delta > 0 ? 'positive' : 'negative'] += 1;
          model = { target: targetAtArrival, since: now, paused, rate, correction: -delta, duration: Math.max(CLOCK_SMOOTH_DURATION_MS, Math.ceil(-delta / (rate / 2))) };
        }

        state = reconcileClockTick(state, message, now, nowEpoch);
        const first = estimatePlaybackTimeMs(state, now);
        for (const at of [now, now - random(0, 100_000), now + 1, now + 80, now + 160, now + 161, now + random(1000, 100_000)]) {
          const estimate = estimatePlaybackTimeMs(state, at);
          assert.ok(Number.isFinite(estimate) && estimate >= 0, context);
          if (paused) assert.equal(estimate, first, `${context} paused movement at ${at}`);
          assert.ok(Math.abs(estimate - modelTime(model, at)) < 1e-7, `${context} at=${at} actual=${estimate} expected=${modelTime(model, at)}`);
        }
        if (!paused && model.duration > 0) {
          let last = first;
          for (let elapsed = 1; elapsed <= model.duration; elapsed += 10) {
            const estimate = estimatePlaybackTimeMs(state, now + elapsed);
            assert.ok(estimate >= last, `${context} clock moved backwards`);
            last = estimate;
          }
        }
        const convergedAt = model.since + model.duration;
        for (const at of [convergedAt, convergedAt + 1, convergedAt + 10_000]) {
          const targetClock: number = state.anchorTimeMs + (state.paused ? 0 : Math.max(0, at - state.anchorPerfMs) * state.playbackRate);
          assert.equal(estimatePlaybackTimeMs(state, at), targetClock, context);
        }
        previousTick = message;
      }
    }
    for (const [kind, count] of Object.entries(counts)) assert.ok(count > 0, `missing ${kind} coverage`);
  }, 60_000);
});

describe('companion protocol properties', () => {
  it('round-trips all wire/port variants, rejects malformed mutations and orders generations on 200 seeds', () => {
    for (let seed = 1; seed <= 200; seed += 1) {
      const random = seeded(0x9a0100 + seed);
      const context = `protocol seed=${0x9a0100 + seed}`;
      const a = randomGeneration(random);
      const b = randomGeneration(random);
      const c = randomGeneration(random);
      for (const [left, right] of [[a, b], [b, c], [a, c], [a, a]]) {
        assert.equal(compareCompanionGeneration(left, right), generationOrder(left, right), context);
        assert.equal(isStaleGeneration(left, right), generationOrder(left, right) < 0, context);
      }
      if (compareCompanionGeneration(a, b) <= 0 && compareCompanionGeneration(b, c) <= 0) {
        assert.ok(compareCompanionGeneration(a, c) <= 0, context);
      }
      assert.deepEqual(toCompanionGeneration(a), a, context);
      assert.deepEqual(toCompanionGeneration({
        contentGeneration: a.contentGeneration, clockGeneration: a.clockGeneration,
      }), { ...a, selectionGeneration: 0 }, context);

      const tabId = random(0, 9999);
      const snap = snapshot(tabId, a, seed, random);
      const playback = tick(tabId, a, random);
      const { tabId: _, type: _snapshotType, ...snapshotPayload } = snap;
      const { tabId: _tickTab, type: _tickType, ...tickPayload } = playback;
      const version = COMPANION_PROTOCOL_VERSION;
      const cmdId = `cmd-${seed}-👋`;
      const tab = summary({ ...snap, playing: !playback.paused, hasSubtitles: snap.lines.length > 0 });
      const ack: Omit<CommandAckMessage, 'type' | 'browserHint'> = { version, cmdId, ok: true, appliedTimeMs: playback.timeMs,
        paused: playback.paused, handledAtEpochMs: playback.sentAtEpochMs };
      const wire: CompanionWireMessage[] = [
        snap, playback,
        { version, type: 'tab-list', tabs: [tab], activeTabId: tabId, pinnedTabId: seed % 2 === 0 ? null : tabId },
        { version, type: 'tab-closed', tabId },
        { version, type: 'companion-command', cmdId, action: 'toggle-play' },
        { version, type: 'companion-command', cmdId, targetTabId: tabId, action: 'seek-relative', deltaMs: random(-100000, 100000) },
        { version, type: 'companion-command', cmdId, action: 'seek-to', timeMs: playback.timeMs },
        { version, type: 'companion-command', cmdId, action: 'pin-tab', tabId },
        { version, type: 'companion-command', cmdId, action: 'pin-tab', tabId: null },
        { version, type: 'companion-command', cmdId, action: 'focus-tab' },
        { version, type: 'companion-command', cmdId, action: 'focus-tab', tabId },
        { ...ack, type: 'command-ack', browserHint: 'Chrome' },
        { version, type: 'command-ack', cmdId, ok: false, handledAtEpochMs: 0, error: 'not found' },
        { version, type: 'request-sync' },
        { version, type: 'ping', sentAtEpochMs: playback.sentAtEpochMs },
        { version, type: 'pong', sentAtEpochMs: playback.sentAtEpochMs },
      ];
      const port: CompanionPortMessage[] = [
        { ...snapshotPayload, type: 'content-snapshot' },
        { ...tickPayload, type: 'content-tick' },
        { version, type: 'content-command', cmdId, action: 'toggle-play' },
        { version, type: 'content-command', cmdId, action: 'seek-relative', deltaMs: random(-100000, 100000) },
        { version, type: 'content-command', cmdId, action: 'seek-to', timeMs: playback.timeMs },
        { ...ack, type: 'content-command-ack' },
        { version, type: 'content-command-ack', cmdId, ok: false, handledAtEpochMs: 0, error: 'not found' },
      ];
      for (const message of wire) {
        const decoded: unknown = JSON.parse(JSON.stringify(message));
        assert.deepEqual(parseCompanionWireMessage(decoded), message, context);
        assert.equal(parseCompanionPortMessage(decoded), undefined, context);
        assert.equal(parseCompanionWireMessage({ ...message, version: version + 1 }), undefined, context);
        assert.equal(parseCompanionWireMessage({ ...message, type: 'unknown' }), undefined, context);
      }
      for (const message of port) {
        const decoded: unknown = JSON.parse(JSON.stringify(message));
        assert.deepEqual(parseCompanionPortMessage(decoded), message, context);
        assert.equal(parseCompanionWireMessage(decoded), undefined, context);
        assert.equal(parseCompanionPortMessage({ ...message, version: -1 }), undefined, context);
        assert.equal(parseCompanionPortMessage({ ...message, type: 'unknown' }), undefined, context);
      }

      for (const bad of [NaN, Infinity, -Infinity, -1, '1', null, undefined, {}, []]) {
        for (const key of ['contentGeneration', 'selectionGeneration', 'clockGeneration']) {
          const generation = { ...a, [key]: bad };
          assert.equal(parseCompanionWireMessage({ ...snap, generation }), undefined, context);
          assert.equal(parseCompanionPortMessage({ ...tickPayload, type: 'content-tick', generation }), undefined, context);
        }
        for (const key of ['timeMs', 'playbackRate', 'sentAtEpochMs']) {
          const payload = { ...tickPayload, [key]: bad };
          assert.equal(parseCompanionWireMessage({ ...payload, type: 'playback-tick', tabId }), undefined, context);
          assert.equal(parseCompanionPortMessage({ ...payload, type: 'content-tick' }), undefined, context);
        }
        assert.equal(parseCompanionWireMessage({ ...snap, tabId: bad }), undefined, context);
        assert.equal(parseCompanionWireMessage({ version, type: 'ping', sentAtEpochMs: bad }), undefined, context);
      }
      for (const badInteger of [0.5, Number.MAX_SAFE_INTEGER + 1]) {
        assert.equal(parseCompanionWireMessage({ ...snap, tabId: badInteger }), undefined, context);
        assert.equal(parseCompanionWireMessage({ ...snap, generation: { ...a, clockGeneration: badInteger } }), undefined, context);
      }
      const validLine: PairedSubtitleLine = {
        id: 'line', startMs: 0, endMs: 1000, topText: '🇨🇳', bottomText: 'مرحبا', machineTranslated: false,
      };
      for (const line of [
        { ...validLine, id: ' ' }, { ...validLine, startMs: -1 },
        { ...validLine, endMs: 0 }, { ...validLine, endMs: Infinity },
        { ...validLine, topText: null }, { ...validLine, bottomText: 1 },
        { ...validLine, machineTranslated: 'false' },
      ]) {
        assert.equal(parseCompanionWireMessage({ ...snap, lines: [validLine, line] }), undefined, context);
        assert.equal(parseCompanionPortMessage({ ...snapshotPayload, type: 'content-snapshot', lines: [line] }), undefined, context);
      }
      const invalidWire: unknown[] = [
        { ...snap, siteId: 'unknown' }, { ...snap, title: 1 }, { ...snap, topLang: null },
        { ...snap, bottomLang: [] }, { ...snap, episodeKey: false }, { ...snap, lines: null },
        { ...playback, paused: 'false' }, { ...playback, playbackRate: 0 },
        { version, type: 'tab-list', tabs: [{ ...tab, playing: 'yes' }], activeTabId: tabId, pinnedTabId: null },
        { version, type: 'tab-list', tabs: [{ ...tab, hasSubtitles: null }], activeTabId: tabId, pinnedTabId: null },
        { version, type: 'tab-list', tabs: [tab], activeTabId: -1, pinnedTabId: null },
        { version, type: 'tab-list', tabs: [tab], activeTabId: null, pinnedTabId: '1' },
        { version, type: 'tab-closed', tabId: -1 },
        { version, type: 'companion-command', cmdId: ' ', action: 'toggle-play' },
        { version, type: 'companion-command', cmdId, targetTabId: -1, action: 'toggle-play' },
        { version, type: 'companion-command', cmdId, action: 'seek-relative', deltaMs: NaN },
        { version, type: 'companion-command', cmdId, action: 'seek-to', timeMs: -1 },
        { version, type: 'companion-command', cmdId, action: 'pin-tab' },
        { version, type: 'companion-command', cmdId, action: 'focus-tab', tabId: null },
        { version, type: 'companion-command', cmdId, action: 'unknown' },
        { ...ack, type: 'command-ack', browserHint: 1 },
        { ...ack, type: 'command-ack', ok: 'yes' },
        { ...ack, type: 'command-ack', handledAtEpochMs: -1 },
        { ...ack, type: 'command-ack', appliedTimeMs: NaN },
        { ...ack, type: 'command-ack', paused: 1 },
        { ...ack, type: 'command-ack', error: false },
        { version, type: 'pong', sentAtEpochMs: -1 },
      ];
      const invalidPort: unknown[] = [
        { ...snapshotPayload, type: 'content-snapshot', siteId: 'unknown' },
        { ...tickPayload, type: 'content-tick', paused: null },
        { ...tickPayload, type: 'content-tick', playbackRate: 0 },
        { version, type: 'content-command', cmdId: '', action: 'toggle-play' },
        { version, type: 'content-command', cmdId, action: 'pin-tab', tabId },
        { version, type: 'content-command', cmdId, action: 'seek-relative', deltaMs: Infinity },
        { version, type: 'content-command', cmdId, action: 'seek-to', timeMs: -1 },
        { ...ack, type: 'content-command-ack', ok: 0 },
        { ...ack, type: 'content-command-ack', appliedTimeMs: -1 },
        { ...ack, type: 'content-command-ack', paused: 'no' },
        { ...ack, type: 'content-command-ack', error: [] },
      ];
      for (const message of invalidWire) assert.equal(parseCompanionWireMessage(message), undefined, context);
      for (const message of invalidPort) assert.equal(parseCompanionPortMessage(message), undefined, context);
      for (const value of [null, undefined, [], {}, random(-1000, 1000), `message-${seed}`]) {
        assert.equal(parseCompanionWireMessage(value), undefined, context);
        assert.equal(parseCompanionPortMessage(value), undefined, context);
      }
    }
  }, 60_000);
});
