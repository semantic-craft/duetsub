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
    expect(entry.args[0]).toBe(join(base, 'dist/server.cjs'));
    expect(existsSync(entry.args[0])).toBe(true);
    writeFileSync(join(base, 'keep'), 'mine');
    expect(install).toThrow(/Unmanaged/);
    expect(readFileSync(join(base, 'keep'), 'utf8')).toBe('mine');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
