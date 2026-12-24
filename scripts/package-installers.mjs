// GitHub downloads reuse the local installers. Marketplace upload ZIPs have a different layout.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const output = resolve(root, '.output');
const read = (name) => readFileSync(resolve(root, name));
const release = JSON.parse(read('package.json')).version;
mkdirSync(output, { recursive: true });

for (const client of ['antigravity', 'codex']) {
  const plugin = client + '-plugin';
  const name = `duetsub-${release}-${client}-installer`;
  const codex = client === 'codex';
  assert.equal(JSON.parse(read(plugin + '/plugin.json')).version, release);
  const files = [
    'LICENSE', 'scripts/publish-staged.mjs', 'companion-core/assets/logo.svg',
    ...(codex ? ['.agents/plugins/marketplace.json'] : []),
    ...[
      'plugin.json', 'scripts/install-local.mjs', 'dist/server.cjs', 'dist/pane.html',
      ...(codex
        ? ['mcp.json', 'skills/duetsub/SKILL.md', 'dist/card.html', 'server/stdio.c', 'scripts/build-stdio.mjs']
        : ['mcp_config.json', 'dist/cli.cjs']),
    ].map((file) => plugin + '/' + file),
  ];
  const tmp = mkdtempSync(resolve(output, '.installer-'));
  try {
    const add = (file, bytes) => {
      assert(!bytes.includes(root), 'Checkout path in ' + file);
      const path = resolve(tmp, name, file);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, bytes);
    };
    for (const file of files) add(file, read(file));
    add('README.md', read(plugin + '/README.md'));
    add('install.mjs', [
      "process.argv.push('--install-only');",
      ...(codex ? ["await import('./codex-plugin/scripts/build-stdio.mjs');"] : []),
      `await import('./${plugin}/scripts/install-local.mjs');`,
      '',
    ].join('\n'));
    const archive = name + '.zip';
    execFileSync('zip', ['-qrX', archive, name], { cwd: tmp });
    execFileSync('unzip', ['-tq', archive], { cwd: tmp });
    renameSync(resolve(tmp, archive), resolve(output, archive));
    console.log(archive);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
