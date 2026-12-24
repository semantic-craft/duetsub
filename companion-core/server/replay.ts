import type { SessionSnapshotMessage } from '../../src/companion/protocol';
import { episodeDigest, fingerprint, readCitation, readExcerpt, selectedLines } from './excerpts';

// Read at gesture time. The caller must pass only the active snapshot and dispatch
// once through the hub, which rechecks these live guards at the browser boundary.
export async function resolveReplay(
  id: string,
  active: SessionSnapshotMessage | null,
  refs?: readonly string[],
  dir?: string,
) {
  const cited = refs ? await readCitation(id, refs, dir) : undefined;
  if (cited === null) return 'invalid-citation' as const;
  if (!active?.selectionGuard || !active.episodeVerified ||
      !active.topLang || !active.bottomLang) return null;
  const record = cited ?? await readExcerpt(id, undefined, dir);
  if (!record || record.siteId !== active.siteId || !record.episodeDigest ||
      record.episodeDigest !== episodeDigest(active) ||
      record.topLang !== active.topLang || record.bottomLang !== active.bottomLang) return null;
  const lines = selectedLines(active.lines, record.lines.map((line) => line.id));
  if (!lines || fingerprint(lines) !== record.cueFingerprint) return null;
  return {
    action: 'seek-to' as const,
    targetTabId: active.tabId,
    expectedEpisodeKey: active.episodeKey,
    expectedContentGeneration: active.generation.contentGeneration,
    expectedSelectionGeneration: active.generation.selectionGeneration,
    timeMs: lines[0].startMs,
  };
}
