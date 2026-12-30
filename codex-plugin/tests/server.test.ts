import { expect, it, onTestFinished, vi } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { buildSync } from 'esbuild';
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

const stdio = resolve(import.meta.dirname, '../server/stdio.c');

it.runIf(process.platform === 'darwin')('returns from serve with no live or zombie children', async () => {
  const probe = await temporaryLibrary();
  execFileSync('cc', ['-x', 'c', '-', '-o', probe], { input: `
    #define main relay_main
    #include "${stdio}"
    #undef main
    int main(void) {
      char *args[] = { NULL, "/usr/bin/true", "", "" };
      serve(STDOUT_FILENO, args);
      return waitpid(-1, NULL, WNOHANG) == -1 && errno == ECHILD ? 0 : 1;
    }
  ` });
  execFileSync(probe);
});

const handshake = '{"jsonrpc":"2.0","id":42,"method":"ping"}\n';

const relayTest = it.extend('relay', { scope: 'file' }, ({}, { onCleanup }) => {
  const buildDir = mkdtempSync(resolve(tmpdir(), 'duetsub-relay-'));
  onCleanup(() => rmSync(buildDir, { recursive: true, force: true }));
  const relay = resolve(buildDir, 'relay');
  execFileSync('cc', ['-Wall', '-Wextra', '-Werror', '-x', 'c', '-', '-o', relay], { input: `
    #include <errno.h>
    #include <stdio.h>
    #include <stdlib.h>
    #include <sys/socket.h>
    #include <unistd.h>
    static int injected(int fd, const struct sockaddr *addr, socklen_t len) {
      static int calls;
      const char *failures = getenv("FAILURES");
      if (!failures) return connect(fd, addr, len);
      write(2, "+", 1);
      if (++calls <= atoi(failures)) { errno = EAGAIN; return -1; }
      return dup2(3, fd) < 0 ? -1 : 0;
    }
    static ssize_t traced(int fd, const char *buf, size_t len) {
      ssize_t n = write(fd, buf, len);
      if (fd > 2 && n > 0 && getenv("TRACE")) {
        FILE *trace = fopen(getenv("TRACE"), "a");
        fwrite(buf, 1, n, trace);
        fclose(trace);
      }
      return n;
    }
    #define connect injected
    #define write traced
    #include "${stdio}"
  ` });
  buildSync({
    platform: 'node', bundle: true, outfile: relay + '.cjs',
    stdin: { resolveDir: import.meta.dirname, contents: `
      import { shareCodex } from '../server/shared';
      const fs = require('node:fs');
      const { HOME, MODE } = process.env;
      const marker = HOME + '.pid';
      const first = !fs.existsSync(marker);
      if (first) fs.writeFileSync(marker, String(process.pid));
      if (first && MODE === 'idle') {
        // Pause the real idle callback before unlink until a handshake is queued.
        const unlink = fs.unlinkSync;
        fs.unlinkSync = path => {
          fs.writeFileSync(HOME + '.idle', '');
          const wait = new Int32Array(new SharedArrayBuffer(4));
          const limit = Date.now() + 2000;
          while (!fs.existsSync(HOME + '.sent') && Date.now() < limit)
            Atomics.wait(wait, 0, 0, 5);
          unlink(path);
        };
      }
      shareCodex(() => ({
        async connect(transport) {
          transport.onmessage = ({ id }) => {
            if (first && MODE === 'exit') process.exit(0);
            transport.send({ jsonrpc: '2.0', id, result: {
              pid: process.pid, ppid: process.ppid,
              probe: process.env.DUETSUB_NO_FAST_PROBE, heartbeat: process.env.DUETSUB_NO_LAZY_HEARTBEAT,
            } });
          };
          await transport.start();
        },
        async close() {},
      }), () => process.exit(0));
    ` },
  });
  return relay;
}).runIf(process.platform === 'darwin');

function launch(relay: string, env: NodeJS.ProcessEnv) {
  const child = spawn(relay, [process.execPath, relay + '.cjs', 'a'.repeat(24)], {
    env: { DUETSUB_SHARED_IDLE_MS: '50', ...env },
    stdio: env.FAILURES ? ['pipe', 'pipe', 'pipe', 'pipe'] : 'pipe',
  });
  onTestFinished(() => { if (child.exitCode === null) child.kill(); });
  child.stdin.write(handshake);
  return child;
}

relayTest('retries a transient connect once and stops after a second failure', async ({ relay }) => {
  for (const failures of [1, 2]) {
    const child = launch(relay, { HOME: relay, FAILURES: String(failures) });
    let attempts = '', reply = '';
    child.stderr.on('data', chunk => { attempts += chunk; });
    child.stdout.on('data', chunk => { reply += chunk; child.stdin.end(); });
    const peer = child.stdio[3] as import('node:stream').Duplex;
    peer.pipe(peer);
    expect((await once(child, 'close'))[0]).toBe(failures === 1 ? 0 : 1);
    expect(attempts).toBe('++');
    expect(reply).toBe(failures === 1 ? handshake : '');
  }
});

async function sharedRelay(relay: string, mode: 'exit' | 'idle' | 'config') {
  const home = await temporaryLibrary();
  async function open(env = {}) {
    const child = launch(relay, { HOME: home, MODE: mode, ...env });
    const lines = createInterface({ input: child.stdout });
    const exited = once(child, 'exit');
    let error = '';
    child.stderr.on('data', (chunk) => { error += chunk; });
    const [line] = await Promise.race([once(lines, 'line'), once(child, 'close')]);
    expect(typeof line, error).toBe('string');
    const { id, result } = JSON.parse(line);
    expect(id).toBe(42);
    expect(result.ppid).not.toBe(child.pid);
    return { result, async close() {
      child.stdin.end();
      expect((await exited)[0]).toBe(0);
    } };
  }
  return { open, home };
}

const gone = (pid: number) => vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrowError(/ESRCH/));

relayTest('replays a lost handshake once after the shared listener exits', async ({ relay }) => {
  const { open, home } = await sharedRelay(relay, 'exit');
  const client = await open();
  await gone(Number(readFileSync(home + '.pid', 'utf8')));
  await client.close();
  await gone(client.result.pid);
});

relayTest('replays a handshake queued during idle shutdown exactly once', async ({ relay }) => {
  const { open, home } = await sharedRelay(relay, 'idle');
  const first = await open();
  await first.close();
  await vi.waitFor(() => expect(existsSync(home + '.idle')).toBe(true));
  const next = await open({ TRACE: home + '.sent' });
  expect(readFileSync(home + '.sent', 'utf8')).toBe(handshake.repeat(2));
  expect(next.result.pid).not.toBe(first.result.pid);
  await next.close();
  await Promise.all([gone(first.result.pid), gone(next.result.pid)]);
});

relayTest('isolates rollback settings while the original daemon stays live', async ({ relay }) => {
  const { open } = await sharedRelay(relay, 'config');
  const original = await open();
  const probe = await open({ DUETSUB_NO_FAST_PROBE: '1' });
  const heartbeat = await open({ DUETSUB_NO_LAZY_HEARTBEAT: '1' });
  const again = await open();
  expect(probe.result.probe).toBe('1');
  expect(heartbeat.result.heartbeat).toBe('1');
  expect(again.result.pid).toBe(original.result.pid);
  const clients = [original, probe, heartbeat];
  expect(new Set(clients.map(c => c.result.pid)).size).toBe(3);
  await again.close();
  await Promise.all(clients.map(c => c.close()));
  await Promise.all(clients.map(c => gone(c.result.pid)));
});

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
