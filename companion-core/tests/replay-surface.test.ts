import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { expect, it, onTestFinished, vi } from 'vitest';
import { cite, deleteExcerpt, excerptDirectory, saveExcerpt } from '../server/excerpts';
import { CompanionHub } from '../server/hub';
import { createCompanionMcpServer, PANE_RESOURCE_URI, type AgentBackend } from '../server/mcp-server';
import { episode, temporaryLibrary } from './excerpt-fixture';

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, open: vi.fn(fs.open) };
});

it('reads a cited selection once per gesture and dispatches only verified seeks', async () => {
  const home = await temporaryLibrary();
  vi.stubEnv('HOME', home);
  onTestFinished(() => {
    vi.unstubAllEnvs();
    vi.mocked(open).mockReset();
    vi.restoreAllMocks();
  });
  const dir = excerptDirectory(home);
  expect(excerptDirectory()).toBe(dir);
  const { id, refs } = cite(await saveExcerpt(episode, ['cue-0', 'cue-2', 'cue-4'], dir));
  const [first, second, third] = refs;
  const path = join(dir, id + '.json');
  const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  const reads: Array<ReturnType<typeof vi.spyOn>> = [];
  vi.mocked(open).mockImplementation(async (...args) => {
    const file = await fs.open(...args);
    if (args[0] === path) reads.push(vi.spyOn(file, 'read'));
    return file;
  });

  const hub = new CompanionHub({ sessionFilePath: null });
  let active = episode;
  const ack = { version: 1, type: 'command-ack', cmdId: 'seek', ok: true, handledAtEpochMs: 1 } as const;
  const dispatchCommand = vi.fn<AgentBackend['dispatchCommand']>().mockResolvedValue(ack);
  const server = createCompanionMcpServer({
    hub, adapter: { host: 'antigravity', entry: () => ({}) },
    loadPaneHtml: async () => '<html lang="en"></html>',
    agentBackend: {
      getState: () => ({ ...hub.getAgentHubState(), activeSnapshot: active }),
      dispatchCommand, dispatchOverlayControl: vi.fn(),
    },
  });
  const client = new Client({ name: 'test', version: '1' }, {
    capabilities: { extensions: { 'io.modelcontextprotocol/ui': {} } },
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  onTestFinished(async () => {
    await client.close();
    await server.close();
  });
  await server.connect(b);
  await client.connect(a);
  const { contents: [page] } = await client.readResource({ uri: PANE_RESOURCE_URI });
  const view = /data-view="([^"]+)"/.exec('text' in page ? page.text : '')?.[1];
  const replay = (lines: string[]) => client.callTool({
    name: 'duetsub_library', arguments: { view, request: { op: 'replay', id, lines } },
  });

  expect(await replay([second, third])).toMatchObject({ _meta: { duetsub: { played: true } } });
  expect(reads).toHaveLength(1);
  expect(reads[0]).toHaveBeenCalledTimes(1);
  expect(dispatchCommand).toHaveBeenCalledExactlyOnceWith(
    { action: 'seek-to', timeMs: 2000 },
    { targetTabId: episode.tabId, expectedEpisodeKey: episode.episodeKey,
      expectedContentGeneration: 3, expectedSelectionGeneration: 5 },
  );
  dispatchCommand.mockClear();

  dispatchCommand.mockResolvedValueOnce({ ...ack, ok: false });
  expect(await replay([second, third])).toMatchObject({
    isError: true, _meta: { duetsubError: '播放位置已变化，请重试' },
  });
  expect(reads).toHaveLength(2);
  expect(reads[1]).toHaveBeenCalledTimes(1);
  expect(dispatchCommand).toHaveBeenCalledTimes(1);
  dispatchCommand.mockClear();

  const expired = { isError: true, _meta: { duetsubError: '引用已失效' } };
  for (const invalid of [[third, first], [second, second], ['cue-2']]) {
    expect(await replay(invalid)).toMatchObject(expired);
  }
  for (active of [
    { ...episode, lines: episode.lines.filter(line => line.id !== 'cue-4') },
    { ...episode, lines: episode.lines.map(line => line.id === 'cue-4' ? { ...line, endMs: 4888 } : line) },
    { ...episode, topLang: 'fr' },
    { ...episode, episodeKey: 'different' },
  ]) {
    expect(await replay([second, third])).toMatchObject({
      isError: true, _meta: { duetsubError: '请先打开原剧集并切回相同字幕。无法确认时不会跳播。' },
    });
  }
  active = episode;
  await deleteExcerpt(id, dir);
  expect(await replay([second, third])).toMatchObject(expired);
  expect(dispatchCommand).not.toHaveBeenCalled();
});
