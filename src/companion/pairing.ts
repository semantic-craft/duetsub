import type { Cue } from '../core/contracts';
import type { PairedSubtitleLine } from './protocol';

const SAME_TRACK_COALESCE_TOLERANCE_MS = 50;
const MEANINGFUL_OVERLAP_CAP_MS = 150;
const MEANINGFUL_OVERLAP_RATIO = 0.25;
const MANY_TO_ONE_MIN_COVERAGE = 0.5;
const MANY_TO_ONE_MIN_COUNT = 2;
const MANY_TO_ONE_MAX_COUNT = 4;

export interface PairBilingualOptions {
  readonly topMachineTranslated?: boolean;
  readonly bottomMachineTranslated?: boolean;
}

export interface LyricsCursor {
  readonly activeIndex: number;
  readonly anchorIndex: number;
  readonly nextIndex: number;
}

interface NormalizedCue {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

interface DraftLine {
  readonly startMs: number;
  readonly endMs: number;
  readonly topText: string;
  readonly bottomText: string;
}

interface CachedPrefixMax {
  readonly length: number;
  readonly prefixMaxEnd: readonly number[];
}

const prefixMaxEndCache = new WeakMap<
  readonly PairedSubtitleLine[],
  CachedPrefixMax
>();

export function pairBilingualTimeline(
  topCues: readonly Cue[],
  bottomCues: readonly Cue[],
  options?: PairBilingualOptions,
): PairedSubtitleLine[] {
  const top = normalizeTrack(topCues);
  const bottom = normalizeTrack(bottomCues);

  if (top.length === 0 && bottom.length === 0) return [];
  if (bottom.length === 0) {
    return finalizeLines(
      top.map((cue) => ({
        startMs: cue.start,
        endMs: cue.end,
        topText: cue.text,
        bottomText: '',
      })),
      options,
    );
  }
  if (top.length === 0) {
    return finalizeLines(
      bottom.map((cue) => ({
        startMs: cue.start,
        endMs: cue.end,
        topText: '',
        bottomText: cue.text,
      })),
      options,
    );
  }

  const [bestBottomForTop, bestTopForBottom] = matchTracks(top, bottom);
  const eligibleTopsByBottom = new Map<number, number[]>();
  for (let ti = 0; ti < top.length; ti += 1) {
    const bi = bestBottomForTop[ti];
    if (bi === -1) continue;
    if (
      overlapMs(top[ti], bottom[bi]) <
      MANY_TO_ONE_MIN_COVERAGE * durationMs(top[ti])
    ) {
      continue;
    }
    const eligible = eligibleTopsByBottom.get(bi);
    if (eligible === undefined) {
      eligibleTopsByBottom.set(bi, [ti]);
    } else {
      eligible.push(ti);
    }
  }

  const claimedTop = new Array<boolean>(top.length).fill(false);
  const claimedBottom = new Array<boolean>(bottom.length).fill(false);
  const drafts: DraftLine[] = [];

  for (let bi = 0; bi < bottom.length; bi += 1) {
    const bottomCue = bottom[bi];
    const eligibleTops = eligibleTopsByBottom.get(bi);
    if (eligibleTops === undefined) continue;
    const chosenRun = pickBestManyToOneRun(eligibleTops, top, bottomCue);
    if (chosenRun === undefined) continue;

    for (const ti of chosenRun) claimedTop[ti] = true;
    claimedBottom[bi] = true;

    const firstTop = top[chosenRun[0]];
    const lastTop = top[chosenRun[chosenRun.length - 1]];
    drafts.push({
      startMs: Math.min(firstTop.start, bottomCue.start),
      endMs: Math.max(lastTop.end, bottomCue.end),
      topText: chosenRun.map((ti) => top[ti].text).join('\n'),
      bottomText: bottomCue.text,
    });
  }

  const bottomsByTop = new Map<number, number[]>();
  for (let bi = 0; bi < bottom.length; bi += 1) {
    if (claimedBottom[bi]) continue;
    const ti = bestTopForBottom[bi];
    if (ti === -1 || claimedTop[ti]) continue;
    const list = bottomsByTop.get(ti);
    if (list === undefined) {
      bottomsByTop.set(ti, [bi]);
    } else {
      list.push(bi);
    }
    claimedBottom[bi] = true;
  }

  for (let ti = 0; ti < top.length; ti += 1) {
    if (claimedTop[ti]) continue;
    const topCue = top[ti];
    const matchedBottoms = bottomsByTop.get(ti);
    if (matchedBottoms === undefined || matchedBottoms.length === 0) {
      drafts.push({
        startMs: topCue.start,
        endMs: topCue.end,
        topText: topCue.text,
        bottomText: '',
      });
      continue;
    }

    let startMs = topCue.start;
    let endMs = topCue.end;
    const bottomTexts: string[] = [];
    for (const bi of matchedBottoms) {
      const bottomCue = bottom[bi];
      if (bottomCue.start < startMs) startMs = bottomCue.start;
      if (bottomCue.end > endMs) endMs = bottomCue.end;
      bottomTexts.push(bottomCue.text);
    }

    drafts.push({
      startMs,
      endMs,
      topText: topCue.text,
      bottomText: bottomTexts.join('\n'),
    });
  }

  for (let bi = 0; bi < bottom.length; bi += 1) {
    if (claimedBottom[bi]) continue;
    const bottomCue = bottom[bi];
    drafts.push({
      startMs: bottomCue.start,
      endMs: bottomCue.end,
      topText: '',
      bottomText: bottomCue.text,
    });
  }

  return finalizeLines(drafts, options);
}

export function locateLyricsCursor(
  lines: readonly PairedSubtitleLine[],
  timeMs: number,
): LyricsCursor {
  if (lines.length === 0) {
    return { activeIndex: -1, anchorIndex: -1, nextIndex: -1 };
  }
  if (Number.isNaN(timeMs) || timeMs === Number.NEGATIVE_INFINITY) {
    return { activeIndex: -1, anchorIndex: 0, nextIndex: 0 };
  }
  if (timeMs === Number.POSITIVE_INFINITY) {
    return { activeIndex: -1, anchorIndex: lines.length - 1, nextIndex: -1 };
  }

  const upper = upperBoundStart(lines, timeMs);
  if (upper === 0) {
    return { activeIndex: -1, anchorIndex: 0, nextIndex: 0 };
  }

  if (timeMs < lines[upper - 1].endMs) {
    const activeIndex = upper - 1;
    return {
      activeIndex,
      anchorIndex: activeIndex,
      nextIndex: activeIndex + 1 < lines.length ? activeIndex + 1 : -1,
    };
  }

  const prefixMaxEnd = getPrefixMaxEnd(lines);
  if (prefixMaxEnd[upper - 1] > timeMs) {
    for (
      let index = upper - 2;
      index >= 0 && prefixMaxEnd[index] > timeMs;
      index -= 1
    ) {
      if (timeMs < lines[index].endMs) {
        return {
          activeIndex: index,
          anchorIndex: index,
          nextIndex: index + 1 < lines.length ? index + 1 : -1,
        };
      }
    }
  }

  return {
    activeIndex: -1,
    anchorIndex: upper - 1,
    nextIndex: upper < lines.length ? upper : -1,
  };
}

function normalizeTrack(cues: readonly Cue[]): NormalizedCue[] {
  const valid: NormalizedCue[] = [];
  for (const cue of cues) {
    if (
      !Number.isFinite(cue.start) ||
      !Number.isFinite(cue.end) ||
      cue.start < 0 ||
      cue.end <= cue.start
    ) {
      continue;
    }
    const text = cue.text.trim();
    if (text.length === 0) continue;
    valid.push({ start: cue.start, end: cue.end, text });
  }

  valid.sort(compareSpans);
  if (valid.length <= 1) return valid;

  const coalesced: {
    start: number;
    end: number;
    text: string;
    lines?: string[];
  }[] = [];

  for (const cue of valid) {
    let targetIndex = -1;
    for (let i = coalesced.length - 1; i >= 0; i -= 1) {
      const existing = coalesced[i];
      if (cue.start - existing.start > SAME_TRACK_COALESCE_TOLERANCE_MS) break;
      if (
        Math.abs(existing.start - cue.start) <=
          SAME_TRACK_COALESCE_TOLERANCE_MS &&
        Math.abs(existing.end - cue.end) <= SAME_TRACK_COALESCE_TOLERANCE_MS
      ) {
        targetIndex = i;
        break;
      }
    }

    if (targetIndex === -1) {
      coalesced.push({ start: cue.start, end: cue.end, text: cue.text });
      continue;
    }

    const group = coalesced[targetIndex];
    const existingLines = group.lines ?? splitNonEmptyLines(group.text);
    for (const line of splitNonEmptyLines(cue.text)) {
      if (!existingLines.includes(line)) {
        existingLines.push(line);
      }
    }
    group.lines = existingLines;
    group.start = Math.min(group.start, cue.start);
    group.end = Math.max(group.end, cue.end);
    group.text = existingLines.join('\n');
  }

  return coalesced
    .map(({ start, end, text }) => ({ start, end, text }))
    .sort(compareSpans);
}

function splitNonEmptyLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function compareSpans(left: NormalizedCue, right: NormalizedCue): number {
  return left.start - right.start || left.end - right.end;
}

function durationMs(cue: NormalizedCue): number {
  return cue.end - cue.start;
}

function overlapMs(left: NormalizedCue, right: NormalizedCue): number {
  const start = Math.max(left.start, right.start);
  const end = Math.min(left.end, right.end);
  return end > start ? end - start : 0;
}

interface CandidateMatch {
  readonly index: number;
  readonly overlap: number;
  readonly coverage: number;
  readonly midpointDelta: number;
}

interface MatchWindow {
  readonly cues: readonly NormalizedCue[];
  readonly endOrder: readonly number[];
  readonly active: Set<number>;
  readonly best: (CandidateMatch | undefined)[];
  nextStart: number;
  nextEnd: number;
}

function createMatchWindow(cues: readonly NormalizedCue[]): MatchWindow {
  return {
    cues,
    endOrder: cues
      .map((_, index) => index)
      .sort((left, right) => cues[left].end - cues[right].end),
    active: new Set(),
    best: new Array<CandidateMatch | undefined>(cues.length).fill(undefined),
    nextStart: 0,
    nextEnd: 0,
  };
}

function expireWindow(window: MatchWindow, start: number): void {
  while (window.nextEnd < window.endOrder.length) {
    const index = window.endOrder[window.nextEnd];
    if (window.cues[index].end > start) break;
    window.active.delete(index);
    window.nextEnd += 1;
  }
}

function matchTracks(
  top: readonly NormalizedCue[],
  bottom: readonly NormalizedCue[],
): [number[], number[]] {
  const topWindow = createMatchWindow(top);
  const bottomWindow = createMatchWindow(bottom);

  while (
    topWindow.nextStart < top.length ||
    bottomWindow.nextStart < bottom.length
  ) {
    const topCue = top[topWindow.nextStart];
    const bottomCue = bottom[bottomWindow.nextStart];
    const takeTop =
      bottomCue === undefined ||
      (topCue !== undefined && topCue.start <= bottomCue.start);
    const source = takeTop ? topWindow : bottomWindow;
    const other = takeTop ? bottomWindow : topWindow;
    const si = source.nextStart;
    const cue = source.cues[si];

    expireWindow(other, cue.start);
    for (const oi of other.active) {
      const candidate = other.cues[oi];
      const overlap = overlapMs(cue, candidate);
      const threshold = Math.min(
        MEANINGFUL_OVERLAP_CAP_MS,
        MEANINGFUL_OVERLAP_RATIO * Math.min(durationMs(cue), durationMs(candidate)),
      );
      if (overlap <= 0 || overlap < threshold) continue;

      recordMatch(source, si, candidate, oi, overlap);
      recordMatch(other, oi, cue, si, overlap);
    }
    source.active.add(si);
    source.nextStart += 1;
  }

  return [
    topWindow.best.map((match) => match?.index ?? -1),
    bottomWindow.best.map((match) => match?.index ?? -1),
  ];
}

function recordMatch(
  window: MatchWindow,
  sourceIndex: number,
  candidate: NormalizedCue,
  candidateIndex: number,
  overlap: number,
): void {
  const source = window.cues[sourceIndex];
  const coverage = overlap / durationMs(candidate);
  const midpointDelta = Math.abs(
    (source.start + source.end) - (candidate.start + candidate.end),
  );
  const best = window.best[sourceIndex];

  if (
    best === undefined ||
    overlap > best.overlap ||
    (overlap === best.overlap &&
      (coverage > best.coverage ||
        (coverage === best.coverage && midpointDelta < best.midpointDelta)))
  ) {
    window.best[sourceIndex] = {
      index: candidateIndex,
      overlap,
      coverage,
      midpointDelta,
    };
  }
}

function pickBestManyToOneRun(
  eligibleTops: readonly number[],
  top: readonly NormalizedCue[],
  bottomCue: NormalizedCue,
): readonly number[] | undefined {
  if (eligibleTops.length < MANY_TO_ONE_MIN_COUNT) return undefined;

  const runs: number[][] = [];
  let currentRun: number[] = [eligibleTops[0]];

  for (let i = 1; i < eligibleTops.length; i += 1) {
    if (eligibleTops[i] === eligibleTops[i - 1] + 1) {
      currentRun.push(eligibleTops[i]);
    } else {
      runs.push(currentRun);
      currentRun = [eligibleTops[i]];
    }
  }
  runs.push(currentRun);

  let bestRun: readonly number[] | undefined;
  let bestOverlapSum = -1;

  for (const run of runs) {
    if (
      run.length < MANY_TO_ONE_MIN_COUNT ||
      run.length > MANY_TO_ONE_MAX_COUNT
    ) {
      continue;
    }
    let overlapSum = 0;
    for (const ti of run) {
      overlapSum += overlapMs(top[ti], bottomCue);
    }
    if (overlapSum > bestOverlapSum) {
      bestOverlapSum = overlapSum;
      bestRun = run;
    }
  }

  return bestRun;
}

function finalizeLines(
  drafts: readonly DraftLine[],
  options?: PairBilingualOptions,
): PairedSubtitleLine[] {
  const sorted = [...drafts].sort(
    (left, right) =>
      left.startMs - right.startMs || left.endMs - right.endMs,
  );
  const topMt = Boolean(options?.topMachineTranslated);
  const bottomMt = Boolean(options?.bottomMachineTranslated);

  return sorted.map((line, index) => ({
    id: `line-${index}-${line.startMs}-${line.endMs}`,
    startMs: line.startMs,
    endMs: line.endMs,
    topText: line.topText,
    bottomText: line.bottomText,
    machineTranslated: Boolean(
      (topMt && line.topText.length > 0) ||
        (bottomMt && line.bottomText.length > 0),
    ),
  }));
}

function upperBoundStart(
  lines: readonly PairedSubtitleLine[],
  timeMs: number,
): number {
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
  return low;
}

function getPrefixMaxEnd(
  lines: readonly PairedSubtitleLine[],
): readonly number[] {
  const cached = prefixMaxEndCache.get(lines);
  if (cached !== undefined && cached.length === lines.length) {
    return cached.prefixMaxEnd;
  }
  const prefixMaxEnd = new Array<number>(lines.length);
  let maxEnd = 0;
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].endMs > maxEnd) maxEnd = lines[i].endMs;
    prefixMaxEnd[i] = maxEnd;
  }
  prefixMaxEndCache.set(lines, { length: lines.length, prefixMaxEnd });
  return prefixMaxEnd;
}
