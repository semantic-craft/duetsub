// Package portable desktop plugins separately from machine-specific local installs.
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import pkg from '../package.json' with { type: 'json' };

const root = resolve(import.meta.dirname, '..');
const output = resolve(root, '.output');
const homepage = 'https://github.com/semantic-craft/duetsub';
const logo = './assets/logo.svg';
const schema = 'https://agent-plugins.org/schemas/1.0.0/';
const clients = ['codex', 'antigravity'];
const requested = process.argv.slice(2);
if (requested.length > 1 || (requested.length && !clients.includes(requested[0]))) {
  throw new Error('Usage: node scripts/package-plugins.mjs [codex|antigravity]');
}
mkdirSync(output, { recursive: true });

for (const client of requested.length ? requested : clients) {
  const codex = client === 'codex';
  const src = resolve(root, client + '-plugin');
  const manifest = JSON.parse(readFileSync(resolve(src, 'plugin.json')));
  assert.equal(manifest.version, pkg.version);
  const files = new Map();
  const include = (name, base = src) => files.set(name, readFileSync(resolve(base, name)));
  const json = (name, data) => files.set(name, Buffer.from(JSON.stringify(data, null, 2) + '\n'));
  for (const name of ['README.md', 'dist/server.cjs', 'dist/pane.html']) include(name);
  include('LICENSE', root);
  include('assets/logo.svg', resolve(root, 'companion-core'));
  if (codex) {
    include('dist/card.html');
    include('skills/duetsub/SKILL.md');
    const publisher = 'semantic-craft';
    const description = 'Follow bilingual subtitles beside your work. Select lines, attach them to a draft and ask for a replay card. Search saved excerpts even after closing Chrome.';
    Object.assign(manifest, {
      $schema: schema + 'plugin.schema.json',
      author: { name: publisher, url: homepage },
      homepage, repository: homepage, description,
    });
    const settings = manifest.extensions['com.openai'];
    Object.assign(settings.interface, {
      shortDescription: 'Bilingual subtitles and replay',
      longDescription: description + ' Live playback needs the DuetSub Chrome extension and available captions. Runs locally with Node.js 22 or later. Sending excerpts may share text with the model provider.',
      developerName: publisher,
      capabilities: ['Search subtitles', 'Find saved excerpts', 'Replay selected lines'],
      websiteURL: homepage,
      supportURL: homepage + '/issues',
      privacyPolicyURL: homepage + '/blob/main/PRIVACY.md',
      termsOfServiceURL: homepage + '/blob/main/LICENSE',
      logo, composerIcon: logo,
      defaultPrompt: ['Open the DuetSub panel', '保存した「灯台」のセリフを探して', '현재 영상이 일시 정지 상태인지 알려 줘'],
    });
    const review = JSON.parse(readFileSync(resolve(src, 'review.json')));
    assert.equal(review.test_cases.positive.length, 5);
    assert.equal(review.test_cases.negative.length, 3);
    settings.review = review;
    settings.publication = {
      release_notes: 'Retry a draft attachment without duplicating saved excerpts. Respect removed lines after a lost confirmation, reject stale selections, and read each replayed excerpt once.',
    };
    json('mcp.json', {
      $schema: schema + 'mcp.schema.json',
      mcpServers: {
        duetsub: { type: 'stdio', command: 'node', args: ['${PLUGIN_ROOT}/dist/server.cjs'], cwd: '${PLUGIN_ROOT}' },
      },
    });
  } else {
    include('mcp_config.json');
  }
  json('plugin.json', manifest);

  const temp = mkdtempSync(resolve(output, '.package-'));
  try {
    for (const [name, bytes] of files) {
      assert(!bytes.includes(root), 'Local path in ' + name);
      const path = resolve(temp, name);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, bytes);
    }
    const archive = resolve(temp, 'plugin.zip');
    execFileSync('zip', ['-qX', archive, ...files.keys()], { cwd: temp });
    const entries = execFileSync('unzip', ['-Z1', archive], { encoding: 'utf8' }).trim().split('\n');
    assert.deepEqual(entries.sort(), [...files.keys()].sort());
    execFileSync('unzip', ['-tq', archive]);
    const target = resolve(output, `duetsub-${pkg.version}-${client}.zip`);
    renameSync(archive, target);
    console.log(target);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
