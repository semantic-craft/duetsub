import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { publishStaged } from './publish-staged.mjs';

export const EXPECTED_EXTENSION_ID = 'nopbidmmkeonplhniidecfeibhnanmig';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..');
const realRepoRoot = safeRealpath(repoRoot);

const TEXT_EXTENSIONS = new Set(['.json', '.js', '.mjs', '.cjs', '.html', '.css']);
const ALLOWED_TOP_LEVEL_DIRS = new Set([
  '_locales',
  '_metadata',
  'assets',
  'chunks',
  'content-scripts',
  'icons',
]);
const ALLOWED_TOP_LEVEL_FILE_RE =
  /^(?:manifest\.json|\.DS_Store|[^./\\][^/\\]*\.(?:html|js|mjs|cjs|css))$/u;

function safeRealpath(targetPath) {
  try {
    return realpathSync(targetPath);
  } catch {
    return targetPath;
  }
}

export function defaultChromeDir(
  platform = process.platform,
  env = process.env,
  homeDir = os.homedir(),
) {
  const p = platform === 'win32' ? path.win32 : path.posix;
  if (platform === 'darwin') {
    return p.join(homeDir, 'Library', 'Application Support', 'DuetSub', 'Chrome');
  }
  if (platform === 'win32') {
    const base = env.LOCALAPPDATA?.trim() || p.join(homeDir, 'AppData', 'Local');
    return p.join(base, 'DuetSub', 'Chrome');
  }
  const base = env.XDG_DATA_HOME?.trim() || p.join(homeDir, '.local', 'share');
  return p.join(base, 'duetsub', 'chrome-mv3');
}

export function extensionId(publicKey) {
  return createHash('sha256')
    .update(Buffer.from(publicKey, 'base64'))
    .digest('hex')
    .slice(0, 32)
    .replace(/[0-9a-f]/gu, (digit) =>
      String.fromCharCode('a'.charCodeAt(0) + Number.parseInt(digit, 16)),
    );
}

function parseArgs(argv) {
  const opts = {
    installOnly: false,
    dryRun: false,
    force: false,
    target: null,
    source: null,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--install-only') {
      opts.installOnly = true;
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--force') {
      opts.force = true;
    } else if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--target' || arg.startsWith('--target=')) {
      const val = arg === '--target' ? argv[++i] : arg.slice('--target='.length);
      if (!val || !val.trim() || (arg === '--target' && val.startsWith('-'))) {
        throw new Error('--target requires a non-empty directory path');
      }
      opts.target = val.trim();
    } else if (arg === '--source' || arg.startsWith('--source=')) {
      const val = arg === '--source' ? argv[++i] : arg.slice('--source='.length);
      if (!val || !val.trim() || (arg === '--source' && val.startsWith('-'))) {
        throw new Error('--source requires a non-empty directory path');
      }
      opts.source = val.trim();
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return opts;
}

function isDarwinRootSystemSymlink(candidatePath) {
  if (process.platform !== 'darwin') return false;
  if (candidatePath !== '/tmp' && candidatePath !== '/var' && candidatePath !== '/etc') {
    return false;
  }
  try {
    return readlinkSync(candidatePath) === `private${candidatePath}`;
  } catch {
    return false;
  }
}

function assertNoSymlinkAncestors(targetPath) {
  const parentDir = path.dirname(targetPath);
  if (parentDir === targetPath) {
    throw new Error(`Refusing to install at filesystem root: ${targetPath}`);
  }

  const parsed = path.parse(parentDir);
  const rest = parentDir.slice(parsed.root.length);
  const segments = rest.split(path.sep).filter(Boolean);

  let current = parsed.root;
  for (let i = 0; i < segments.length; i += 1) {
    current = path.join(current, segments[i]);
    const stat = lstatSync(current, { throwIfNoEntry: false });
    if (!stat) break;
    if (stat.isSymbolicLink()) {
      if (i === 0 && isDarwinRootSystemSymlink(current)) {
        continue;
      }
      throw new Error(`Refusing to install through symlink parent: ${current}`);
    }
    if (!stat.isDirectory()) {
      throw new Error(`Target parent is not a directory: ${current}`);
    }
  }
}

function assertNoPathOverlap(sourceDir, targetDir) {
  const relTarget = path.relative(sourceDir, targetDir);
  if (relTarget === '' || (!relTarget.startsWith('..') && !path.isAbsolute(relTarget))) {
    throw new Error(`Target ${targetDir} cannot be inside source ${sourceDir}`);
  }
  const relSource = path.relative(targetDir, sourceDir);
  if (relSource === '' || (!relSource.startsWith('..') && !path.isAbsolute(relSource))) {
    throw new Error(`Source ${sourceDir} cannot be inside target ${targetDir}`);
  }
}

function isForbiddenRelPath(relPosixPath) {
  return (
    /\.(?:map|pem|key)$/iu.test(relPosixPath) ||
    /(^|\/)\.env(?:\.|$)/iu.test(relPosixPath)
  );
}

function isAllowedManagedEntry(relPosixPath, isDirectory) {
  if (isForbiddenRelPath(relPosixPath)) return false;

  const segments = relPosixPath.split('/');
  const [top, ...rest] = segments;

  if (rest.length === 0) {
    return isDirectory ? ALLOWED_TOP_LEVEL_DIRS.has(top) : ALLOWED_TOP_LEVEL_FILE_RE.test(top);
  }

  if (!ALLOWED_TOP_LEVEL_DIRS.has(top)) return false;

  const leaf = rest[rest.length - 1];
  for (let i = 0; i < rest.length; i += 1) {
    const seg = rest[i];
    if (seg.startsWith('.') && !(i === rest.length - 1 && !isDirectory && seg === '.DS_Store')) {
      return false;
    }
  }

  if (isDirectory) {
    if (top === '_locales') {
      return rest.length === 1 && /^[A-Za-z0-9_-]+$/u.test(rest[0]);
    }
    return true;
  }

  if (leaf === '.DS_Store') return true;

  switch (top) {
    case '_locales':
      return rest.length === 2 && leaf === 'messages.json';
    case '_metadata':
      return /\.json$/iu.test(leaf);
    case 'chunks':
    case 'content-scripts':
      return /\.(?:js|mjs|css)$/iu.test(leaf);
    case 'icons':
      return /\.(?:png|svg|webp|ico)$/iu.test(leaf);
    case 'assets':
      return /\.(?:js|mjs|css|png|svg|webp|ico|woff2?|wasm)$/iu.test(leaf);
    default:
      return false;
  }
}

export function validateManifest(dirPath, { expectedVersion } = {}) {
  const manifestPath = path.join(dirPath, 'manifest.json');
  const manifestStat = lstatSync(manifestPath, { throwIfNoEntry: false });
  if (!manifestStat || !manifestStat.isFile()) {
    throw new Error(`Missing regular manifest.json in ${dirPath}`);
  }

  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (err) {
    throw new Error(`Invalid manifest.json in ${dirPath}: ${err instanceof Error ? err.message : String(err)}`);
  }

  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error('manifest.json must be a JSON object');
  }
  if (manifest.manifest_version !== 3) {
    throw new Error(`manifest_version must be 3, got ${String(manifest.manifest_version)}`);
  }
  if (typeof manifest.key !== 'string' || manifest.key.trim().length === 0) {
    throw new Error('manifest.json is missing required stable manifest.key (do not install a store build)');
  }

  const id = extensionId(manifest.key);
  if (id !== EXPECTED_EXTENSION_ID) {
    throw new Error(
      `manifest.key resolves to extension ID ${id}, expected ${EXPECTED_EXTENSION_ID}`,
    );
  }

  if (typeof manifest.version !== 'string' || manifest.version.trim().length === 0) {
    throw new Error('manifest.json is missing a non-empty version');
  }

  if (expectedVersion !== undefined && manifest.version !== expectedVersion) {
    throw new Error(
      `manifest.json version (${manifest.version}) does not match package.json version (${expectedVersion})`,
    );
  }

  return { version: manifest.version, id };
}

export function isManagedChromeInstall(targetDir) {
  try {
    validateManifest(targetDir);

    const walk = (currentDir) => {
      for (const name of readdirSync(currentDir)) {
        const fullPath = path.join(currentDir, name);
        const stat = lstatSync(fullPath);
        if (stat.isSymbolicLink()) return false;
        if (!stat.isFile() && !stat.isDirectory()) return false;

        const relPosix = path.relative(targetDir, fullPath).replaceAll('\\', '/');
        if (!isAllowedManagedEntry(relPosix, stat.isDirectory())) {
          return false;
        }
        if (stat.isDirectory() && !walk(fullPath)) {
          return false;
        }
      }
      return true;
    };

    return walk(targetDir);
  } catch {
    return false;
  }
}

function checkDestination(targetDir, force) {
  assertNoSymlinkAncestors(targetDir);

  const existing = lstatSync(targetDir, { throwIfNoEntry: false });
  if (!existing || force) return;

  if (existing.isSymbolicLink()) {
    throw new Error(
      `Refusing to overwrite symlink target ${targetDir}; re-run with --force to replace it.`,
    );
  }
  if (!existing.isDirectory() || !isManagedChromeInstall(targetDir)) {
    throw new Error(
      `Refusing to overwrite unmanaged destination ${targetDir}; re-run with --force to replace it.`,
    );
  }
}

function copyAndValidateSource(sourceDir, stageDir) {
  const sourceStat = lstatSync(sourceDir, { throwIfNoEntry: false });
  if (!sourceStat) {
    throw new Error(`Source directory does not exist: ${sourceDir}`);
  }
  if (sourceStat.isSymbolicLink()) {
    throw new Error(`Refusing symlink source directory: ${sourceDir}`);
  }
  if (!sourceStat.isDirectory()) {
    throw new Error(`Source path is not a directory: ${sourceDir}`);
  }

  mkdirSync(stageDir, { recursive: true });

  const copyTree = (currentSrc, currentDest) => {
    for (const name of readdirSync(currentSrc)) {
      const srcPath = path.join(currentSrc, name);
      const destPath = path.join(currentDest, name);
      const relPosix = path.relative(sourceDir, srcPath).replaceAll('\\', '/');
      const stat = lstatSync(srcPath);

      if (stat.isSymbolicLink()) {
        throw new Error(`Symlink in source extension: ${relPosix}`);
      }
      if (isForbiddenRelPath(relPosix)) {
        throw new Error(`Forbidden file in extension source: ${relPosix}`);
      }
      if (stat.isDirectory()) {
        mkdirSync(destPath, { recursive: true });
        copyTree(srcPath, destPath);
      } else if (stat.isFile()) {
        copyFileSync(srcPath, destPath);
      } else {
        throw new Error(`Unsupported file type in extension source: ${relPosix}`);
      }
    }
  };

  copyTree(sourceDir, stageDir);

  // Post-stage audit for symlinks, forbidden files, and checkout path leaks.
  const auditTree = (currentDir) => {
    for (const name of readdirSync(currentDir)) {
      const fullPath = path.join(currentDir, name);
      const relPosix = path.relative(stageDir, fullPath).replaceAll('\\', '/');
      const stat = lstatSync(fullPath);

      if (stat.isSymbolicLink()) {
        throw new Error(`Symlink in staged extension: ${relPosix}`);
      }
      if (isForbiddenRelPath(relPosix)) {
        throw new Error(`Forbidden file in staged extension: ${relPosix}`);
      }
      if (stat.isDirectory()) {
        auditTree(fullPath);
      } else if (stat.isFile()) {
        const ext = path.extname(name).toLowerCase();
        if (TEXT_EXTENSIONS.has(ext)) {
          const text = readFileSync(fullPath, 'utf8');
          if (
            text.includes(repoRoot) ||
            (realRepoRoot !== repoRoot && text.includes(realRepoRoot)) ||
            /\/Volumes\/[^/\s]+/u.test(text)
          ) {
            throw new Error(`Checkout path leak in staged extension: ${relPosix}`);
          }
        }
      }
    }
  };

  auditTree(stageDir);
}

function buildChromeExtension() {
  const npxBin = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  execFileSync(npxBin, ['--no-install', 'wxt', 'build', '-b', 'chrome'], {
    cwd: repoRoot,
    stdio: 'inherit',
  });
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(
      'Usage: node scripts/install-chrome.mjs [--install-only] [--dry-run] [--force] [--target <dir>] [--source <dir>]',
    );
    return;
  }

  const target = path.resolve(
    opts.target ?? (process.env.DUETSUB_CHROME_DIR?.trim() || defaultChromeDir()),
  );
  const hasExplicitSource = opts.source !== null;
  const source = hasExplicitSource
    ? path.resolve(opts.source)
    : path.join(repoRoot, '.output', 'chrome-mv3');

  assertNoPathOverlap(source, target);
  checkDestination(target, opts.force);

  if (!opts.installOnly && !hasExplicitSource) {
    buildChromeExtension();
  }

  const expectedVersion = hasExplicitSource
    ? undefined
    : JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8')).version;

  const parentDir = path.dirname(target);
  let tempDir;
  if (opts.dryRun) {
    tempDir = mkdtempSync(path.join(os.tmpdir(), '.duetsub-chrome-'));
  } else {
    mkdirSync(parentDir, { recursive: true });
    tempDir = mkdtempSync(path.join(parentDir, '.duetsub-chrome-'));
  }
  const stageDir = path.join(tempDir, 'chrome');

  try {
    copyAndValidateSource(source, stageDir);
    const { version, id } = validateManifest(stageDir, { expectedVersion });
    checkDestination(target, opts.force);

    if (opts.dryRun) {
      console.log(`Dry run validated: ${target} (version ${version}, ID ${id})`);
      return;
    }

    publishStaged(stageDir, target);
    console.log(`Installed ${target} (version ${version}, ID ${id})`);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

function isMainModule() {
  if (typeof import.meta.main === 'boolean') {
    return import.meta.main;
  }
  if (
    process.execArgv.some(
      (arg) => arg === '-e' || arg === '--eval' || arg === '-p' || arg === '--print',
    )
  ) {
    return false;
  }
  const entry = process.argv[1];
  if (!entry) return false;
  return safeRealpath(entry) === safeRealpath(fileURLToPath(import.meta.url));
}

if (isMainModule()) {
  try {
    main();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    process.stderr.write(`install-chrome failed: ${message}\n`);
    process.exitCode = 1;
  }
}
