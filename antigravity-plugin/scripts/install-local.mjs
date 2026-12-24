import { execFileSync } from 'node:child_process';
import {
  chmodSync, copyFileSync, cpSync, lstatSync, mkdirSync, mkdtempSync,
  readdirSync, readFileSync, renameSync, rmSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { publishStaged } from '../../scripts/publish-staged.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const pluginRoot = path.resolve(scriptDir, '..');
const repoRoot = path.dirname(pluginRoot);
const force = process.argv.includes('--force');
const noCli = process.argv.includes('--no-cli');
const defaultPluginsDir = path.join(os.homedir(), '.gemini', 'config', 'plugins');
const pluginsDir = path.resolve(process.env.DUETSUB_PLUGINS_DIR?.trim() || defaultPluginsDir);
const binDir = path.resolve(process.env.DUETSUB_CLI_BIN_DIR?.trim() || path.join(os.homedir(), '.local', 'bin'));
const plugin = path.join(pluginsDir, 'duetsub-companion');
const cli = path.join(binDir, 'duetsub');
const runtimeFiles = ['plugin.json', 'mcp_config.json', 'dist/server.cjs', 'dist/cli.cjs', 'dist/pane.html'];

function stagePlugin(stage) {
  mkdirSync(path.join(stage, 'dist'), { recursive: true });
  cpSync(path.join(repoRoot, 'companion-core/assets/logo.svg'), path.join(stage, 'assets/logo.svg'));
  for (const name of runtimeFiles) {
    cpSync(path.join(pluginRoot, name), path.join(stage, name));
  }
  for (const entry of readdirSync(stage, { recursive: true, withFileTypes: true })) {
    if (entry.isSymbolicLink()) {
      throw new Error(`Symlink in staged plugin: ${entry.name}`);
    }
  }
  for (const name of runtimeFiles) {
    const text = readFileSync(path.join(stage, name), 'utf8');
    if (text.includes(repoRoot) || /\/Volumes\/[^/\s]+/u.test(text)) {
      throw new Error(`Local path in staged plugin: ${name}`);
    }
  }
  chmodSync(path.join(stage, 'dist/cli.cjs'), 0o755);
  if (pluginsDir === defaultPluginsDir && process.env.SKIP_AGY_VALIDATE !== '1') {
    execFileSync('agy', ['plugin', 'validate', '--strict', stage], { stdio: 'inherit' });
  }
}

function isManagedPlugin(stage) {
  try {
    // A manifest alone also matches source checkouts. Require a complete
    // runtime and refuse to discard any files outside the staged layout.
    const files = new Set();
    for (const entry of readdirSync(plugin, { recursive: true, withFileTypes: true })) {
      const name = path.relative(plugin, path.join(entry.parentPath, entry.name));
      const expected = lstatSync(path.join(stage, name));
      if (entry.isFile() && expected.isFile()) files.add(name);
      else if (!entry.isDirectory() || !expected.isDirectory()) return false;
    }
    if (!runtimeFiles.every((name) => files.has(name))) return false;
    const manifest = JSON.parse(readFileSync(path.join(plugin, 'plugin.json'), 'utf8'));
    return manifest.name === 'duetsub-companion';
  } catch {
    return false;
  }
}

function checkDestinations(stage) {
  if (force) return;
  const current = lstatSync(plugin, { throwIfNoEntry: false });
  const managed = current?.isDirectory() && isManagedPlugin(stage);
  if (current && !current.isSymbolicLink() && !managed) {
    throw new Error(`Refusing to overwrite ${plugin}; re-run with --force to replace it.`);
  }
  if (noCli) return;
  const binary = lstatSync(cli, { throwIfNoEntry: false });
  if (!binary || binary.isSymbolicLink()) return;
  if (binary.isFile()) {
    const contents = readFileSync(cli);
    if (contents.equals(readFileSync(path.join(stage, 'dist/cli.cjs')))) return;
    if (managed && contents.equals(readFileSync(path.join(plugin, 'dist/cli.cjs')))) return;
  }
  throw new Error(`Refusing to overwrite ${cli}; re-run with --force to replace it.`);
}

function main() {
  if (!process.argv.includes('--install-only')) execFileSync(process.execPath, [path.join(scriptDir, 'build.mjs')], { stdio: 'inherit' });
  mkdirSync(pluginsDir, { recursive: true });
  const temp = mkdtempSync(path.join(pluginsDir, '.duetsub-'));
  const stage = path.join(temp, 'duetsub-companion');
  let binTemp;
  try {
    stagePlugin(stage);
    checkDestinations(stage);
    if (!noCli) {
      mkdirSync(binDir, { recursive: true });
      binTemp = mkdtempSync(path.join(binDir, '.duetsub-'));
      const copy = path.join(binTemp, 'duetsub');
      copyFileSync(path.join(stage, 'dist/cli.cjs'), copy);
      chmodSync(copy, 0o755);
    }

    publishStaged(stage, plugin);
    if (binTemp) {
      try {
        publishStaged(path.join(binTemp, 'duetsub'), cli);
      } catch (err) {
        // Undo the plugin publish if the second filesystem rejects the CLI.
        if (lstatSync(stage, { throwIfNoEntry: false })) publishStaged(stage, plugin);
        else renameSync(plugin, stage);
        throw err;
      }
    }
    console.log(`Installed ${plugin}`);
    if (binTemp) console.log(`Installed ${cli}`);
  } finally {
    rmSync(temp, { recursive: true, force: true });
    if (binTemp) rmSync(binTemp, { recursive: true, force: true });
  }
}

try {
  main();
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`install-local failed: ${message}\n`);
  process.exitCode = 1;
}
