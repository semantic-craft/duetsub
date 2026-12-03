import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { build } from 'esbuild';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { WebSocket } from 'ws';

import { COMPANION_DEFAULT_PORT, COMPANION_STABLE_EXTENSION_ID } from '../../src/companion/protocol';
import { PANE_RESOURCE_URI } from '../server/mcp-server';
import { parsePaneBootstrapPayload } from '../ui/state';

async function getFreePort() {
  const server = createServer();
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const address = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (address === null || typeof address === 'string') throw new Error('Missing loopback port');
  if (address.port === COMPANION_DEFAULT_PORT) return getFreePort();
  return address.port;
}

it('reuses a running stdio Hub and takes over after the owner exits', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'duetsub-mcp-'));
  const clients: Client[] = [];
  const sockets: WebSocket[] = [];
  const sessionFile = path.join(root, 'session.json');
  const bundle = path.join(root, 'server.cjs');
  const paneFile = path.join(root, 'pane.html');
  const bootstrap = async (client: Client) => {
    const result = await client.callTool({ name: 'duetsub_bootstrap', arguments: {} }, undefined, { timeout: 3_000 });
    const payload = parsePaneBootstrapPayload(result.structuredContent);
    if (payload === undefined) throw new Error('Missing bootstrap');
    return payload;
  };
  try {
    await build({
      entryPoints: [fileURLToPath(new URL('../server/index.ts', import.meta.url))],
      outfile: bundle, bundle: true, platform: 'node', format: 'cjs',
      external: ['bufferutil', 'utf-8-validate'],
    });
    await writeFile(paneFile, '<main>DuetSub pane</main>');
    const port = await getFreePort();
    const connect = async () => {
      const client = new Client({ name: 'stdio-test', version: '1' });
      clients.push(client);
      await client.connect(new StdioClientTransport({
        command: process.execPath, args: [bundle], stderr: 'pipe',
        env: {
          DUETSUB_COMPANION_PORT: String(port),
          DUETSUB_SESSION_FILE: sessionFile,
          DUETSUB_PANE_HTML: paneFile,
        },
      }), { timeout: 4_000 });
      return client;
    };
    const primary = await connect();
    const original = await bootstrap(primary);
    const ownerRecord = await readFile(sessionFile, 'utf8');
    const extension = new WebSocket(`ws://127.0.0.1:${port}/ws?role=extension`, {
      origin: `chrome-extension://${COMPANION_STABLE_EXTENSION_ID}`,
    });
    sockets.push(extension);
    const generation = { contentGeneration: 1, selectionGeneration: 0, clockGeneration: 1 };
    await new Promise<void>((resolve, reject) => {
      extension.once('error', reject);
      extension.on('message', (raw) => {
        if (JSON.parse(raw.toString()).type === 'pong') resolve();
      });
      extension.once('open', () => {
        for (const frame of [
          { type: 'session-snapshot', tabId: 42, siteId: 'youtube', title: 'Shared episode',
            episodeKey: 'shared', generation, topLang: 'en', bottomLang: 'zh-Hans', lines: [] },
          { type: 'playback-tick', tabId: 42, generation, timeMs: 3_000, paused: true,
            playbackRate: 1, sentAtEpochMs: Date.now() },
          { type: 'ping', sentAtEpochMs: 1 },
        ]) extension.send(JSON.stringify({ version: 1, ...frame }));
      });
    });

    const follower = await connect();
    const payload = await bootstrap(follower);
    expect(payload).toMatchObject({
      port, sessionToken: original.sessionToken,
      tabList: { activeTabId: 42 },
      activeSnapshot: { episodeKey: 'shared' },
      activeTick: { timeMs: 3_000 },
    });
    const pane = new WebSocket(`${payload.wsUrl}&token=${encodeURIComponent(payload.sessionToken)}`);
    sockets.push(pane);
    await new Promise<void>((resolve, reject) => {
      pane.once('error', reject);
      pane.once('message', (raw) => {
        try {
          expect(JSON.parse(raw.toString())).toMatchObject({ type: 'tab-list', activeTabId: 42 });
          resolve();
        } catch (err) {
          reject(err);
        }
      });
    });
    const tool = await follower.callTool({ name: 'open_duetsub_pane' });
    expect(tool.structuredContent).toEqual({ port, tabCount: 1, activeTabId: 42 });
    const resource = await follower.readResource({ uri: PANE_RESOURCE_URI });
    expect(resource.contents[0]).toMatchObject({
      text: '<main>DuetSub pane</main>',
      _meta: { ui: { csp: { connectDomains: [`ws://127.0.0.1:${port}`, `http://127.0.0.1:${port}`] } } },
    });
    await follower.close();
    expect(await readFile(sessionFile, 'utf8')).toBe(ownerRecord);

    const survivor = await connect();
    await primary.close();
    const [takeover, concurrent] = await Promise.all([bootstrap(survivor), bootstrap(survivor)]);
    expect(takeover).toEqual(concurrent);
    expect(takeover.port).toBe(port);
    expect(takeover.sessionToken).not.toBe(original.sessionToken);
    expect(JSON.parse(await readFile(sessionFile, 'utf8'))).toMatchObject({ port, sessionToken: takeover.sessionToken });
    await survivor.close();
    await expect(stat(sessionFile)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    for (const socket of sockets) socket.terminate();
    await Promise.allSettled(clients.map((client) => client.close()));
    await rm(root, { recursive: true, force: true });
  }
}, 15_000);
