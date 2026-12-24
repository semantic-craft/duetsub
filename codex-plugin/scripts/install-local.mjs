import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  lstatSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  copyFileSync,
  rmSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { resolve, dirname, relative } from 'node:path';
import { publishStaged } from '../../scripts/publish-staged.mjs';
const root = resolve(import.meta.dirname, '..');
const target = resolve(
  process.env.DUETSUB_MARKETPLACE_DIR || resolve(homedir(), '.local/share/duetsub-marketplace'),
);
if (!process.argv.includes('--install-only'))
  execFileSync(process.execPath, [resolve(root, 'scripts/build.mjs')], { stdio: 'inherit' });
const json = (p) => JSON.parse(readFileSync(p, 'utf8'));
const write = (p, data) => {
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(data, null, 2) + '\n');
};
const marketplace = json(resolve(root, '../.agents/plugins/marketplace.json'));
const manifest = json(resolve(root, 'plugin.json'));
const mcp = json(resolve(root, 'mcp.json'));
const folder = 'plugins/duetsub';
marketplace.plugins[0].source.path = './' + folder;
const relay = process.platform === 'darwin';
const bundle = resolve(target, folder, 'dist/server.cjs');
const buildId = createHash('sha256').update(target);
for (const file of ['server.cjs', 'pane.html', 'card.html'])
  buildId.update(readFileSync(resolve(root, 'dist', file)));
mcp.mcpServers.duetsub = relay
  ? {
      command: resolve(target, folder, 'dist/duetsub-stdio'),
      args: [process.execPath, bundle, buildId.digest('hex').slice(0, 24)],
    }
  : { command: process.execPath, args: [bundle] };
mkdirSync(dirname(target), { recursive: true });
const temp = mkdtempSync(resolve(dirname(target), '.duetsub-stage-'));
try {
  const dest = resolve(temp, folder);
  write(resolve(temp, '.agents/plugins/marketplace.json'), marketplace);
  write(resolve(dest, '.codex-plugin/plugin.json'), {
    name: manifest.name,
    version: manifest.version,
    license: manifest.license,
    description: manifest.description,
    interface: manifest.extensions['com.openai'].interface,
    skills: './skills/',
    mcpServers: './.mcp.json',
  });
  write(resolve(dest, '.mcp.json'), mcp);
  for (const path of [
    'dist/server.cjs',
    'dist/pane.html',
    'dist/card.html',
    ...(relay ? ['dist/duetsub-stdio'] : []),
    'skills/duetsub/SKILL.md',
    'assets/logo.svg',
  ]) {
    const source = resolve(root, path.startsWith('assets/') ? '../antigravity-plugin' : '.', path);
    const out = resolve(dest, path);
    mkdirSync(dirname(out), { recursive: true });
    copyFileSync(source, out);
    if (readFileSync(out, 'utf8').includes(resolve(root, '..')))
      throw Error('Checkout path in ' + path);
  }
  const current = lstatSync(target, { throwIfNoEntry: false });
  if (current) {
    const files = (dir) =>
      readdirSync(dir, { recursive: true, withFileTypes: true })
        .map(
          (e) =>
            (e.isDirectory() ? 'd' : e.isFile() ? 'f' : '?') +
            relative(dir, resolve(e.parentPath, e.name)),
        )
        .sort();
    if (
      !current.isDirectory() ||
      JSON.stringify(files(temp).filter((p) => p !== 'fplugins/duetsub/dist/duetsub-stdio')) !==
        JSON.stringify(files(target).filter((p) => p !== 'fplugins/duetsub/dist/duetsub-stdio')) ||
      json(resolve(target, '.agents/plugins/marketplace.json')).name !== marketplace.name
    )
      throw Error('Unmanaged marketplace, refusing replacement');
  }
  publishStaged(temp, target);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
if (!process.argv.includes('--stage-only')) {
  for (const args of [
    ['marketplace', 'add', target],
    ['add', 'duetsub@duetsub-local'],
  ])
    execFileSync('codex', ['plugin', ...args, '--json'], { stdio: 'inherit' });
}
console.log('Installed ' + target);
