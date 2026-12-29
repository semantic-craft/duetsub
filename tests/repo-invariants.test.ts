import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ConfigEnv, UserManifestFn } from 'wxt';

import wxtConfig from '../wxt.config';
import {
  MCP_SERVER_VERSION,
  MODEL_VISIBLE_MCP_TOOLS,
} from '../companion-core/server/mcp-server';

const ROOT = resolve(import.meta.dirname, '..');
const SOURCE_ROOTS = [
  'src',
  'entrypoints',
  'antigravity-plugin/server',
  'antigravity-plugin/ui',
  'codex-plugin/ui','codex-plugin/server','companion-core/ui','companion-core/server',
] as const;

describe('repository invariants', () => {
  describe('module import graph', () => {
    it('detects direct and transitive import cycles in findImportCycles', () => {
      const graph = new Map<string, readonly string[]>([
        ['antigravity-plugin/server/session-file.ts', ['antigravity-plugin/server/hub.ts']],
        ['antigravity-plugin/server/hub.ts', ['antigravity-plugin/server/session-file.ts']],
        ['antigravity-plugin/server/index.ts', ['antigravity-plugin/server/hub.ts']],
      ]);

      expect(findImportCycles(graph)).toEqual([
        [
          'antigravity-plugin/server/hub.ts',
          'antigravity-plugin/server/session-file.ts',
          'antigravity-plugin/server/hub.ts',
        ],
      ]);
    });

    it('has zero static or dynamic relative import cycles across product TypeScript modules', () => {
      const files = SOURCE_ROOTS.flatMap((dir) => collectFiles(resolve(ROOT, dir), '.ts'));
      const knownFiles = new Set(files);
      const graph = new Map<string, string[]>();

      for (const filePath of files) {
        const source = readFileSync(filePath, 'utf8');
        const targets = new Set<string>();
        for (const specifier of extractRelativeSpecifiers(source)) {
          const resolved = resolveRelativeTsImport(filePath, specifier, knownFiles);
          if (resolved !== null) {
            targets.add(toRepoPath(resolved));
          }
        }
        graph.set(toRepoPath(filePath), [...targets].sort());
      }

      expect(findImportCycles(graph)).toEqual([]);
    });
  });

  describe('clean-room and licensing boundary', () => {
    it('keeps plugin manifests consistent with the root No-Claude license', () => {
      const license = readFileSync(resolve(ROOT, 'LICENSE'), 'utf8');
      expect(license.split(/\r?\n/u, 1)[0]).toBe('Semantic Craft No-Claude License 1.0');

      const reference = 'SEE LICENSE IN LICENSE';
      const codex = readJson<{ license: string }>('codex-plugin/plugin.json');
      const antigravity = readJson<{ license?: string }>('antigravity-plugin/plugin.json');
      expect(codex.license, 'codex-plugin/plugin.json').toBe(reference);
      expect([undefined, reference], 'antigravity-plugin/plugin.json').toContain(antigravity.license);
    });

    it('keeps product sources free of references to research/proprietary and research/upstream', () => {
      const files = SOURCE_ROOTS.flatMap((dir) => collectFiles(resolve(ROOT, dir)));
      const violations: string[] = [];

      for (const filePath of files) {
        const source = readFileSync(filePath, 'utf8');
        if (/research\/(?:proprietary|upstream)/u.test(source)) {
          violations.push(toRepoPath(filePath));
        }
      }

      expect(violations).toEqual([]);
    });

    it('tracks only research/proprietary/README.md under research/proprietary', () => {
      const tracked = execFileSync('git', ['ls-files', 'research/proprietary'], {
        cwd: ROOT,
        encoding: 'utf8',
      })
        .split(/\r?\n/u)
        .filter((line) => line.length > 0);

      expect(tracked).toEqual(['research/proprietary/README.md']);
    });

    it('requires LICENSE and PROVENANCE.md in every research/upstream directory and excludes GPL modules from dualsubs-universal', () => {
      const upstreamRoot = resolve(ROOT, 'research/upstream');
      const upstreamDirs = readdirSync(upstreamRoot, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort();

      expect(upstreamDirs.length).toBeGreaterThan(0);

      for (const dirName of upstreamDirs) {
        const dirPath = resolve(upstreamRoot, dirName);
        expect(existsSync(resolve(dirPath, 'LICENSE')), `research/upstream/${dirName} missing LICENSE`).toBe(true);
        expect(
          existsSync(resolve(dirPath, 'PROVENANCE.md')),
          `research/upstream/${dirName} missing PROVENANCE.md`,
        ).toBe(true);
      }

      const dualsubsFiles = collectFiles(resolve(upstreamRoot, 'dualsubs-universal')).map(toRepoPath);
      const forbiddenGplFiles = dualsubsFiles.filter((filePath) => /webvtt|extm3u/iu.test(filePath));
      expect(forbiddenGplFiles).toEqual([]);
    });
  });

  describe('secret, storage, and privacy boundary', () => {
    it('never uses chrome.storage.sync in extension code', () => {
      const files = [
        ...collectFiles(resolve(ROOT, 'src')),
        ...collectFiles(resolve(ROOT, 'entrypoints')),
      ];
      const violations = files
        .filter((filePath) => /\bchrome\.storage\.sync\b/u.test(readFileSync(filePath, 'utf8')))
        .map(toRepoPath);

      expect(violations).toEqual([]);
    });

    it('keeps translation API key config out of content scripts, adapters, and page hooks', () => {
      const files = [
        ...collectFiles(resolve(ROOT, 'src/content')),
        ...collectFiles(resolve(ROOT, 'src/main')),
        ...collectFiles(resolve(ROOT, 'src/adapters')),
        ...collectFiles(resolve(ROOT, 'entrypoints')).filter((filePath) =>
          filePath.endsWith('.content.ts'),
        ),
      ];
      const forbiddenPattern = /\bTRANSLATION_CONFIG_STORAGE_KEY\b|\bloadTranslationConfig\b|\.apiKey\b/u;
      const violations = files
        .filter((filePath) => forbiddenPattern.test(readFileSync(filePath, 'utf8')))
        .map(toRepoPath);

      expect(violations).toEqual([]);
    });

    it('masks the API key input in options.html', () => {
      const html = readFileSync(resolve(ROOT, 'entrypoints/options.html'), 'utf8');
      const inputTag = html.match(/<input\b[^>]*\bid="api-key"[^>]*>/u)?.[0];

      expect(inputTag, 'entrypoints/options.html must contain #api-key input').toBeTruthy();
      expect(inputTag).toMatch(/\btype="password"/u);
    });

    it('never logs apiKey via console in src/ or entrypoints/', () => {
      const files = [
        ...collectFiles(resolve(ROOT, 'src'), '.ts'),
        ...collectFiles(resolve(ROOT, 'entrypoints'), '.ts'),
      ];
      const violations: string[] = [];

      for (const filePath of files) {
        const source = readFileSync(filePath, 'utf8');
        const loggedApiKey = extractConsoleCalls(source).some((args) => /\bapiKey\b/u.test(args));
        if (loggedApiKey) {
          violations.push(toRepoPath(filePath));
        }
      }

      expect(violations).toEqual([]);
    });
  });

  describe('version and artifact contract', () => {
    it('keeps semver identical across package manifests, lockfile, WXT config, and Antigravity plugin', async () => {
      const rootPkg = readJson<{ version: string }>('package.json');
      const lockfile = readJson<{
        version: string;
        packages: Record<string, { version?: string }>;
      }>('package-lock.json');
      for(const path of ['codex-plugin/plugin.json','codex-plugin/package.json','companion-core/package.json'])expect(readJson<{version:string}>(path).version).toBe(rootPkg.version)
      const pluginPkg = readJson<{ version: string }>('antigravity-plugin/package.json');
      const pluginManifest = readJson<{ version: string }>('antigravity-plugin/plugin.json');
      const manifestFn = wxtConfig.manifest as UserManifestFn;
      const extManifest = await manifestFn({
        browser: 'chrome',
        command: 'build',
        manifestVersion: 3,
        mode: 'production',
      } satisfies ConfigEnv);

      const version = rootPkg.version;
      expect(version).toMatch(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u);
      expect(lockfile.version).toBe(version);
      expect(lockfile.packages['']?.version).toBe(version);
      expect(extManifest.version).toBe(version);
      expect(pluginPkg.version).toBe(version);
      expect(pluginManifest.version).toBe(version);
    });

    it('has matching release notes and README download archive references for the current version', () => {
      const { version } = readJson<{ version: string }>('package.json');
      const archiveName = `duetsub-${version}-chrome.zip`;

      expect(
        existsSync(resolve(ROOT, `docs/releases/v${version}.md`)),
        `docs/releases/v${version}.md must exist`,
      ).toBe(true);
      expect(readFileSync(resolve(ROOT, 'README.md'), 'utf8')).toContain(archiveName);
      expect(readFileSync(resolve(ROOT, 'README.zh-CN.md'), 'utf8')).toContain(archiveName);
    });

    it('documents every Max playback hostname from entrypoints/max.content.ts in README and PRIVACY docs', () => {
      const maxEntrypoint = readFileSync(resolve(ROOT, 'entrypoints/max.content.ts'), 'utf8');
      const block = maxEntrypoint.match(/matches\s*:\s*\[([\s\S]*?)\]/u)?.[1] ?? '';
      const hostnames = [...block.matchAll(/'https:\/\/([^/'"]+)\/\*'/gu)].map((m) => m[1]!);
      expect(hostnames.length).toBeGreaterThan(0);

      for (const docPath of ['README.md', 'README.zh-CN.md', 'PRIVACY.md'] as const) {
        const content = readFileSync(resolve(ROOT, docPath), 'utf8');
        for (const hostname of hostnames) {
          expect(content, `${docPath} must document Max playback host ${hostname}`).toContain(hostname);
        }
      }
    });

    it('keeps antigravity-plugin/mcp_config.json server entrypoint aligned with build.mjs', () => {
      const mcpConfig = readJson<{
        mcpServers: { duetsub?: { args?: string[] } };
      }>('antigravity-plugin/mcp_config.json');
      const buildScript = readFileSync(resolve(ROOT, 'antigravity-plugin/scripts/build.mjs'), 'utf8');

      expect(mcpConfig.mcpServers.duetsub?.args).toContain('${PLUGIN_ROOT}/dist/server.cjs');
      expect(buildScript).toMatch(/const\s+distDir\s*=\s*path\.join\(pluginRoot,\s*['"]dist['"]\)/u);
      expect(buildScript).toMatch(/path\.join\(distDir,\s*['"]server\.cjs['"]\)/u);
    });

    it('keeps MCP server version synced to root package.json without hardcoded stale versions', () => {
      const rootPkg = readJson<{ version: string }>('package.json');
      const mcpSource = readFileSync(
        resolve(ROOT, 'companion-core/server/mcp-server.ts'),
        'utf8',
      );

      expect(mcpSource).not.toMatch(/version\s*:\s*['"]0\.4\.0['"]/u);
      expect(mcpSource).not.toMatch(/version\s*:\s*['"]\d+\.\d+\.\d+['"]/u);
      expect(MCP_SERVER_VERSION).toBe(rootPkg.version);
    });

    it('bounds model-visible MCP tools and isolates agent-domain.ts from secrets and runtime transports', () => {
      expect(MODEL_VISIBLE_MCP_TOOLS.length).toBeLessThanOrEqual(6);
      expect(new Set(MODEL_VISIBLE_MCP_TOOLS).size).toBe(
        MODEL_VISIBLE_MCP_TOOLS.length,
      );
      expect(MODEL_VISIBLE_MCP_TOOLS).not.toContain('duetsub_bootstrap');

      const domainSource = readFileSync(
        resolve(ROOT, 'companion-core/server/agent-domain.ts'),
        'utf8',
      );
      expect(domainSource).not.toMatch(/\bsessionToken\b|\bapiKey\b/u);

      const importedSpecifiers = extractAllImportSpecifiers(domainSource);
      expect(importedSpecifiers.length).toBeGreaterThan(0);
      for (const specifier of importedSpecifiers) {
        expect(specifier).not.toMatch(/^(?:ws|node:|@modelcontextprotocol\/)/u);
        expect([
          '../../src/companion/protocol',
          '../../src/companion/clock',
          './episode-label',
        ]).toContain(specifier);
      }
    });
  });

  describe('verifier session-file isolation', () => {
    it('isolates verify-v1-v6.mjs to a temp DUETSUB_SESSION_FILE and never touches the live cache path', () => {
      const source = readFileSync(resolve(ROOT, 'antigravity-plugin/scripts/verify-v1-v6.mjs'), 'utf8');

      expect(source).not.toContain('.cache/duetsub-companion/session.json');
      expect(source).toMatch(/mkdtemp\(path\.join\(tmpdir\(\),/u);
      expect(source).toMatch(/DUETSUB_SESSION_FILE\s*:/u);
    });
  });
});

export function findImportCycles(
  graph: ReadonlyMap<string, readonly string[]>,
): string[][] {
  const visited = new Set<string>();
  const stack: string[] = [];
  const stackIndex = new Map<string, number>();
  const cyclesByKey = new Map<string, string[]>();

  const dfs = (node: string): void => {
    visited.add(node);
    stackIndex.set(node, stack.length);
    stack.push(node);

    const neighbors = [...(graph.get(node) ?? [])].sort();
    for (const next of neighbors) {
      const existingIndex = stackIndex.get(next);
      if (existingIndex !== undefined) {
        const rawCycle = stack.slice(existingIndex);
        const canonical = canonicalizeCycle(rawCycle);
        const key = canonical.join(' -> ');
        if (!cyclesByKey.has(key)) {
          cyclesByKey.set(key, canonical);
        }
        continue;
      }
      if (!visited.has(next) && graph.has(next)) {
        dfs(next);
      }
    }

    stack.pop();
    stackIndex.delete(node);
  };

  for (const node of [...graph.keys()].sort()) {
    if (!visited.has(node)) {
      dfs(node);
    }
  }

  return [...cyclesByKey.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, cycle]) => cycle);
}

function canonicalizeCycle(cycle: readonly string[]): string[] {
  let minIndex = 0;
  for (let i = 1; i < cycle.length; i += 1) {
    if (cycle[i]! < cycle[minIndex]!) {
      minIndex = i;
    }
  }
  const rotated = [...cycle.slice(minIndex), ...cycle.slice(0, minIndex)];
  return [...rotated, rotated[0]!];
}

function stripCommentsPreservingStrings(source: string): string {
  return source.replace(
    /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|\/\/[^\n]*|\/\*[\s\S]*?\*\//gu,
    (_match, literal: string | undefined) => literal ?? ' ',
  );
}

function extractAllImportSpecifiers(source: string): string[] {
  const cleaned = stripCommentsPreservingStrings(source);
  const specifiers: string[] = [];
  const staticImportOrExport =
    /(?:^|[;\n])\s*(?:import|export)\s+(?:type\s+)?(?:[^;'"]*?\s+from\s+)?['"]([^'"]+)['"]/gu;
  for (const match of cleaned.matchAll(staticImportOrExport)) {
    specifiers.push(match[1]!);
  }
  const dynamicImport = /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/gu;
  for (const match of cleaned.matchAll(dynamicImport)) {
    specifiers.push(match[1]!);
  }
  return specifiers;
}

function extractRelativeSpecifiers(source: string): string[] {
  const cleaned = stripCommentsPreservingStrings(source);
  const specifiers: string[] = [];
  const staticImportOrExport =
    /(?:^|[;\n])\s*(?:import|export)\s+(?:type\s+)?(?:[^;'"]*?\s+from\s+)?['"](\.\.?\/[^'"]+)['"]/gu;
  for (const match of cleaned.matchAll(staticImportOrExport)) {
    specifiers.push(match[1]!);
  }
  const dynamicImport = /\bimport\s*\(\s*['"](\.\.?\/[^'"]+)['"]\s*\)/gu;
  for (const match of cleaned.matchAll(dynamicImport)) {
    specifiers.push(match[1]!);
  }
  return specifiers;
}

function resolveRelativeTsImport(
  fromFile: string,
  specifier: string,
  knownFiles: ReadonlySet<string>,
): string | null {
  const base = resolve(dirname(fromFile), specifier);
  const candidates = [base];
  if (/\.[cm]?js$/u.test(base)) {
    candidates.push(base.replace(/\.([cm]?)js$/u, '.$1ts'));
  }
  candidates.push(`${base}.ts`, resolve(base, 'index.ts'));
  for (const candidate of candidates) {
    if (knownFiles.has(candidate)) {
      return candidate;
    }
  }
  return null;
}

function extractConsoleCalls(source: string): string[] {
  const cleaned = stripCommentsPreservingStrings(source);
  const calls: string[] = [];
  const pattern = /\bconsole\.(?:log|info|debug|warn|error)\s*\(/gu;

  for (const match of cleaned.matchAll(pattern)) {
    const start = match.index! + match[0].length;
    let depth = 1;
    let quote: string | null = null;
    let index = start;

    while (index < cleaned.length && depth > 0) {
      const ch = cleaned[index]!;
      if (quote !== null) {
        if (ch === '\\') {
          index += 2;
          continue;
        }
        if (ch === quote) quote = null;
      } else if (ch === '\'' || ch === '"' || ch === '`') {
        quote = ch;
      } else if (ch === '(') {
        depth += 1;
      } else if (ch === ')') {
        depth -= 1;
      }
      index += 1;
    }

    calls.push(cleaned.slice(start, Math.max(start, index - 1)));
  }

  return calls;
}

function collectFiles(dirPath: string, extension?: string): string[] {
  if (!existsSync(dirPath)) return [];
  const results: string[] = [];
  for (const entry of readdirSync(dirPath)) {
    const fullPath = resolve(dirPath, entry);
    const stats = statSync(fullPath);
    if (stats.isDirectory()) {
      results.push(...collectFiles(fullPath, extension));
    } else if (extension === undefined || fullPath.endsWith(extension)) {
      results.push(fullPath);
    }
  }
  return results.sort();
}

function toRepoPath(filePath: string): string {
  return relative(ROOT, filePath).replaceAll('\\', '/');
}

function readJson<T>(relativePath: string): T {
  return JSON.parse(readFileSync(resolve(ROOT, relativePath), 'utf8')) as T;
}
