import { it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

it('stages a standalone local marketplace, upgrades and declines unmanaged files', () => {
  const root = mkdtempSync(join(tmpdir(), 'duetsub-install-'));
  const dir = join(root, 'marketplace');
  const install = () =>
    execFileSync(
      process.execPath,
      [resolve(import.meta.dirname, '../scripts/install-local.mjs'), '--stage-only'],
      { env: { ...process.env, DUETSUB_MARKETPLACE_DIR: dir }, stdio: 'pipe' },
    );
  try {
    install();
    install();
    const base = join(dir, 'plugins/duetsub');
    const entry = JSON.parse(readFileSync(join(base, '.mcp.json'), 'utf8')).mcpServers.duetsub;
    expect(entry.args).toContain(join(base, 'dist/server.cjs'));
    expect(existsSync(entry.command)).toBe(true);
    expect(existsSync(entry.args[0])).toBe(true);
    writeFileSync(join(base, 'keep'), 'mine');
    expect(install).toThrow(/Unmanaged/);
    expect(readFileSync(join(base, 'keep'), 'utf8')).toBe('mine');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';

it.runIf(process.platform === 'darwin')(
  'shares a single session owner across 33 independent conversations and exits with the last',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'duetsub-concurrent-'));
    const dir = join(root, 'marketplace');
    const clients: Client[] = [];
    try {
      execFileSync(
        process.execPath,
        [resolve(import.meta.dirname, '../scripts/install-local.mjs'), '--stage-only'],
        { env: { ...process.env, DUETSUB_MARKETPLACE_DIR: dir }, stdio: 'pipe' },
      );
      const entry = JSON.parse(readFileSync(join(dir, 'plugins/duetsub/.mcp.json'), 'utf8'))
        .mcpServers.duetsub;
      const tcp = createServer().listen(0, '127.0.0.1');
      await once(tcp, 'listening');
      const port = String((tcp.address() as { port: number }).port);
      tcp.close();
      const session = join(root, 'session.json');
      const socket = '/tmp/duetsub-' + process.getuid!() + '/' + entry.args[2] + '.sock';
      const ui = 'io.modelcontextprotocol/ui';
      async function start(index: number) {
        const client = new Client(
          { name: 'fixture-' + index, version: '1' },
          { capabilities: index === 2 ? {} : { extensions: { [ui]: {} } } },
        );
        clients.push(client);
        await client.connect(
          new StdioClientTransport({
            ...entry,
            env: { HOME: root, DUETSUB_SESSION_FILE: session, DUETSUB_COMPANION_PORT: port },
            stderr: 'pipe',
          }),
        );
        const result = await client.readResource({ uri: 'ui://duetsub-companion/pane.html' });
        const html = result.contents[0];
        return /data-view="([^"]*)"/.exec('text' in html ? html.text : '')?.[1];
      }
      const keys = await Promise.all(Array.from({ length: 33 }, (_, i) => start(i)));
      expect(keys[2]).toBe('');
      expect(new Set(keys).size).toBe(33);
      expect(
        (await clients[1].callTool({ name: 'duetsub_bootstrap', arguments: { view: keys[0] } }))
          .isError,
      ).toBe(true);
      const owner = JSON.parse(readFileSync(session, 'utf8')).pid;
      await clients[0].close();
      const result = await clients[1].callTool({ name: 'duetsub_snapshot', arguments: {} });
      expect(result.structuredContent).toMatchObject({
        ok: true,
        data: { hub: { role: 'primary' } },
      });
      expect(JSON.parse(readFileSync(session, 'utf8')).pid).toEqual(owner);
      await Promise.all(clients.splice(0).map((c) => c.close()));
      for (let i = 0; i < 60 && (existsSync(session) || existsSync(socket)); i++) await wait(100);
      expect(existsSync(socket)).toBe(false);
      expect(existsSync(session)).toBe(false);
    } finally {
      await Promise.allSettled(clients.map((c) => c.close()));
      rmSync(root, { recursive: true, force: true });
    }
  },
  20000,
);
