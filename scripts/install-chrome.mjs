import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { publishStaged } from './publish-staged.mjs';

export const EXPECTED_EXTENSION_ID = 'nopbidmmkeonplhniidecfeibhnanmig';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const realRepoRoot = canonicalizePath(repoRoot);
const TEXT_EXTS = new Set(['.json', '.js', '.mjs', '.cjs', '.html', '.css']);
const WXT_DIRS = new Set(['_locales', '_metadata', 'assets', 'chunks', 'content-scripts', 'icon', 'icons']);
const FORBIDDEN_MARKERS = new Set(['.git', 'package.json', 'excerpts']);
const isForbidden = (rel) => /\.(?:map|pem|key)$/iu.test(rel) || /(^|\/)\.env(?:\.|$)/iu.test(rel);
const isPlainObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const assertList = (v, msg) => { if (!Array.isArray(v)) throw new Error(msg); return v; };
const hasPathLeak = (text) =>
  text.includes(repoRoot) || (realRepoRoot !== repoRoot && text.includes(realRepoRoot)) || /\/Volumes\/[^/\s]+/u.test(text);

function canonicalizePath(p) {
  const tail = [];
  for (let cur = path.resolve(p); ; cur = path.dirname(cur)) {
    try { return path.join(fs.realpathSync(cur), ...tail.reverse()); } catch {}
    if (path.dirname(cur) === cur) return path.join(cur, ...tail.reverse());
    tail.push(path.basename(cur));
  }
}

function canonicalTargetEntry(p) {
  const abs = path.resolve(p);
  const parent = path.dirname(abs);
  return parent === abs ? abs : path.join(canonicalizePath(parent), path.basename(abs));
}

export function assertNoPathOverlap(sourceDir, targetDir) {
  const inside = (a, b, r = path.relative(a, b)) => r === '' || (r !== '..' && !r.startsWith(`..${path.sep}`) && !path.isAbsolute(r));
  const [realSrc, realDst] = [canonicalizePath(sourceDir), canonicalTargetEntry(targetDir)];
  if (inside(realSrc, realDst)) throw new Error(`Target ${targetDir} cannot be inside source ${sourceDir}`);
  if (inside(realDst, realSrc)) throw new Error(`Source ${sourceDir} cannot be inside target ${targetDir}`);
}

export function defaultChromeDir(platform = process.platform, env = process.env, homeDir = os.homedir()) {
  if (platform === 'darwin') return path.posix.join(homeDir, 'Library', 'Application Support', 'DuetSub', 'Chrome');
  if (platform === 'linux') return path.posix.join(env.XDG_DATA_HOME?.trim() || path.posix.join(homeDir, '.local', 'share'), 'duetsub', 'chrome-mv3');
  throw new Error(`Unsupported platform "${platform}": install-chrome supports macOS (darwin) and Linux only`);
}

export function extensionId(publicKey) {
  return createHash('sha256').update(Buffer.from(publicKey, 'base64')).digest('hex').slice(0, 32)
    .replace(/[0-9a-f]/gu, (d) => String.fromCharCode(97 + Number.parseInt(d, 16)));
}

export function parseCliArgs(argv) {
  const { values } = parseArgs({
    args: argv, strict: true, allowPositionals: false,
    options: {
      'install-only': { type: 'boolean', default: false }, 'dry-run': { type: 'boolean', default: false },
      force: { type: 'boolean', default: false }, help: { type: 'boolean', short: 'h', default: false },
      target: { type: 'string' }, source: { type: 'string' },
    },
  });
  const dir = (name, val) => {
    if (val === undefined) return null;
    const t = val.trim();
    if (!t || t.startsWith('-')) throw new Error(`--${name} requires a non-empty directory path`);
    return t;
  };
  return { installOnly: values['install-only'], dryRun: values['dry-run'], force: values.force, help: values.help, target: dir('target', values.target), source: dir('source', values.source) };
}

function assertNoSymlinkAncestors(targetPath) {
  const parentDir = path.dirname(targetPath);
  if (parentDir === targetPath) throw new Error(`Refusing to install at filesystem root: ${targetPath}`);
  const { root } = path.parse(parentDir);
  let cur = root;
  for (const [i, seg] of parentDir.slice(root.length).split(path.sep).filter(Boolean).entries()) {
    const st = fs.lstatSync((cur = path.join(cur, seg)), { throwIfNoEntry: false });
    if (!st) break;
    if (st.isSymbolicLink()) {
      if (i === 0 && process.platform === 'darwin' && /^\/(?:tmp|var|etc)$/.test(cur) && fs.readlinkSync(cur) === `private${cur}`) continue;
      throw new Error(`Refusing to install through symlink parent: ${cur}`);
    }
    if (!st.isDirectory()) throw new Error(`Target parent is not a directory: ${cur}`);
  }
}

function normalizeManifestPath(raw, field) {
  const bad = typeof raw !== 'string' || !raw || raw.trim() !== raw || raw.endsWith('/') ||
    /[\\\0]/u.test(raw) || path.posix.isAbsolute(raw) || /^[A-Za-z]:/u.test(raw) || raw.split('/').includes('..');
  const norm = bad ? '' : path.posix.normalize(raw);
  if (bad || !norm || norm === '.' || norm === '..' || norm.startsWith('../')) throw new Error(`Invalid or unsafe manifest path for ${field}: ${String(raw)}`);
  return norm;
}

function extractDeclaredPaths(m) {
  const paths = new Set();
  const add = (raw, field) => paths.add(normalizeManifestPath(raw, field));
  add(m.background?.service_worker, 'background.service_worker');
  add(m.options_ui?.page, 'options_ui.page');
  if (m.action?.default_popup !== undefined) add(m.action.default_popup, 'action.default_popup');
  if (m.icons !== undefined) {
    if (!isPlainObj(m.icons)) throw new Error('Invalid manifest icons');
    Object.values(m.icons).forEach((p) => add(p, 'icons'));
  }
  for (const cs of m.content_scripts === undefined ? [] : assertList(m.content_scripts, 'Invalid content_scripts')) {
    if (!isPlainObj(cs)) throw new Error('Invalid content_scripts entry');
    for (const k of ['js', 'css']) if (cs[k] !== undefined) assertList(cs[k], `Invalid content_scripts.${k}`).forEach((p) => add(p, `content_scripts.${k}`));
  }
  if (m.default_locale !== undefined) {
    if (typeof m.default_locale !== 'string' || !/^[A-Za-z0-9_-]+$/u.test(m.default_locale)) throw new Error('Invalid manifest default_locale');
    add(`_locales/${m.default_locale}/messages.json`, 'default_locale');
  }
  return paths;
}

export function validateManifest(dirPath, { expectedVersion } = {}) {
  const manifestPath = path.join(dirPath, 'manifest.json');
  if (!fs.lstatSync(manifestPath, { throwIfNoEntry: false })?.isFile()) throw new Error(`Missing regular manifest.json in ${dirPath}`);
  const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (!isPlainObj(m)) throw new Error('manifest.json must be a JSON object');
  if (m.manifest_version !== 3) throw new Error(`manifest_version must be 3, got ${String(m.manifest_version)}`);
  if (typeof m.key !== 'string' || !m.key.trim()) throw new Error('manifest.json is missing required stable manifest.key (do not install a store build)');
  const id = extensionId(m.key);
  if (id !== EXPECTED_EXTENSION_ID) throw new Error(`manifest.key resolves to ${id}, expected ${EXPECTED_EXTENSION_ID}`);
  if (typeof m.version !== 'string' || !m.version.trim()) throw new Error('manifest.json is missing version');
  if (expectedVersion !== undefined && m.version !== expectedVersion) throw new Error(`manifest.json version (${m.version}) does not match package.json version (${expectedVersion})`);
  const declaredFiles = extractDeclaredPaths(m);
  for (const rel of declaredFiles) {
    let cur = dirPath;
    const parts = rel.split('/');
    for (const [i, part] of parts.entries()) {
      const st = fs.lstatSync((cur = path.join(cur, part)), { throwIfNoEntry: false });
      if (!st || st.isSymbolicLink() || (i < parts.length - 1 ? !st.isDirectory() : !st.isFile())) throw new Error(`Manifest declared file missing or invalid: ${rel}`);
    }
  }
  return { version: m.version, id, declaredFiles };
}

export function isManagedChromeInstall(targetDir, stageFiles = null) {
  try {
    const root = fs.lstatSync(targetDir, { throwIfNoEntry: false });
    if (!root || root.isSymbolicLink() || !root.isDirectory()) return false;
    const allowedFiles = new Set(['manifest.json', ...validateManifest(targetDir).declaredFiles, ...(stageFiles ?? [])]);
    const allowedDirs = new Set();
    for (const rel of allowedFiles) for (let d = path.posix.dirname(rel); d && d !== '.'; d = path.posix.dirname(d)) allowedDirs.add(d);
    const walk = (dir) => {
      for (const name of fs.readdirSync(dir)) {
        const full = path.join(dir, name);
        const st = fs.lstatSync(full);
        const rel = path.relative(targetDir, full).replaceAll('\\', '/');
        const dsStore = st.isFile() && name === '.DS_Store';
        if (st.isSymbolicLink() || (!st.isFile() && !st.isDirectory()) || FORBIDDEN_MARKERS.has(name)) return false;
        if (isForbidden(rel) || (name.startsWith('.') && !dsStore)) return false;
        const top = rel.split('/')[0];
        if (st.isDirectory()) { if ((!WXT_DIRS.has(top) && !allowedDirs.has(rel)) || !walk(full)) return false; }
        else if (!dsStore && !allowedFiles.has(rel) && !(rel.includes('/') && WXT_DIRS.has(top))) return false;
      }
      return true;
    };
    return walk(targetDir);
  } catch { return false; }
}

function checkDestination(targetDir, force, stageFiles = null, preBuild = false) {
  assertNoSymlinkAncestors(targetDir);
  const existing = fs.lstatSync(targetDir, { throwIfNoEntry: false });
  if (!existing || force) return;
  if (existing.isSymbolicLink()) throw new Error(`Refusing to overwrite symlink target ${targetDir}; re-run with --force to replace it.`);
  const unmanaged = () => new Error(`Refusing to overwrite unmanaged destination ${targetDir}; re-run with --force to replace it.`);
  if (!existing.isDirectory()) throw unmanaged();
  if (preBuild) { try { validateManifest(targetDir); return; } catch { throw unmanaged(); } }
  if (!isManagedChromeInstall(targetDir, stageFiles)) throw unmanaged();
}

function copyAndValidateSource(sourceDir, stageDir) {
  const st0 = fs.lstatSync(sourceDir, { throwIfNoEntry: false });
  if (!st0) throw new Error(`Source directory does not exist: ${sourceDir}`);
  if (st0.isSymbolicLink()) throw new Error(`Refusing symlink source directory: ${sourceDir}`);
  if (!st0.isDirectory()) throw new Error(`Source path is not a directory: ${sourceDir}`);
  if (stageDir) fs.mkdirSync(stageDir, { recursive: true });
  const files = new Set();
  const walk = (srcDir, destDir) => {
    for (const name of fs.readdirSync(srcDir)) {
      const srcPath = path.join(srcDir, name);
      const destPath = destDir ? path.join(destDir, name) : null;
      const rel = path.relative(sourceDir, srcPath).replaceAll('\\', '/');
      const st = fs.lstatSync(srcPath);
      if (st.isSymbolicLink()) throw new Error(`Symlink in extension source: ${rel}`);
      if (st.isFile() && name === '.DS_Store') continue;
      if (isForbidden(rel)) throw new Error(`Forbidden file in extension source: ${rel}`);
      if (st.isDirectory()) { if (destPath) fs.mkdirSync(destPath, { recursive: true }); walk(srcPath, destPath); continue; }
      if (!st.isFile()) throw new Error(`Unsupported file type in extension source: ${rel}`);
      if (TEXT_EXTS.has(path.extname(name).toLowerCase())) {
        const buf = fs.readFileSync(srcPath);
        if (hasPathLeak(buf.toString('utf8'))) throw new Error(`Checkout path leak in extension source: ${rel}`);
        if (destPath) fs.writeFileSync(destPath, buf);
      } else if (destPath) fs.copyFileSync(srcPath, destPath);
      files.add(rel);
    }
  };
  walk(sourceDir, stageDir);
  return files;
}

function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) return console.log('Usage: node scripts/install-chrome.mjs [--install-only] [--dry-run] [--force] [--target <dir>] [--source <dir>]');
  if (process.platform !== 'darwin' && process.platform !== 'linux') defaultChromeDir(process.platform);
  const target = path.resolve(opts.target ?? (process.env.DUETSUB_CHROME_DIR?.trim() || defaultChromeDir()));
  const hasExplicitSource = opts.source !== null;
  const source = hasExplicitSource ? path.resolve(opts.source) : path.join(repoRoot, '.output', 'chrome-mv3');
  assertNoPathOverlap(source, target);
  if (!opts.installOnly && !opts.dryRun && !hasExplicitSource) {
    checkDestination(target, opts.force, null, true);
    execFileSync(process.execPath, [path.join(repoRoot, 'node_modules/wxt/bin/wxt.mjs'), 'build', '-b', 'chrome'], { cwd: repoRoot, stdio: 'inherit' });
  }
  const expectedVersion = hasExplicitSource ? undefined : JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')).version;
  const validate = (dir) => {
    const files = copyAndValidateSource(source, dir);
    const meta = validateManifest(dir ?? source, { expectedVersion });
    checkDestination(target, opts.force, files);
    return meta;
  };
  const pre = validate(null);
  if (opts.dryRun) return console.log(`Dry run validated: ${target} (version ${pre.version}, ID ${pre.id})`);
  const parentDir = path.dirname(target);
  fs.mkdirSync(parentDir, { recursive: true });
  const tempDir = fs.mkdtempSync(path.join(parentDir, '.duetsub-chrome-'));
  const stageDir = path.join(tempDir, 'chrome');
  try {
    const staged = validate(stageDir);
    publishStaged(stageDir, target);
    console.log(`Installed ${target} (version ${staged.version}, ID ${staged.id})`);
  } finally { fs.rmSync(tempDir, { recursive: true, force: true }); }
}

if (import.meta.main) {
  try { main(); } catch (err) {
    process.stderr.write(`install-chrome failed: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  }
}
