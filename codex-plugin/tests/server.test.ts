import { expect, it, onTestFinished, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CompanionHub } from '../../companion-core/server/hub';
import {
  createCompanionMcpServer,
  PANE_RESOURCE_URI,
} from '../../companion-core/server/mcp-server';
import { codex } from '../server/host';
import { cite, excerptDirectory, readCitation, saveExcerpt } from '../../companion-core/server/excerpts';
import { episode, temporaryLibrary } from '../../companion-core/tests/excerpt-fixture';
import { registerSettings } from '../server/settings';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
async function connect(server: McpServer) {
  const client = new Client(
    { name: 'Codex', version: '1' },
    { capabilities: { extensions: { 'io.modelcontextprotocol/ui': {} } } },
  );
  const [a, b] = InMemoryTransport.createLinkedPair();
  onTestFinished(async () => {
    await client.close();
    await server.close();
  });
  await server.connect(b);
  await client.connect(a);
  return client;
}
it('advertises independent Codex entrypoints, loopback only for live views and no credentials for card views', async () => {
  const hub = new CompanionHub({ sessionFilePath: null });
  const client = await connect(
    createCompanionMcpServer({
      hub,
      adapter: codex,
      loadPaneHtml: async () => '<html lang="en"></html>',
    }),
  );
  expect(client.getServerCapabilities()?.extensions).toMatchObject({
    'openai/mentions': { searchTool: 'search_mentions' },
    'openai/settings': { readTool: 'settings.read' },
  });
  const { tools } = await client.listTools();
  for (const [name, type] of [
    ['duetsub_workspace', 'global'],
    ['open_duetsub_pane', 'thread'],
  ]) {
    expect(tools.find((t) => t.name === name)?._meta).toMatchObject({
      'openai/ui': { entrypoints: [{ type }] },
    });
    expect((await client.callTool({ name, arguments: {} })).isError).toBeFalsy();
  }
  for (const card of [false, true]) {
    const {
      contents: [page],
    } = await client.readResource({
      uri: card ? 'ui://duetsub-companion/card.html' : PANE_RESOURCE_URI,
    });
    const meta = page._meta?.['openai/ui'];
    expect(meta).toEqual({
      preferredDisplayMode: card ? 'inline' : 'fullscreen',
      availableDisplayModes: [card ? 'inline' : 'fullscreen'],
      ...(card ? {} : { permissions: { loopbackNetwork: {} } }),
    });
    const view = /data-view="([^"]+)"/.exec('text' in page ? page.text : '')?.[1];
    const boot = await client.callTool({ name: 'duetsub_bootstrap', arguments: { view } });
    expect(Boolean(boot.isError)).toBe(card);
    expect(JSON.stringify(boot)).not.toContain(hub.getBootstrapPayload().sessionToken);
  }
});
it('shows only cited lines and grants the card view only cited replay', async () => {
  const home = await temporaryLibrary();
  vi.stubEnv('HOME', home);
  onTestFinished(() => { vi.unstubAllEnvs(); });
  const dir = excerptDirectory(home);
  expect(excerptDirectory()).toBe(dir);
  const { id, refs } = cite(await saveExcerpt(episode, ['cue-0', 'cue-2'], dir));
  const hub = new CompanionHub({ sessionFilePath: null });
  vi.spyOn(hub, 'getAgentHubState').mockReturnValue({
    ...hub.getAgentHubState(), activeSnapshot: episode,
  });
  const dispatch = vi.spyOn(hub, 'dispatchLocalCommand').mockResolvedValue({
    version: 1, type: 'command-ack', cmdId: 'seek', ok: true, handledAtEpochMs: 1,
  });
  const client = await connect(createCompanionMcpServer({
    hub, adapter: codex, loadPaneHtml: async () => '<html lang="en"></html>',
  }));
  const uri = 'ui://duetsub-companion/card.html';
  const { tools } = await client.listTools();
  expect(tools.find((tool) => tool.name === 'duetsub_card')?._meta).toMatchObject({
    ui: { resourceUri: uri },
  });
  const card = (lines?: string[]) => client.callTool({ name: 'duetsub_card', arguments: { id, lines } });
  expect((await card()).isError).toBe(true);
  expect((await card([refs[1], refs[0]])).isError).toBe(true);
  expect((await card([refs[1]]))._meta?.duetsub).toMatchObject({
    id, refs: [refs[1]], lines: [{ id: 'cue-2' }],
  });

  const { contents: [page] } = await client.readResource({ uri });
  const view = /data-view="([^"]+)"/.exec('text' in page ? page.text : '')?.[1];
  const library = (request: object) => client.callTool({
    name: 'duetsub_library', arguments: { view, request },
  });
  for (const request of [{ op: 'list' }, { op: 'delete', id, confirmed: true }]) {
    expect(await library(request)).toMatchObject({
      isError: true, _meta: { duetsubError: 'Desktop view required' },
    });
  }
  expect(await library({ op: 'replay', id })).toMatchObject({
    isError: true, _meta: { duetsubError: '引用不完整' },
  });
  expect(await library({ op: 'replay', id, lines: ['cue-2'] })).toMatchObject({
    isError: true, _meta: { duetsubError: '引用已失效' },
  });
  expect(dispatch).not.toHaveBeenCalled();
  expect(await library({ op: 'replay', id, lines: [refs[1]] })).toMatchObject({
    _meta: { duetsub: { played: true } },
  });
  expect(dispatch).toHaveBeenCalledExactlyOnceWith(
    { action: 'seek-to', timeMs: 2000 }, expect.objectContaining({ targetTabId: episode.tabId }),
  );
});

it('round trips only validated display choices through a separate instance', async () => {
  const file = await temporaryLibrary();
  async function create() {
    const server = new McpServer({ name: 'test', version: '1' });
    registerSettings(server, file);
    return connect(server);
  }
  const first = await create();
  const set = { topLanguage: 'zh', mode: 'top-only', dockEnabled: false };
  expect(
    (await first.callTool({ name: 'settings.update', arguments: { set } })).structuredContent,
  ).toMatchObject({ values: set });
  expect(
    (await first.callTool({ name: 'settings.update', arguments: { set: { translate: true } } }))
      .isError,
  ).toBe(true);
  expect(
    (await (await create()).callTool({ name: 'settings.read', arguments: {} })).structuredContent,
  ).toMatchObject({ values: set });
});
it('cannot expand an attached subset using a guessed cue ID, original UUID or reordered references', async () => {
  const dir = await temporaryLibrary();
  const original = cite(await saveExcerpt(episode, ['cue-0', 'cue-1', 'cue-2', 'cue-3'], dir));
  const [a, , c, d] = original.refs;
  const selected = await readCitation(original.id, [a, c, d], dir);
  expect(selected?.lines.map((l) => l.id)).toEqual(['cue-0', 'cue-2', 'cue-3']);
  for (const refs of [[], [a, 'cue-1', c, d], [a, a], [d, c]])
    expect(await readCitation(original.id, refs, dir)).toBeNull();
});

it('localizes native settings and view errors per request without changing saved choices', async () => {
  const server = new McpServer({ name: 'test', version: '1' });
  registerSettings(server, await temporaryLibrary());
  const client = await connect(server);
  const hub = new CompanionHub({ sessionFilePath: null });
  const panel = await connect(createCompanionMcpServer({
    hub, adapter: codex, loadPaneHtml: async () => '<html lang="en"></html>',
  }));
  for (const [tag, title, message] of [
    ['ja-JP', '下段の言語', 'デスクトップアプリで開いてください'],
    ['ko-KR', '아래쪽 자막 언어', '데스크톱 앱에서 열어 주세요'],
    ['zh-CN', '次行语言', 'Desktop view required'],
  ]) {
    const _meta = { 'openai/locale': tag };
    const settings = await client.callTool({ name: 'settings.read', arguments: {}, _meta });
    expect(settings.structuredContent).toMatchObject({
      schema: { properties: { bottomLanguage: { title } } },
      values: { topLanguage: '', bottomLanguage: '' },
    });
    const rejected = await panel.callTool({ name: 'duetsub_bootstrap', arguments: {}, _meta });
    expect(rejected).toMatchObject({
      isError: true, content: [{ type: 'text', text: message }],
      _meta: { duetsubError: 'Desktop view required' },
    });
  }
});
