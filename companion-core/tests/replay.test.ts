import { describe, expect, it } from 'vitest';
import { evaluateActionPolicy, type AgentRuntimeState } from '../server/agent-domain';
import { cite, deleteExcerpt, saveExcerpt } from '../server/excerpts';
import { resolveReplay } from '../server/replay';
import { episode, temporaryLibrary } from './excerpt-fixture';

describe('saved replay', () => {
  it('resolves the selected repeated phrase with current guards after a restart', async () => {
    const dir = await temporaryLibrary();
    const { id, refs } = cite(await saveExcerpt(episode, ['cue-0', 'cue-2'], dir));
    const current = {
      ...episode, tabId: 107,
      generation: { contentGeneration: 17, selectionGeneration: 29, clockGeneration: 3 },
      lines: episode.lines.map((cue) => ({ ...cue, topText: cue.topText.replace(/\r/g, '').normalize() })),
    };
    expect(await resolveReplay(id, current, [refs[1]], dir)).toEqual({
      action: 'seek-to', timeMs: 2000, targetTabId: 107, expectedEpisodeKey: episode.episodeKey,
      expectedContentGeneration: 17, expectedSelectionGeneration: 29,
    });
    expect(await resolveReplay(id, current, undefined, dir)).toMatchObject({ timeMs: 0 });
    expect(await resolveReplay(id, current, [refs[0], 'cue-1'], dir)).toBe('invalid-citation');
    expect(await resolveReplay(id, current, [], dir)).toBe('invalid-citation');
    await deleteExcerpt(id, dir);
    expect(await resolveReplay(id, current, undefined, dir)).toBeNull();
  });

  it('declines ambiguous, missing, unverified, changed or mistimed sources', async () => {
    const dir = await temporaryLibrary();
    const { id } = await saveExcerpt(episode, ['cue-0', 'cue-2'], dir);
    const [line] = episode.lines;
    for (const active of [
      null, { ...episode, episodeKey: 'different-episode' },
      { ...episode, siteId: 'netflix' as const }, { ...episode, episodeVerified: false },
      { ...episode, selectionGuard: undefined }, { ...episode, topLang: 'fr' },
      { ...episode, bottomLang: 'ja' }, { ...episode, lines: episode.lines.slice(1) },
      { ...episode, lines: [line, ...episode.lines] },
      ...[{ id: 'new' }, { topText: 'changed' }, { bottomText: '不同' }, { startMs: 1 }, { endMs: 799 }]
        .map((change) => ({ ...episode, lines: [{ ...line, ...change }, ...episode.lines.slice(1)] })),
    ]) {
      expect(await resolveReplay(id, active, undefined, dir)).toBeNull();
    }
    const labelOnly = await saveExcerpt({ ...episode, episodeVerified: undefined }, ['cue-0'], dir);
    expect(await resolveReplay(labelOnly.id, episode, undefined, dir)).toBeNull();
    expect(await resolveReplay('../bad-id', episode, undefined, dir)).toBeNull();
  });

  it('rejects a source switch between lookup and dispatch through the real command policy', async () => {
    const dir = await temporaryLibrary();
    const { id } = await saveExcerpt(episode, ['cue-2'], dir);
    const command = await resolveReplay(id, episode, undefined, dir);
    if (!command || command === 'invalid-citation') throw new Error('Missing replay command');
    for (const active of [
      episode, { ...episode, tabId: 99 }, { ...episode, episodeKey: 'another' },
      { ...episode, generation: { ...episode.generation, contentGeneration: 4 } },
      { ...episode, generation: { ...episode.generation, selectionGeneration: 6 } },
    ]) {
      const state: AgentRuntimeState = {
        port: 0, role: 'primary', overlayConnected: false, activeSnapshot: active,
        activeTick: null, paneLayout: null, overlayControl: null,
        tabList: {
          version: 1, type: 'tab-list', activeTabId: active.tabId, pinnedTabId: null,
          tabs: [{ ...active, playing: true, hasSubtitles: true }],
        },
      };
      expect(evaluateActionPolicy(command, state).allowed).toBe(active === episode);
    }
  });
});
