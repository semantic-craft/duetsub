import { spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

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
    extraFiles?: Record<string, string>;
  },
): void {
  const manifest: Record<string, unknown> = {
    manifest_version: options?.manifestVersion ?? 3,
    name: '__MSG_extensionName__',
    description: '__MSG_extensionDescription__',
    default_locale: 'en',
    version: options?.version ?? '0.7.0',
    background: { service_worker: 'background.js' },
    options_ui: { open_in_tab: true, page: 'options.html' },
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
  it('wires package.json chrome:install to scripts/install-chrome.mjs', () => {
    const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
      scripts?: Record<string, string>;
    };
    expect(pkg.scripts?.['chrome:install']).toBe('node scripts/install-chrome.mjs');
  });

  it('resolves platform default target directories and env/flag precedence', () => {
    const res = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
        import { pathToFileURL } from 'node:url';
        const mod = await import(pathToFileURL(process.env.TEST_SCRIPT_PATH).href);
        const out = {
          darwin: mod.defaultChromeDir('darwin', {}, '/Users/alice'),
          linuxDefault: mod.defaultChromeDir('linux', {}, '/home/alice'),
          linuxXdg: mod.defaultChromeDir('linux', { XDG_DATA_HOME: '/custom/xdg' }, '/home/alice'),
          winDefault: mod.defaultChromeDir('win32', {}, 'C:\\\\Users\\\\alice'),
          winLocalAppData: mod.defaultChromeDir('win32', { LOCALAPPDATA: 'C:\\\\LocalData' }, 'C:\\\\Users\\\\alice'),
        };
        console.log(JSON.stringify(out));
        `,
      ],
      {
        encoding: 'utf8',
        env: { ...process.env, TEST_SCRIPT_PATH: SCRIPT_PATH },
      },
    );
    expect(res.status, res.stderr).toBe(0);
    const parsed = JSON.parse(res.stdout) as Record<string, string>;
    expect(parsed.darwin).toBe('/Users/alice/Library/Application Support/DuetSub/Chrome');
    expect(parsed.linuxDefault).toBe('/home/alice/.local/share/duetsub/chrome-mv3');
    expect(parsed.linuxXdg).toBe('/custom/xdg/duetsub/chrome-mv3');
    expect(parsed.winDefault).toBe('C:\\Users\\alice\\AppData\\Local\\DuetSub\\Chrome');
    expect(parsed.winLocalAppData).toBe('C:\\LocalData\\DuetSub\\Chrome');

    // --target overrides DUETSUB_CHROME_DIR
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

    // Fresh install via DUETSUB_CHROME_DIR env var
    const first = runInstaller(['--source', sourceV1], { DUETSUB_CHROME_DIR: target });
    expect(first.status, first.stderr).toBe(0);
    expect(first.stdout).toContain(target);
    expect(first.stdout).toContain('0.7.0');
    expect(first.stdout).toContain(EXPECTED_ID);
    expect(listFiles(target)).toEqual(listFiles(sourceV1));
    expect(readFileSync(path.join(target, 'background.js'), 'utf8')).toBe('console.log("v1");\n');
    expect(findStageLeftovers(parent)).toEqual([]);

    // Atomic in-place upgrade via --target (no --force needed)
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

  it('rejects store manifest missing manifest.key', () => {
    const work = makeTempDir();
    const source = path.join(work, 'store-src');
    const target = path.join(work, 'Chrome');
    createValidExtensionDir(source, { key: null });

    const res = runInstaller(['--source', source, '--target', target]);
    expect(res.status).not.toBe(0);
    expect(res.stderr).toMatch(/key/i);
    expect(existsSync(target)).toBe(false);
    expect(findStageLeftovers(work)).toEqual([]);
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

  it('rejects package.json version mismatch when validating default build without --source', () => {
    const work = makeTempDir();
    const source = path.join(work, 'stale-version');
    createValidExtensionDir(source, { version: '0.0.1' });

    const res = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
        import { pathToFileURL } from 'node:url';
        const mod = await import(pathToFileURL(process.env.TEST_SCRIPT_PATH).href);
        mod.validateManifest(process.env.TEST_SOURCE_DIR, { expectedVersion: '0.7.0' });
        `,
      ],
      {
        encoding: 'utf8',
        env: { ...process.env, TEST_SCRIPT_PATH: SCRIPT_PATH, TEST_SOURCE_DIR: source },
      },
    );
    expect(res.status).not.toBe(0);
    expect(res.stderr).toMatch(/does not match package\.json version/i);
  });

  it('rejects symlinks inside the source tree', () => {
    const work = makeTempDir();
    const source = path.join(work, 'symlink-src');
    const target = path.join(work, 'Chrome');
    const outside = path.join(work, 'outside.js');
    writeFileSync(outside, 'console.log("outside");\n', 'utf8');
    createValidExtensionDir(source);
    symlinkSync(outside, path.join(source, 'chunks', 'link.js'));

    const res = runInstaller(['--source', source, '--target', target]);
    expect(res.status).not.toBe(0);
    expect(res.stderr).toMatch(/symlink/i);
    expect(existsSync(target)).toBe(false);
    expect(findStageLeftovers(work)).toEqual([]);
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

  it('--dry-run validates everything and makes zero filesystem mutations at target', () => {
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
});
