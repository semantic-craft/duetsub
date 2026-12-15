import { execFileSync } from 'node:child_process';
import { lstat, mkdir, rm, symlink, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const pluginRoot = path.resolve(scriptDir, '..');
const buildScript = path.join(scriptDir, 'build.mjs');
const force = process.argv.includes('--force');
const noCli = process.argv.includes('--no-cli');

async function replaceSymlink(linkPath, destination) {
  let existingStat = null;
  try {
    existingStat = await lstat(linkPath);
  } catch (err) {
    if (err?.code !== 'ENOENT') {
      throw err;
    }
  }

  if (existingStat !== null) {
    if (existingStat.isSymbolicLink()) {
      await unlink(linkPath);
    } else if (force) {
      await rm(linkPath, { recursive: true, force: true });
    } else {
      throw new Error(
        `Refusing to overwrite non-symlink path ${linkPath}; re-run with --force to replace it.`,
      );
    }
  }

  await symlink(destination, linkPath);
}

async function main() {
  execFileSync(process.execPath, [buildScript], { stdio: 'inherit' });

  const pluginsDir =
    process.env.DUETSUB_PLUGINS_DIR?.trim() ||
    path.join(os.homedir(), '.gemini', 'config', 'plugins');
  await mkdir(pluginsDir, { recursive: true });

  const targetPath = path.join(pluginsDir, 'duetsub-companion');
  await replaceSymlink(targetPath, pluginRoot);
  process.stdout.write(`Linked ${targetPath} -> ${pluginRoot}\n`);

  if (!noCli) {
    const cliBinDir =
      process.env.DUETSUB_CLI_BIN_DIR?.trim() ||
      path.join(os.homedir(), '.local', 'bin');
    await mkdir(cliBinDir, { recursive: true });

    const cliDestination = path.join(pluginRoot, 'dist', 'cli.cjs');
    const cliLinkPath = path.join(cliBinDir, 'duetsub');
    await replaceSymlink(cliLinkPath, cliDestination);
    process.stdout.write(`Linked ${cliLinkPath} -> ${cliDestination}\n`);
  }
}

await main().catch((err) => {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`install-local failed: ${message}\n`);
  process.exit(1);
});
