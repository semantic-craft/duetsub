import { spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error -- ESM CLI script without .d.ts declarations
import * as rawInstaller from '../scripts/install-chrome.mjs';

interface InstallerModule {
  EXPECTED_EXTENSION_ID: string;
  defaultChromeDir(
    platform?: string,
    env?: Record<string, string | undefined>,
    homeDir?: string,
  ): string;
  extensionId(publicKey: string): string;
  parseCliArgs(argv: string[]): {
    installOnly: boolean;
    dryRun: boolean;
    force: boolean;
    help: boolean;
    target: string | null;
    source: string | null;
  };
  assertNoPathOverlap(sourceDir: string, targetDir: string): void;
  validateManifest(
    dirPath: string,
    opts?: { expectedVersion?: string },
  ): { version: string; id: string; declaredFiles?: Set<string> };
  isManagedChromeInstall(targetDir: string, stageFiles?: Iterable<string> | null): boolean;
}

const installer = rawInstaller as InstallerModule;

const ROOT = path.resolve(import.meta.dirname, '..');
const SCRIPT_PATH = path.join(ROOT, 'scripts', 'install-chrome.mjs');
const EXPECTED_ID = 'nopbidmmkeonplhniidecfeibhnanmig';
const STABLE_PUBLIC_KEY =
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA7hEVXczM1ZeAosF9tWlBUdDhgI+qDrBQZb/xoC03lV3R1ECi9WEH3bdaT/uKwqb4GTF5eFxs05K9acVHl1Lxz/QDJlJy9se965JqLn4q963JDvvgAxAE7XT8CemDgz7CfR5KGYz+VzJybCTrRJHNSV3FGQ94mxJzX3pW2KFU65Q6iVKOVqstqSC90LtCZ3sdmK+T1UxH8xENirtlZoo+sLn/duQn8UEfU/E2PqMLY2lNjq73UpQo6SWanbk1hLZv7ENwOtVw/M1oJbZVE78MgUWrT49AAVGWU/ozkMyfob4byT1N7tEfGmoTx1mRIMhqftHybZlVySQNeeFw9LEFDwIDAQAB';
const WRONG_PUBLIC_KEY = Buffer.from('not-the-duetsub-public-key').toString('base64');

const tempDirs: string[] = [];

function makeTempDir(prefix = 'duetsub-install-chrome-test-'): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFiles(rootDir: string, files: Record<string, string>): void {
  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = path.join(rootDir, relPath);
    mkdirSync(path.dirname(fullPath), { recursive: true });
    writeFileSync(fullPath, content, 'utf8');
  }
}

function listFiles(rootDir: string): string[] {
  return readdirSync(rootDir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      path.relative(rootDir, path.join(entry.parentPath, entry.name)).replaceAll('\\', '/'),
    )
    .sort();
}

function findStageLeftovers(parentDir: string): string[] {
  if (!existsSync(parentDir)) return [];
  return readdirSync(parentDir).filter((name) => name.startsWith('.duetsub-chrome-'));
}

function createValidExtensionDir(
  dir: string,
  options?: {
    version?: string;
    key?: string | null;
    manifestVersion?: number;
    chunkName?: string;
    backgroundCode?: string;
    manifestOverrides?: Record<string, unknown>;
    extraFiles?: Record<string, string>;
  },
): void {
  const manifest: Record<string, unknown> = {
    manifest_version: options?.manifestVersion ?? 3,
    name: '__MSG_extensionName__',
    description: '__MSG_extensionDescription__',
    default_locale: 'en',
    version: options?.version ?? '0.7.0',
    icons: { '16': 'icons/icon-16.png' },
    background: { service_worker: 'background.js' },
    options_ui: { open_in_tab: true, page: 'options.html' },
    content_scripts: [
      { matches: ['https://www.netflix.com/*'], js: ['content-scripts/netflix.js'] },
    ],
    ...(options?.manifestOverrides ?? {}),
  };
  if (options?.key !== null) {
    manifest.key = options?.key ?? STABLE_PUBLIC_KEY;
  }
  const chunkName = options?.chunkName ?? 'chunks/options-AAA111.js';
  writeFiles(dir, {
    'manifest.json': JSON.stringify(manifest, null, 2) + '\n',
    'background.js': options?.backgroundCode ?? 'console.log("duetsub background");\n',
    'options.html': '<!doctype html><html><body>options</body></html>\n',
    [chunkName]: 'export const version = "chunk";\n',
    'content-scripts/netflix.js': 'console.log("netflix");\n',
    '_locales/en/messages.json': JSON.stringify({
      extensionName: { message: 'DuetSub' },
      extensionDescription: { message: 'Dual subtitles' },
    }),
    'icons/icon-16.png': 'png-bytes',
    ...(options?.extraFiles ?? {}),
  });
}

function runInstaller(
  args: string[],
  envOverrides?: Record<string, string | undefined>,
): { status: number | null; stdout: string; stderr: string } {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.DUETSUB_CHROME_DIR;
  if (envOverrides) {
    for (const [key, value] of Object.entries(envOverrides)) {
      if (value === undefined) delete env[key];
      else env[key] = value;
    }
  }
  const res = spawnSync(process.execPath, [SCRIPT_PATH, ...args], {
    cwd: ROOT,
    env,
    encoding: 'utf8',
  });
  return {
    status: res.status,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('scripts/install-chrome.mjs', () => {
  it('wires package.json chrome:install and invokes local wxt.mjs without npx or --mode store', () => {
    const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
      scripts?: Record<string, string>;
    };
    expect(pkg.scripts?.['chrome:install']).toBe('node scripts/install-chrome.mjs');

    const scriptSrc = readFileSync(SCRIPT_PATH, 'utf8');
    expect(scriptSrc).not.toMatch(/\bnpx\b/);
    expect(scriptSrc).not.toContain('--mode store');
    expect(scriptSrc).toContain('wxt.mjs');
    expect(scriptSrc).toContain('import.meta.main');
  });

  it('resolves darwin/linux defaults, rejects win32, and honors --target over DUETSUB_CHROME_DIR', () => {
    expect(installer.EXPECTED_EXTENSION_ID).toBe(EXPECTED_ID);
    expect(installer.defaultChromeDir('darwin', {}, '/Users/alice')).toBe(
      '/Users/alice/Library/Application Support/DuetSub/Chrome',
    );
    expect(installer.defaultChromeDir('linux', {}, '/home/alice')).toBe(
      '/home/alice/.local/share/duetsub/chrome-mv3',
    );
    expect(
      installer.defaultChromeDir('linux', { XDG_DATA_HOME: '/custom/xdg' }, '/home/alice'),
    ).toBe('/custom/xdg/duetsub/chrome-mv3');
    expect(() => installer.defaultChromeDir('win32', {}, 'C:\\Users\\alice')).toThrow(
      /unsupported platform/i,
    );

    const work = makeTempDir();
    const source = path.join(work, 'src');
    const envTarget = path.join(work, 'env-chrome');
    const flagTarget = path.join(work, 'flag-chrome');
    createValidExtensionDir(source);

    const dry = runInstaller(['--source', source, '--target', flagTarget, '--dry-run'], {
      DUETSUB_CHROME_DIR: envTarget,
    });
    expect(dry.status, dry.stderr).toBe(0);
    expect(dry.stdout).toContain(flagTarget);
    expect(dry.stdout).not.toContain(envTarget);
  });

  it('parses valid CLI args and rejects unknown options, missing values, whitespace, and positionals', () => {
    expect(
      installer.parseCliArgs([
        '--install-only',
        '--dry-run',
        '--force',
        '--target',
        ' /tmp/out ',
        '--source=/tmp/src',
      ]),
    ).toEqual({
      installOnly: true,
      dryRun: true,
      force: true,
      help: false,
      target: '/tmp/out',
      source: '/tmp/src',
    });

    for (const badArgs of [
      ['--unknown'],
      ['--target'],
      ['--source'],
      ['--target', '--dry-run'],
      ['--target='],
      ['--target', '   '],
      ['--source', ''],
      ['extra-positional'],
    ]) {
      expect(() => installer.parseCliArgs(badArgs), JSON.stringify(badArgs)).toThrow();
    }

    const unknownRes = runInstaller(['--unknown']);
    expect(unknownRes.status).not.toBe(0);
    expect(unknownRes.stderr).toMatch(/unknown|option/i);

    const missingValRes = runInstaller(['--target']);
    expect(missingValRes.status).not.toBe(0);
    expect(missingValRes.stderr).toMatch(/target|argument|missing/i);
  });

  it('assertNoPathOverlap blocks realpath aliases (/tmp vs /private/tmp) and ..out bypasses', () => {
    const work = makeTempDir();
    const src = path.join(work, 'src');
    mkdirSync(src, { recursive: true });

    // ..out inside source and ..src inside target
    expect(() => installer.assertNoPathOverlap(src, path.join(src, '..out'))).toThrow(/inside/i);
    expect(() => installer.assertNoPathOverlap(path.join(src, '..src'), src)).toThrow(/inside/i);
    expect(() => installer.assertNoPathOverlap(src, src)).toThrow(/inside/i);

    // Disjoint sibling starting with '..' is allowed
    expect(() => installer.assertNoPathOverlap(src, path.join(work, '..out'))).not.toThrow();

    // Symlink alias overlap (/tmp vs /private/tmp on macOS, plus synthetic symlink alias everywhere)
    const aliasParent = makeTempDir();
    const aliasLink = path.join(aliasParent, 'alias');
    symlinkSync(work, aliasLink);
    expect(() =>
      installer.assertNoPathOverlap(path.join(aliasLink, 'src'), path.join(src, 'out')),
    ).toThrow(/inside/i);
    expect(() =>
      installer.assertNoPathOverlap(path.join(src, 'nested'), path.join(aliasLink, 'src')),
    ).toThrow(/inside/i);

    if (process.platform === 'darwin' && existsSync('/tmp') && realpathSync('/tmp') === '/private/tmp') {
      const tmpWork = mkdtempSync('/tmp/duetsub-alias-test-');
      tempDirs.push(tmpWork);
      const tmpSrc = path.join(tmpWork, 'src');
      mkdirSync(tmpSrc, { recursive: true });
      const privateSrc = tmpSrc.replace(/^\/tmp\//, '/private/tmp/');
      expect(() =>
        installer.assertNoPathOverlap(privateSrc, path.join(tmpSrc, 'out')),
      ).toThrow(/inside/i);
      expect(() =>
        installer.assertNoPathOverlap(path.join(tmpSrc, 'out'), privateSrc),
      ).toThrow(/inside/i);
    }

    // End-to-end CLI check for <source>/..out
    createValidExtensionDir(src);
    const cliRes = runInstaller(['--source', src, '--target', path.join(src, '..out')]);
    expect(cliRes.status).not.toBe(0);
    expect(cliRes.stderr).toMatch(/inside/i);
  });

  it('isManagedChromeInstall rejects manifest-only/unrelated top-level files and accepts full + future WXT layouts', () => {
    const work = makeTempDir();

    // 1. manifest.json-only + unrelated index.html / my-app.js (missing declared background.js) -> REJECT
    const manifestOnlyDir = path.join(work, 'manifest-only');
    writeFiles(manifestOnlyDir, {
      'manifest.json': JSON.stringify({
        manifest_version: 3,
        version: '0.7.0',
        key: STABLE_PUBLIC_KEY,
        background: { service_worker: 'background.js' },
        options_ui: { page: 'options.html' },
      }),
      'index.html': '<html>user app</html>\n',
      'my-app.js': 'console.log("user app");\n',
    });
    expect(installer.isManagedChromeInstall(manifestOnlyDir)).toBe(false);

    // 2. Valid declared files PLUS arbitrary top-level index.html / my-app.js -> REJECT
    const pollutedJsDir = path.join(work, 'polluted-js');
    createValidExtensionDir(pollutedJsDir, {
      extraFiles: { 'index.html': '<html>user</html>', 'my-app.js': 'alert(1)' },
    });
    expect(installer.isManagedChromeInstall(pollutedJsDir)).toBe(false);

    // 3. Manifest traversal (..) or absolute path -> REJECT
    const traversalDir = path.join(work, 'traversal');
    createValidExtensionDir(traversalDir, {
      manifestOverrides: { background: { service_worker: '../escape.js' } },
    });
    expect(installer.isManagedChromeInstall(traversalDir)).toBe(false);

    const absPathDir = path.join(work, 'abs-path');
    createValidExtensionDir(absPathDir, {
      manifestOverrides: { options_ui: { page: '/etc/passwd' } },
    });
    expect(installer.isManagedChromeInstall(absPathDir)).toBe(false);

    // 4. Full manifest-declared layout + future WXT icon/ & assets/ & _metadata/ & .DS_Store -> ACCEPT
    const fullFutureDir = path.join(work, 'full-future');
    createValidExtensionDir(fullFutureDir, {
      manifestOverrides: {
        action: { default_popup: 'popup.html' },
        icons: { '16': 'icons/icon-16.png', '32': 'icon/icon-32.png' },
        content_scripts: [
          {
            matches: ['https://www.netflix.com/*'],
            js: ['content-scripts/netflix.js'],
            css: ['content-scripts/netflix.css'],
          },
        ],
      },
      extraFiles: {
        'popup.html': '<!doctype html><html>popup</html>\n',
        'icon/icon-32.png': 'png-32',
        'content-scripts/netflix.css': 'body {}\n',
        'assets/font.woff2': 'woff2',
        '_metadata/verified_contents.json': '{}',
        '.DS_Store': 'junk',
      },
    });
    expect(installer.isManagedChromeInstall(fullFutureDir)).toBe(true);

    // 5. Non-declared top-level file accepted ONLY when present in new stage layout
    const stagedExtraDir = path.join(work, 'staged-extra');
    createValidExtensionDir(stagedExtraDir, {
      extraFiles: { 'offscreen.html': '<!doctype html><html>offscreen</html>\n' },
    });
    expect(installer.isManagedChromeInstall(stagedExtraDir)).toBe(false);
    expect(installer.isManagedChromeInstall(stagedExtraDir, new Set(['offscreen.html']))).toBe(true);
  });

  it('performs fresh install and atomic in-place upgrade over managed Chrome dir with zero leftovers', () => {
    const work = makeTempDir();
    const sourceV1 = path.join(work, 'src-v1');
    const sourceV2 = path.join(work, 'src-v2');
    const parent = path.join(work, 'app-support', 'DuetSub');
    const target = path.join(parent, 'Chrome');

    createValidExtensionDir(sourceV1, {
      version: '0.7.0',
      chunkName: 'chunks/options-V1HASH.js',
      backgroundCode: 'console.log("v1");\n',
    });
    createValidExtensionDir(sourceV2, {
      version: '0.7.1',
      chunkName: 'chunks/options-V2HASH.js',
      backgroundCode: 'console.log("v2");\n',
    });

    const first = runInstaller(['--source', sourceV1], { DUETSUB_CHROME_DIR: target });
    expect(first.status, first.stderr).toBe(0);
    expect(first.stdout).toContain(target);
    expect(first.stdout).toContain('0.7.0');
    expect(first.stdout).toContain(EXPECTED_ID);
    expect(listFiles(target)).toEqual(listFiles(sourceV1));
    expect(readFileSync(path.join(target, 'background.js'), 'utf8')).toBe('console.log("v1");\n');
    expect(findStageLeftovers(parent)).toEqual([]);

    const upgrade = runInstaller(['--source', sourceV2, '--target', target]);
    expect(upgrade.status, upgrade.stderr).toBe(0);
    expect(upgrade.stdout).toContain(target);
    expect(upgrade.stdout).toContain('0.7.1');
    expect(upgrade.stdout).toContain(EXPECTED_ID);
    expect(listFiles(target)).toEqual(listFiles(sourceV2));
    expect(existsSync(path.join(target, 'chunks/options-V1HASH.js'))).toBe(false);
    expect(existsSync(path.join(target, 'chunks/options-V2HASH.js'))).toBe(true);
    expect(readFileSync(path.join(target, 'background.js'), 'utf8')).toBe('console.log("v2");\n');
    expect(findStageLeftovers(parent)).toEqual([]);
  });

  it('skips .DS_Store files inside source during install', () => {
    const work = makeTempDir();
    const source = path.join(work, 'src-ds');
    const target = path.join(work, 'Chrome');
    createValidExtensionDir(source, {
      extraFiles: {
        '.DS_Store': 'finder-metadata',
        'icons/.DS_Store': 'finder-nested',
      },
    });

    const res = runInstaller(['--source', source, '--target', target]);
    expect(res.status, res.stderr).toBe(0);
    const installed = listFiles(target);
    expect(installed).not.toContain('.DS_Store');
    expect(installed).not.toContain('icons/.DS_Store');
    expect(installed).toContain('manifest.json');
    expect(installed).toContain('background.js');
  });

  it('rejects store manifest missing manifest.key without creating empty parentDir', () => {
    const work = makeTempDir();
    const source = path.join(work, 'store-src');
    const missingParent = path.join(work, 'uncreated-parent');
    const target = path.join(missingParent, 'Chrome');
    createValidExtensionDir(source, { key: null });

    const res = runInstaller(['--source', source, '--target', target]);
    expect(res.status).not.toBe(0);
    expect(res.stderr).toMatch(/key/i);
    expect(existsSync(target)).toBe(false);
    expect(existsSync(missingParent)).toBe(false);
  });

  it('rejects manifest with wrong public key (wrong extension ID)', () => {
    const work = makeTempDir();
    const source = path.join(work, 'wrong-key-src');
    const target = path.join(work, 'Chrome');
    createValidExtensionDir(source, { key: WRONG_PUBLIC_KEY });

    const res = runInstaller(['--source', source, '--target', target]);
    expect(res.status).not.toBe(0);
    expect(res.stderr).toContain(EXPECTED_ID);
    expect(existsSync(target)).toBe(false);
    expect(findStageLeftovers(work)).toEqual([]);
  });

  it('rejects package.json version mismatch via validateManifest', () => {
    const work = makeTempDir();
    const source = path.join(work, 'stale-version');
    createValidExtensionDir(source, { version: '0.0.1' });

    expect(() => installer.validateManifest(source, { expectedVersion: '0.7.0' })).toThrow(
      /does not match package\.json version/i,
    );
  });

  it('rejects missing --source and symlink --source without creating empty parentDir', () => {
    const work = makeTempDir();
    const missingParent = path.join(work, 'never-created-missing');
    const missingRes = runInstaller([
      '--source',
      path.join(work, 'does-not-exist'),
      '--target',
      path.join(missingParent, 'Chrome'),
    ]);
    expect(missingRes.status).not.toBe(0);
    expect(missingRes.stderr).toMatch(/does not exist/i);
    expect(existsSync(missingParent)).toBe(false);

    const realSrc = path.join(work, 'real-src');
    const linkSrc = path.join(work, 'link-src');
    const symlinkParent = path.join(work, 'never-created-symlink');
    createValidExtensionDir(realSrc);
    symlinkSync(realSrc, linkSrc);

    const linkRes = runInstaller([
      '--source',
      linkSrc,
      '--target',
      path.join(symlinkParent, 'Chrome'),
    ]);
    expect(linkRes.status).not.toBe(0);
    expect(linkRes.stderr).toMatch(/symlink/i);
    expect(existsSync(symlinkParent)).toBe(false);
  });

  it('rejects symlinks inside the source tree', () => {
    const work = makeTempDir();
    const source = path.join(work, 'symlink-src');
    const missingParent = path.join(work, 'parent-for-symlink-src');
    const target = path.join(missingParent, 'Chrome');
    const outside = path.join(work, 'outside.js');
    writeFileSync(outside, 'console.log("outside");\n', 'utf8');
    createValidExtensionDir(source);
    symlinkSync(outside, path.join(source, 'chunks', 'link.js'));

    const res = runInstaller(['--source', source, '--target', target]);
    expect(res.status).not.toBe(0);
    expect(res.stderr).toMatch(/symlink/i);
    expect(existsSync(target)).toBe(false);
    expect(existsSync(missingParent)).toBe(false);
  });

  it.each([
    ['repoRoot path leak', 'chunks/leak.js', `const p = "${ROOT}/src/index.ts";\n`],
    ['Volumes path leak', 'options.html', '<!-- /Volumes/WorkDrive/duetsub -->\n'],
  ])('rejects checkout path leaks (%s) in staged text files', (_label, filePath, content) => {
    const work = makeTempDir();
    const source = path.join(work, 'leak-src');
    const target = path.join(work, 'Chrome');
    createValidExtensionDir(source, { extraFiles: { [filePath]: content } });

    const res = runInstaller(['--source', source, '--target', target]);
    expect(res.status).not.toBe(0);
    expect(res.stderr).toMatch(/path|leak|Volumes/i);
    expect(existsSync(target)).toBe(false);
    expect(findStageLeftovers(work)).toEqual([]);
  });

  it.each([
    'background.js.map',
    'signing.pem',
    'secret.key',
    '.env',
    'chunks/.env.local',
  ])('rejects forbidden file %s in source', (forbiddenRelPath) => {
    const work = makeTempDir();
    const source = path.join(work, 'forbidden-src');
    const target = path.join(work, 'Chrome');
    createValidExtensionDir(source, { extraFiles: { [forbiddenRelPath]: 'forbidden' } });

    const res = runInstaller(['--source', source, '--target', target]);
    expect(res.status).not.toBe(0);
    expect(res.stderr).toMatch(/forbidden/i);
    expect(existsSync(target)).toBe(false);
    expect(findStageLeftovers(work)).toEqual([]);
  });

  it.each([
    [
      'manifest-only dir with unrelated index.html and my-app.js',
      (dir: string) => {
        writeFiles(dir, {
          'manifest.json': JSON.stringify({
            manifest_version: 3,
            version: '0.7.0',
            key: STABLE_PUBLIC_KEY,
            background: { service_worker: 'background.js' },
            options_ui: { page: 'options.html' },
          }),
          'index.html': '<html>keep me</html>\n',
          'my-app.js': 'console.log("keep me");\n',
        });
      },
    ],
    [
      'random user file',
      (dir: string) => {
        createValidExtensionDir(dir);
        writeFileSync(path.join(dir, 'notes.txt'), 'keep me\n', 'utf8');
      },
    ],
    [
      '.git directory',
      (dir: string) => {
        createValidExtensionDir(dir);
        writeFiles(dir, { '.git/HEAD': 'ref: refs/heads/main\n' });
      },
    ],
    [
      'package.json',
      (dir: string) => {
        createValidExtensionDir(dir);
        writeFileSync(path.join(dir, 'package.json'), '{"name":"other"}\n', 'utf8');
      },
    ],
    [
      'excerpts directory',
      (dir: string) => {
        createValidExtensionDir(dir);
        writeFiles(dir, { 'excerpts/clip.md': '# clip\n' });
      },
    ],
    [
      'wrong manifest key',
      (dir: string) => {
        createValidExtensionDir(dir, { key: WRONG_PUBLIC_KEY });
      },
    ],
    [
      'directory without manifest',
      (dir: string) => {
        writeFiles(dir, { 'readme.txt': 'user dir\n' });
      },
    ],
    [
      'managed dir containing a symlink',
      (dir: string) => {
        createValidExtensionDir(dir);
        symlinkSync(path.join(dir, 'background.js'), path.join(dir, 'chunks', 'alias.js'));
      },
    ],
  ])(
    'refuses to overwrite unmanaged directory (%s) without --force and replaces it cleanly with --force',
    (_label, setupTarget) => {
      const work = makeTempDir();
      const source = path.join(work, 'src');
      const target = path.join(work, 'Chrome');
      createValidExtensionDir(source, { version: '0.7.0' });
      setupTarget(target);
      const beforeEntries = readdirSync(target).sort();

      const blocked = runInstaller(['--source', source, '--target', target]);
      expect(blocked.status).not.toBe(0);
      expect(blocked.stderr).toMatch(/--force|refusing/i);
      expect(readdirSync(target).sort()).toEqual(beforeEntries);
      expect(findStageLeftovers(work)).toEqual([]);

      const forced = runInstaller(['--source', source, '--target', target, '--force']);
      expect(forced.status, forced.stderr).toBe(0);
      expect(listFiles(target)).toEqual(listFiles(source));
      expect(findStageLeftovers(work)).toEqual([]);
    },
  );

  it('refuses regular file target without --force and replaces it cleanly with --force', () => {
    const work = makeTempDir();
    const source = path.join(work, 'src');
    const target = path.join(work, 'Chrome');
    createValidExtensionDir(source, { version: '0.7.0' });
    writeFileSync(target, 'important-file-contents\n', 'utf8');

    const blocked = runInstaller(['--source', source, '--target', target]);
    expect(blocked.status).not.toBe(0);
    expect(blocked.stderr).toMatch(/--force|refusing/i);
    expect(lstatSync(target).isFile()).toBe(true);
    expect(readFileSync(target, 'utf8')).toBe('important-file-contents\n');

    const forced = runInstaller(['--source', source, '--target', target, '--force']);
    expect(forced.status, forced.stderr).toBe(0);
    expect(lstatSync(target).isDirectory()).toBe(true);
    expect(listFiles(target)).toEqual(listFiles(source));
    expect(findStageLeftovers(work)).toEqual([]);
  });

  it('refuses symlink target without --force and replaces symlink cleanly with --force', () => {
    const work = makeTempDir();
    const source = path.join(work, 'src');
    const linkDest = path.join(work, 'real-other-dir');
    const target = path.join(work, 'Chrome');
    createValidExtensionDir(source, { version: '0.7.0' });
    writeFiles(linkDest, { 'precious.txt': 'do not delete\n' });
    symlinkSync(linkDest, target);

    const blocked = runInstaller(['--source', source, '--target', target]);
    expect(blocked.status).not.toBe(0);
    expect(blocked.stderr).toMatch(/symlink|--force/i);
    expect(lstatSync(target).isSymbolicLink()).toBe(true);
    expect(readFileSync(path.join(linkDest, 'precious.txt'), 'utf8')).toBe('do not delete\n');

    const forced = runInstaller(['--source', source, '--target', target, '--force']);
    expect(forced.status, forced.stderr).toBe(0);
    expect(lstatSync(target).isSymbolicLink()).toBe(false);
    expect(lstatSync(target).isDirectory()).toBe(true);
    expect(listFiles(target)).toEqual(listFiles(source));
    expect(readFileSync(path.join(linkDest, 'precious.txt'), 'utf8')).toBe('do not delete\n');
    expect(findStageLeftovers(work)).toEqual([]);
  });

  it('refuses to traverse a symlink parent directory even with --force', () => {
    const work = makeTempDir();
    const source = path.join(work, 'src');
    const realParent = path.join(work, 'real-parent');
    const symlinkParent = path.join(work, 'link-parent');
    const target = path.join(symlinkParent, 'nested', 'Chrome');
    createValidExtensionDir(source);
    mkdirSync(realParent, { recursive: true });
    symlinkSync(realParent, symlinkParent);

    for (const extraArgs of [[], ['--force']]) {
      const res = runInstaller(['--source', source, '--target', target, ...extraArgs]);
      expect(res.status).not.toBe(0);
      expect(res.stderr).toMatch(/symlink/i);
      expect(readdirSync(realParent)).toEqual([]);
    }
  });

  it('--dry-run and --install-only leave zero empty parentDir on failure and --dry-run never mutates repo or target', () => {
    const work = makeTempDir();
    const source = path.join(work, 'src');
    const missingParent = path.join(work, 'does-not-exist-yet');
    const missingTarget = path.join(missingParent, 'Chrome');
    createValidExtensionDir(source, { version: '0.7.0' });

    const freshDry = runInstaller(['--source', source, '--target', missingTarget, '--dry-run']);
    expect(freshDry.status, freshDry.stderr).toBe(0);
    expect(freshDry.stdout).toContain(missingTarget);
    expect(freshDry.stdout).toContain('0.7.0');
    expect(freshDry.stdout).toContain(EXPECTED_ID);
    expect(existsSync(missingTarget)).toBe(false);
    expect(existsSync(missingParent)).toBe(false);

    // --install-only with failing source leaves zero empty parentDir
    const failInstallOnlyParent = path.join(work, 'install-only-parent');
    const badSource = path.join(work, 'bad-src');
    createValidExtensionDir(badSource, { key: null });
    const failInstallOnly = runInstaller([
      '--install-only',
      '--source',
      badSource,
      '--target',
      path.join(failInstallOnlyParent, 'Chrome'),
    ]);
    expect(failInstallOnly.status).not.toBe(0);
    expect(existsSync(failInstallOnlyParent)).toBe(false);

    // --dry-run with failing source leaves zero empty parentDir
    const failDryParent = path.join(work, 'dry-fail-parent');
    const failDry = runInstaller([
      '--dry-run',
      '--source',
      badSource,
      '--target',
      path.join(failDryParent, 'Chrome'),
    ]);
    expect(failDry.status).not.toBe(0);
    expect(existsSync(failDryParent)).toBe(false);

    // --dry-run without --source/--install-only skips WXT build (does not mutate existing .output/chrome-mv3)
    const defaultOutputManifest = path.join(ROOT, '.output', 'chrome-mv3', 'manifest.json');
    if (existsSync(defaultOutputManifest)) {
      const mtimeBefore = statSync(defaultOutputManifest).mtimeMs;
      const defaultDryParent = path.join(work, 'default-dry-parent');
      const defaultDry = runInstaller([
        '--dry-run',
        '--target',
        path.join(defaultDryParent, 'Chrome'),
      ]);
      expect(defaultDry.status, defaultDry.stderr).toBe(0);
      expect(statSync(defaultOutputManifest).mtimeMs).toBe(mtimeBefore);
      expect(existsSync(defaultDryParent)).toBe(false);
    }

    // Dry-run against existing managed install leaves old files untouched
    const existingTarget = path.join(work, 'existing-chrome');
    createValidExtensionDir(existingTarget, {
      version: '0.6.0',
      chunkName: 'chunks/options-OLD.js',
      backgroundCode: 'console.log("old");\n',
    });
    const upgradeDry = runInstaller(['--source', source, '--target', existingTarget, '--dry-run']);
    expect(upgradeDry.status, upgradeDry.stderr).toBe(0);
    expect(upgradeDry.stdout).toContain(existingTarget);
    expect(upgradeDry.stdout).toContain('0.7.0');
    expect(upgradeDry.stdout).toContain(EXPECTED_ID);
    expect(readFileSync(path.join(existingTarget, 'background.js'), 'utf8')).toBe(
      'console.log("old");\n',
    );
    expect(existsSync(path.join(existingTarget, 'chunks/options-OLD.js'))).toBe(true);
    expect(findStageLeftovers(work)).toEqual([]);

    // Dry-run still rejects unmanaged destination without --force and leaves it untouched
    const unmanagedTarget = path.join(work, 'unmanaged-dry');
    writeFiles(unmanagedTarget, { 'keep.txt': 'precious\n' });
    const rejectedDry = runInstaller([
      '--source',
      source,
      '--target',
      unmanagedTarget,
      '--dry-run',
    ]);
    expect(rejectedDry.status).not.toBe(0);
    expect(rejectedDry.stderr).toMatch(/--force|refusing/i);
    expect(readFileSync(path.join(unmanagedTarget, 'keep.txt'), 'utf8')).toBe('precious\n');
    expect(findStageLeftovers(work)).toEqual([]);
  });

  it('allows --force migration when target is a symlink pointing directly to source, and blocks source-nested symlink targets', () => {
    const work = makeTempDir();
    const source = path.join(work, 'source-chrome');
    const elsewhere = path.join(work, 'elsewhere');
    createValidExtensionDir(source, { version: '0.7.0', backgroundCode: 'console.log("src");\n' });
    mkdirSync(elsewhere, { recursive: true });

    // Case 1: target is an external symlink pointing to source (legacy link migration)
    const linkToSource = path.join(work, 'Chrome');
    symlinkSync(source, linkToSource);

    // Without --force: reports symlink target refusal (not misleading path overlap)
    const refused = runInstaller(['--source', source, '--target', linkToSource]);
    expect(refused.status).not.toBe(0);
    expect(refused.stderr).toMatch(/symlink/i);
    expect(refused.stderr).not.toMatch(/cannot be inside/i);
    expect(lstatSync(linkToSource).isSymbolicLink()).toBe(true);

    // With --force: atomically replaces symlink with independent real copy without damaging source
    const migrated = runInstaller(['--source', source, '--target', linkToSource, '--force']);
    expect(migrated.status, migrated.stderr).toBe(0);
    expect(lstatSync(linkToSource).isSymbolicLink()).toBe(false);
    expect(lstatSync(linkToSource).isDirectory()).toBe(true);
    expect(readFileSync(path.join(linkToSource, 'background.js'), 'utf8')).toBe('console.log("src");\n');
    expect(readFileSync(path.join(source, 'background.js'), 'utf8')).toBe('console.log("src");\n');
    expect(findStageLeftovers(work)).toEqual([]);

    // Case 2: target is a symlink nested inside source pointing elsewhere — assertNoPathOverlap must throw
    const nestedLink = path.join(source, 'link-out');
    symlinkSync(elsewhere, nestedLink);
    expect(() => installer.assertNoPathOverlap(source, nestedLink)).toThrow(/cannot be inside source/i);
  });
});
