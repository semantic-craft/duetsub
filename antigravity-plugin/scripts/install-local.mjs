import { execFileSync } from 'node:child_process';
import { lstat, mkdir, rm, symlink, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const pluginRoot = path.resolve(scriptDir, '..');
const buildScript = path.join(scriptDir, 'build.mjs');
const force = process.argv.includes('--force');

async function main() {
  execFileSync(process.execPath, [buildScript], { stdio: 'inherit' });

  const pluginsDir = path.join(os.homedir(), '.gemini', 'config', 'plugins');
  await mkdir(pluginsDir, { recursive: true });

  const targetPath = path.join(pluginsDir, 'duetsub-companion');
  let existingStat = null;
  try {
    existingStat = await lstat(targetPath);
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      throw err;
    }
  }

  if (existingStat !== null) {
    if (existingStat.isSymbolicLink()) {
      await unlink(targetPath);
    } else if (force) {
      await rm(targetPath, { recursive: true, force: true });
    } else {
      throw new Error(
        `Refusing to overwrite non-symlink path ${targetPath}; re-run with --force to replace it.`,
      );
    }
  }

  await symlink(pluginRoot, targetPath);
  process.stdout.write(`Linked ${targetPath} -> ${pluginRoot}\n`);
}

await main().catch((err) => {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`install-local failed: ${message}\n`);
  process.exit(1);
});
