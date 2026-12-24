import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished } from 'vitest';
import type { SessionSnapshotMessage } from '../../src/companion/protocol';

export async function temporaryLibrary() {
  const root = await mkdtemp(join(tmpdir(), 'duetsub-excerpt-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  return join(root, 'excerpts');
}

export const episode: SessionSnapshotMessage = {
  type: 'session-snapshot', version: 1, tabId: 42, siteId: 'youtube', title: 'Synthetic Harbor',
  episodeKey: 'youtube:42?signature=not-for-storage', episodeVerified: true, selectionGuard: true,
  generation: { contentGeneration: 3, selectionGeneration: 5, clockGeneration: 7 },
  topLang: 'en', bottomLang: 'zh-Hans',
  lines: Array.from({ length: 52 }, (_, index) => ({
    id: `cue-${index}`, startMs: index * 1_000, endMs: index * 1_000 + 800,
    topText: index % 2 === 0 ? 'Cafe\u0301\r\nby the sea' : 'Other dialogue',
    bottomText: index % 2 === 0 ? '海边咖啡馆' : '未选字幕',
    machineTranslated: false,
  })),
};
