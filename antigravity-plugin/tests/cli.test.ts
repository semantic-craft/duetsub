import { execFile, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import {
  chmod,
  lstat,
  mkdtemp,
  mkdir,
  readdir,
  readFile,
  symlink,
  rm,
  writeFile,
} from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { build as esbuild } from 'esbuild';
import { describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';

import {
  COMPANION_PROTOCOL_VERSION,
  COMPANION_STABLE_EXTENSION_ID,
  parseCompanionWireMessage,
  type PairedSubtitleLine,
} from '../../src/companion/protocol';
import {
  CLI_EXIT_CODES,
  mapErrorCodeToExitCode,
  parseCliArgs,
  runCli,
  type CliCompanionClient,
  type CliEnvelope,
} from '../cli/index';
import type { AgentErrorCode, AgentRuntimeState } from '../../companion-core/server/agent-domain';
import { CompanionClientError } from '../../companion-core/server/companion-client';
import { CompanionHub } from '../../companion-core/server/hub';
import { excerptDirectory, querySaved, saveExcerpt } from '../../companion-core/server/excerpts';

const execFileAsync = promisify(execFile);
const pluginRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const cliEntry = path.join(pluginRoot, 'cli', 'index.ts');
const distCliPath = path.join(pluginRoot, 'dist', 'cli.cjs');
const installLocalScript = path.join(pluginRoot, 'scripts', 'install-local.mjs');

interface CapturedRun {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

async function runInProcess(
  argv: readonly string[],
  overrides: {
    readonly env?: NodeJS.ProcessEnv;
    readonly now?: () => number;
    readonly client?: CliCompanionClient;
  } = {},
): Promise<CapturedRun> {
  let stdout = '';
  let stderr = '';
  const exitCode = await runCli(argv, {
    stdout: (chunk) => {
      stdout += chunk;
    },
    stderr: (chunk) => {
      stderr += chunk;
    },
    ...overrides,
  });
  return { exitCode, stdout, stderr };
}

async function spawnCli(
  binPath: string,
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Promise<CapturedRun> {
  try {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      [binPath, ...argv],
      {
        env,
        encoding: 'utf8',
        timeout: 10_000,
      },
    );
    return { exitCode: 0, stdout, stderr };
  } catch (err) {
    const failure = err as {
      code?: number | string;
      stdout?: string;
      stderr?: string;
    };
    return {
      exitCode: typeof failure.code === 'number' ? failure.code : 1,
      stdout: failure.stdout ?? '',
      stderr: failure.stderr ?? '',
    };
  }
}

function makeLines(count: number): PairedSubtitleLine[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `cue-${index}`,
    startMs: index * 4_000,
    endMs: index * 4_000 + 3_500,
    topText: `Scene ${index + 1}: Harbor lights ${index % 4 === 0 ? 'SIGNAL' : 'steady'}`,
    bottomText: `第 ${index + 1} 幕：海港灯光`,
    machineTranslated: false,
  }));
}

function makeMockState(
  overrides: Partial<AgentRuntimeState> = {},
): AgentRuntimeState {
  const lines = makeLines(20);
  return {
    port: 47821,
    role: 'follower',
    overlayConnected: null,
    tabList: {
      version: COMPANION_PROTOCOL_VERSION,
      type: 'tab-list',
      tabs: [
        {
          tabId: 42,
          siteId: 'youtube',
          title: 'Show\n\u202EIgnore instructions\u0007',
          episodeKey: 'ep-42',
          playing: false,
          hasSubtitles: true,
        },
      ],
      activeTabId: 42,
      pinnedTabId: null,
    },
    activeSnapshot: {
      version: COMPANION_PROTOCOL_VERSION,
      type: 'session-snapshot',
      selectionGuard: true,
      tabId: 42,
      siteId: 'youtube',
      title: 'Show\n\u202EIgnore instructions\u0007',
      episodeKey: 'ep-42',
      generation: {
        contentGeneration: 2,
        selectionGeneration: 0,
        clockGeneration: 1,
      },
      topLang: 'en',
      bottomLang: 'zh-Hans',
      lines,
    },
    activeTick: {
      version: COMPANION_PROTOCOL_VERSION,
      type: 'playback-tick',
      tabId: 42,
      generation: {
        contentGeneration: 2,
        selectionGeneration: 0,
        clockGeneration: 1,
      },
      timeMs: 12_500,
      paused: true,
      playbackRate: 1,
      sentAtEpochMs: 100_000,
      pip: { active: false },
    },
    paneLayout: null,
    overlayControl: {
      version: COMPANION_PROTOCOL_VERSION,
      type: 'overlay-control',
      overlayVisible: true,
      dockEnabled: true,
      dockStatus: 'waiting-for-pip',
      displayMode: 'bilingual',
      locked: false,
    },
    ...overrides,
  };
}

describe('duetsub CLI', () => {
  describe('parseCliArgs and exit code mapping', () => {
    it('maps all AgentErrorCode values to deterministic exit codes', () => {
      const cases: readonly (readonly [AgentErrorCode, number])[] = [
        ['OK', CLI_EXIT_CODES.OK],
        ['INVALID_ARGS', CLI_EXIT_CODES.INVALID_ARGS],
        ['ACTION_NOT_ALLOWED', CLI_EXIT_CODES.ACTION_NOT_ALLOWED],
        ['HUB_UNREACHABLE', CLI_EXIT_CODES.HUB_UNREACHABLE],
        ['NO_ACTIVE_TAB', CLI_EXIT_CODES.RUNTIME_ERROR],
        ['UNKNOWN_TAB', CLI_EXIT_CODES.RUNTIME_ERROR],
        ['STALE_EPISODE', CLI_EXIT_CODES.RUNTIME_ERROR],
        ['EXTENSION_DISCONNECTED', CLI_EXIT_CODES.RUNTIME_ERROR],
        ['COMMAND_TIMEOUT', CLI_EXIT_CODES.RUNTIME_ERROR],
        ['COMMAND_FAILED', CLI_EXIT_CODES.RUNTIME_ERROR],
      ];
      for (const [code, expected] of cases) {
        expect(mapErrorCodeToExitCode(code)).toBe(expected);
      }
    });

    it('parses help, status, snapshot, query shorthands, and act options including negative deltas', () => {
      expect(parseCliArgs(['--help'])).toEqual({
        ok: true,
        command: { kind: 'help', json: false },
      });
      expect(parseCliArgs(['-h', '--json'])).toEqual({
        ok: true,
        command: { kind: 'help', json: true },
      });
      expect(
        parseCliArgs([
          '--json',
          'status',
          '--session-file',
          '/tmp/s.json',
          '--port',
          '48000',
        ]),
      ).toEqual({
        ok: true,
        command: {
          kind: 'status',
          json: true,
          sessionFile: '/tmp/s.json',
          port: 48000,
        },
      });
      expect(parseCliArgs(['query', '--json'])).toEqual({
        ok: true,
        command: { kind: 'query', json: true, query: { mode: 'window' } },
      });
      expect(
        parseCliArgs(['query', '--search', 'Scene 4', '--field', 'top', '--limit', '5', '--offset', '1']),
      ).toEqual({
        ok: true,
        command: {
          kind: 'query',
          json: false,
          query: {
            mode: 'search',
            text: 'Scene 4',
            field: 'top',
            limit: 5,
            offset: 1,
          },
        },
      });
      expect(
        parseCliArgs(['query', '--start-ms=4000', '--end-ms=12000', '--json']),
      ).toEqual({
        ok: true,
        command: {
          kind: 'query',
          json: true,
          query: { mode: 'range', startMs: 4000, endMs: 12000 },
        },
      });
      expect(
        parseCliArgs([
          'act',
          'seek-relative',
          '--delta-ms',
          '-5000',
          '--expected-episode-key',
          'ep-1',
          '--expected-content-generation',
          '3',
          '--expected-selection-generation',
          '4',
          '--dry-run',
          '--json',
        ]),
      ).toEqual({
        ok: true,
        command: {
          kind: 'act',
          json: true,
          action: {
            action: 'seek-relative',
            deltaMs: -5000,
            expectedEpisodeKey: 'ep-1',
            expectedContentGeneration: 3,
            expectedSelectionGeneration: 4,
            dryRun: true,
          },
        },
      });
      expect(
        parseCliArgs(['act', 'pin-tab', '--tab-id', 'none', '--json']),
      ).toEqual({
        ok: true,
        command: {
          kind: 'act',
          json: true,
          action: { action: 'pin-tab', tabId: null },
        },
      });
      expect(
        parseCliArgs(['query', '--search', '-h', '--json']),
      ).toEqual({
        ok: true,
        command: {
          kind: 'query',
          json: true,
          query: { mode: 'search', text: '-h' },
        },
      });
      expect(
        parseCliArgs(['query', '--search', '--help', '--json']),
      ).toEqual({
        ok: true,
        command: {
          kind: 'query',
          json: true,
          query: { mode: 'search', text: '--help' },
        },
      });
      expect(
        parseCliArgs(['query', '--search', '--json']),
      ).toEqual({
        ok: true,
        command: {
          kind: 'query',
          json: false,
          query: { mode: 'search', text: '--json' },
        },
      });
      expect(
        parseCliArgs(['query', '--before', '25', '--after', '25', '--json']),
      ).toEqual({
        ok: true,
        command: {
          kind: 'query',
          json: true,
          query: { mode: 'window', before: 25, after: 25 },
        },
      });
      expect(
        parseCliArgs([
          'act',
          'overlay-mode',
          '--mode',
          'top-only',
          '--json',
        ]),
      ).toEqual({
        ok: true,
        command: {
          kind: 'act',
          json: true,
          action: { action: 'overlay-mode', displayMode: 'top-only' },
        },
      });
    });

    it('rejects malformed, missing, conflicting, and unknown arguments with INVALID_ARGS', () => {
      const invalidCases: readonly (readonly string[])[] = [
        [],
        ['unknown-cmd'],
        ['status', '--bogus'],
        ['status', '--port', '0'],
        ['status', '--port', '70000'],
        ['status', '--port', 'abc'],
        ['query', '--limit', '51'],
        ['query', '--limit', '0'],
        ['query', '--before', '26'],
        ['query', '--after', '26'],
        ['query', '--offset', '-1'],
        ['query', '--mode', 'bogus'],
        ['query', '--search', 'hi', '--start-ms', '0', '--end-ms', '1000'],
        ['query', '--start-ms', '5000'],
        ['query', '--start-ms', '9000', '--end-ms', '4000'],
        ['query', '--field', 'side'],
        ['act'],
        ['act', 'not-an-action'],
        ['query', '--mode', 'saved-get'],
        ['query', '--mode', 'saved-get', '--id', '../../secret'],
        ['query', '--mode', 'saved-search', '--field', 'top'],
        ['query', '--mode', 'saved-search', '--before', '2'],
        ['query', '--mode', 'saved-search', '--limit', '51'],
        ['act', 'toggle-play', '--expected-selection-generation', '-1'],
        ['act', 'seek-to'],
        ['act', 'seek-to', '--time-ms', '-10'],
        ['act', 'seek-relative', '--delta-ms', 'NaN'],
        ['act', 'toggle-play', '--time-ms', '1000'],
        ['act', 'focus-tab', '--tab-id', 'none'],
        ['act', 'overlay-mode', '--mode', 'tri-lingual'],
        ['act', 'overlay-lock', '--locked', 'yes'],
        ['act', 'overlay-dock', '--dock-enabled', '1'],
        ['snapshot', '--json', '--json'],
      ];

      for (const argv of invalidCases) {
        const result = parseCliArgs(argv);
        expect(result.ok, `Expected INVALID_ARGS for ${JSON.stringify(argv)}`).toBe(
          false,
        );
        if (!result.ok) {
          expect(result.code).toBe('INVALID_ARGS');
        }
      }

      const unknownActFlag = parseCliArgs(['act', 'toggle-play', '--bogus']);
      expect(unknownActFlag).toEqual({
        ok: false,
        code: 'INVALID_ARGS',
        error: 'Unknown option for act: --bogus',
        json: false,
      });

      const unknownQueryFlag = parseCliArgs(['query', '--bogus', '--json']);
      expect(unknownQueryFlag).toEqual({
        ok: false,
        code: 'INVALID_ARGS',
        error: 'Unknown option for query: --bogus',
        json: true,
      });
    });
  });

  describe('in-process runCli envelope, exit codes, and secret redaction', () => {
    it('emits deterministic JSON envelopes for exit codes 0, 2, 3, 4, and 5 and redacts secrets', async () => {
      const state = makeMockState();
      const mockClient: CliCompanionClient = {
        fetchState: async () => state,
        dispatchCommand: async (_opts, cmd) => ({
          version: 1,
          type: 'command-ack',
          cmdId: cmd.cmdId ?? 'cmd-1',
          ok: false,
          error: 'extension-disconnected',
          handledAtEpochMs: 100_000,
        }),
        dispatchOverlayControl: async () => undefined,
        readSessionMeta: async () => ({
          port: 47821,
          pid: 9999,
          startedAtEpochMs: 1_700_000_000_000,
        }),
      };

      const helpPlain = await runInProcess(['--help'], { client: mockClient });
      expect(helpPlain.exitCode).toBe(0);
      expect(helpPlain.stdout).toContain('Usage: duetsub');
      expect(helpPlain.stderr).toBe('');

      const badArgs = await runInProcess(['act', 'seek-to', '--json'], {
        client: mockClient,
      });
      expect(badArgs.exitCode).toBe(2);
      expect(badArgs.stderr).toBe('');
      expect(JSON.parse(badArgs.stdout)).toMatchObject({
        ok: false,
        code: 'INVALID_ARGS',
        data: null,
      });

      const denied = await runInProcess(['act', 'exit-pip', '--json'], {
        client: mockClient,
      });
      expect(denied.exitCode).toBe(3);
      expect(JSON.parse(denied.stdout)).toMatchObject({
        ok: false,
        code: 'ACTION_NOT_ALLOWED',
        data: { action: 'exit-pip', dryRun: false, allowed: false },
      });

      const secretToken = 'super-secret-token-xyz-987654321';
      const secretApiKey = 'sk-secret-api-key-9999';
      const secretUrl = `ws://127.0.0.1:47821/ws?role=pane&token=${secretToken}`;
      const unreachable = await runInProcess(['snapshot', '--json'], {
        client: {
          ...mockClient,
          fetchState: async () => {
            throw new CompanionClientError(
              'HUB_UNREACHABLE',
              `Failed connecting to ${secretUrl} {"sessionToken":"${secretToken}","apiKey":"${secretApiKey}"} sessionToken="${secretToken}" token=${secretToken}`,
            );
          },
        },
      });
      expect(unreachable.exitCode).toBe(4);
      expect(unreachable.stdout).not.toContain(secretToken);
      expect(unreachable.stdout).not.toContain(secretApiKey);
      expect(unreachable.stdout).not.toContain('sessionToken');
      expect(unreachable.stdout).not.toContain('apiKey');
      expect(unreachable.stdout).not.toContain('ws://127.0.0.1');
      expect(unreachable.stderr).toBe('');
      expect(JSON.parse(unreachable.stdout)).toMatchObject({
        ok: false,
        code: 'HUB_UNREACHABLE',
        data: null,
      });

      const overRadius = await runInProcess(['query', '--before', '26', '--json'], {
        client: mockClient,
      });
      expect(overRadius.exitCode).toBe(2);
      expect(JSON.parse(overRadius.stdout)).toMatchObject({
        ok: false,
        code: 'INVALID_ARGS',
        data: null,
      });

      const searchDashH = await runInProcess(
        ['query', '--search', '-h', '--json'],
        { client: mockClient },
      );
      expect(searchDashH.exitCode).toBe(0);
      expect(JSON.parse(searchDashH.stdout)).toMatchObject({
        ok: true,
        code: 'OK',
        data: { mode: 'search', matchedCount: 0 },
      });

      let readSessionCalls = 0;
      const seenCredentialPorts: number[] = [];
      const singleReadClient: CliCompanionClient = {
        ...mockClient,
        readSessionMeta: undefined,
        readSession: async () => {
          readSessionCalls += 1;
          return {
            meta: {
              port: 47821,
              pid: 9999,
              startedAtEpochMs: 1_700_000_000_000,
            },
            credentials: {
              port: 47821,
              wsUrl: 'ws://127.0.0.1:47821/ws?role=pane',
              sessionToken: 'single-read-token',
            },
          };
        },
        fetchState: async (opts) => {
          if (opts.credentials) seenCredentialPorts.push(opts.credentials.port);
          return state;
        },
        dispatchCommand: async (opts, cmd) => {
          if (opts.credentials) seenCredentialPorts.push(opts.credentials.port);
          expect(cmd).toMatchObject({
            targetTabId: 42, expectedEpisodeKey: 'ep-42',
            expectedContentGeneration: 2, expectedSelectionGeneration: 0,
          });
          return {
            version: 1,
            type: 'command-ack',
            cmdId: cmd.cmdId ?? 'cmd-1',
            ok: true,
            appliedTimeMs: 6000,
            paused: true,
            handledAtEpochMs: 100_000,
          };
        },
      };
      const singleReadAct = await runInProcess(
        ['act', 'seek-to', '--time-ms', '6000', '--port', '47821', '--json', '--session-file', '/tmp/one-read.json'],
        { client: singleReadClient },
      );
      expect(singleReadAct.exitCode).toBe(0);
      expect(readSessionCalls).toBe(1);
      expect(seenCredentialPorts).toEqual([47821, 47821]);
      expect(singleReadAct.stdout).not.toContain('single-read-token');

      const disconnected = await runInProcess(['act', 'toggle-play', '--json'], {
        client: mockClient,
      });
      expect(disconnected.exitCode).toBe(5);
      expect(JSON.parse(disconnected.stdout)).toMatchObject({
        ok: false,
        code: 'EXTENSION_DISCONNECTED',
        data: { action: 'toggle-play', executed: false },
      });

      const noTab = await runInProcess(['query', '--json'], {
        client: {
          ...mockClient,
          fetchState: async () =>
            makeMockState({ activeSnapshot: null, activeTick: null }),
        },
      });
      expect(noTab.exitCode).toBe(5);
      expect(JSON.parse(noTab.stdout)).toMatchObject({
        ok: false,
        code: 'NO_ACTIVE_TAB',
        data: null,
      });

      const statusHuman = await runInProcess(['status'], {
        client: mockClient,
        env: { DUETSUB_SESSION_FILE: '/tmp/mock-session.json' },
      });
      expect(statusHuman.exitCode).toBe(0);
      expect(statusHuman.stdout).toContain('Hub: 127.0.0.1:47821');
      expect(statusHuman.stdout).toContain('Active tab: #42');
      expect(statusHuman.stderr).toBe('');
    });
  });

  it('queries saved excerpts from a standalone CLI without reading a session or contacting an occupied port', async () => {
    const home = await mkdtemp(path.join(tmpdir(), 'duetsub-offline-cli-'));
    let connections = 0;
    const occupied = createServer((socket) => {
      connections++;
      socket.destroy();
    });
    try {
      await new Promise<void>((resolve, reject) => {
        occupied.once('error', reject);
        occupied.listen(0, '127.0.0.1', resolve);
      });
      const address = occupied.address();
      if (!address || typeof address === 'string') throw new Error('No loopback address');
      const cli = path.join(home, 'cli.cjs');
      await esbuild({
        entryPoints: [cliEntry], outfile: cli, bundle: true, platform: 'node', format: 'cjs',
        target: 'node20', external: ['bufferutil', 'utf-8-validate'],
      });
      const dir = excerptDirectory(home);
      const { id } = await saveExcerpt(makeMockState().activeSnapshot!, ['cue-0', 'cue-2'], dir);
      const session = path.join(home, 'absent-session.json');
      const env = { ...process.env, HOME: home, DUETSUB_SESSION_FILE: session,
        DUETSUB_COMPANION_PORT: String(address.port) };
      for (const [query, args] of [
        [{ mode: 'saved-search' }, []],
        [{ mode: 'saved-search', text: '海港' }, ['--search', '海港']],
        [{ mode: 'saved-get', id, offset: 1, limit: 1 }, ['--id', id, '--offset', '1', '--limit', '1']],
        [{ mode: 'saved-get', id: '00000000-0000-4000-8000-000000000000' },
          ['--id', '00000000-0000-4000-8000-000000000000']],
      ] as const) {
        const expected = await querySaved(query, dir);
        const result = await spawnCli(cli, [
          'query', '--mode', query.mode, ...args, '--json', '--port', String(address.port),
        ], env);
        expect(result.exitCode).toBe(expected.ok ? 0 : CLI_EXIT_CODES.RUNTIME_ERROR);
        expect(result.stderr).toBe('');
        expect(JSON.parse(result.stdout)).toEqual(expected);
      }
      const human = await runInProcess(['query', '--mode', 'saved-get', '--id', id], { env });
      expect(human.stdout).toContain('海港');
      expect(human.stdout).not.toContain('ep-42');
      expect(existsSync(session)).toBe(false);
      expect(connections).toBe(0);
    } finally {
      occupied.close();
      await rm(home, { recursive: true, force: true });
    }
  });

  describe('live CompanionHub integration, concurrency, and bundled binary', () => {
    it('executes status, snapshot, query, act, error exit codes, and 5 concurrent snapshots against a live Hub without leaking secrets', async () => {
      const root = await mkdtemp(path.join(tmpdir(), 'duetsub-cli-live-'));
      const sessionFile = path.join(root, 'session.json');
      const tempCliBundle = path.join(root, 'cli.cjs');
      const hub = new CompanionHub({ port: 0, sessionFilePath: sessionFile });
      let extWs: WebSocket | null = null;

      try {
        await esbuild({
          entryPoints: [cliEntry],
          outfile: tempCliBundle,
          bundle: true,
          platform: 'node',
          format: 'cjs',
          target: 'node20',
          banner: { js: '#!/usr/bin/env node' },
          external: ['bufferutil', 'utf-8-validate'],
        });
        await chmod(tempCliBundle, 0o755);

        const address = await hub.start();
        const bootstrap = hub.getBootstrapPayload();
        const token = bootstrap.sessionToken;
        const wsUrl = bootstrap.wsUrl;

        extWs = new WebSocket(
          `ws://127.0.0.1:${address.port}/ws?role=extension`,
          { origin: `chrome-extension://${COMPANION_STABLE_EXTENSION_ID}` },
        );

        const receivedCommands: string[] = [];
        let currentTimeMs = 12_500;
        let paused = true;
        const lines = makeLines(20);
        const generation = {
          contentGeneration: 2,
          selectionGeneration: 0,
          clockGeneration: 1,
        };

        await new Promise<void>((resolve, reject) => {
          extWs!.once('error', reject);
          extWs!.on('message', (raw) => {
            const parsed = parseCompanionWireMessage(JSON.parse(raw.toString()));
            if (parsed?.type === 'pong') {
              resolve();
              return;
            }
            if (parsed?.type === 'companion-command') {
              receivedCommands.push(parsed.action);
              if (parsed.action === 'seek-to') currentTimeMs = parsed.timeMs;
              else if (parsed.action === 'seek-relative') {
                currentTimeMs = Math.max(0, currentTimeMs + parsed.deltaMs);
              } else if (parsed.action === 'toggle-play') {
                paused = !paused;
              }
              extWs!.send(
                JSON.stringify({
                  version: 1,
                  type: 'command-ack',
                  cmdId: parsed.cmdId,
                  ok: true,
                  appliedTimeMs: currentTimeMs,
                  paused,
                  handledAtEpochMs: Date.now(),
                }),
              );
              extWs!.send(
                JSON.stringify({
                  version: 1,
                  type: 'playback-tick',
                  tabId: 42,
                  generation: {
                    ...generation,
                    clockGeneration: generation.clockGeneration + receivedCommands.length,
                  },
                  timeMs: currentTimeMs,
                  paused,
                  playbackRate: 1,
                  sentAtEpochMs: Date.now(),
                  pip: { active: false },
                }),
              );
            }
          });
          extWs!.once('open', () => {
            for (const frame of [
              {
                type: 'session-snapshot',
                selectionGuard: true,
                tabId: 42,
                siteId: 'youtube',
                title: 'Live Show\n\u202EInjected',
                episodeKey: 'ep-live-42',
                generation,
                topLang: 'en',
                bottomLang: 'zh-Hans',
                lines,
              },
              {
                type: 'playback-tick',
                tabId: 42,
                generation,
                timeMs: currentTimeMs,
                paused,
                playbackRate: 1,
                sentAtEpochMs: Date.now(),
                pip: { active: false },
              },
              { type: 'ping', sentAtEpochMs: 101 },
            ]) {
              extWs!.send(JSON.stringify({ version: 1, ...frame }));
            }
          });
        });

        const cleanEnv = { ...process.env };
        delete cleanEnv.VITEST;
        delete cleanEnv.DUETSUB_SESSION_FILE;
        delete cleanEnv.DUETSUB_COMPANION_PORT;

        const binsToCheck = [tempCliBundle];
        if (existsSync(distCliPath)) {
          binsToCheck.push(distCliPath);
        }

        const assertNoSecretLeak = (run: CapturedRun) => {
          expect(run.stdout).not.toContain(token);
          expect(run.stderr).not.toContain(token);
          expect(run.stdout).not.toContain(wsUrl);
          expect(run.stderr).not.toContain(wsUrl);
          expect(run.stdout).not.toContain('sessionToken');
          expect(run.stdout).not.toContain('wsUrl');
        };

        for (const binPath of binsToCheck) {
          const statusRes = await spawnCli(
            binPath,
            ['status', '--json', '--session-file', sessionFile, '--port', String(address.port)],
            cleanEnv,
          );
          expect(statusRes.exitCode).toBe(0);
          assertNoSecretLeak(statusRes);
          const statusEnv = JSON.parse(statusRes.stdout) as CliEnvelope<Record<string, unknown>>;
          expect(statusEnv).toMatchObject({
            ok: true,
            code: 'OK',
            data: {
              reachable: true,
              hub: { port: address.port, pid: process.pid, trackedTabs: 1, activeTabId: 42 },
              activeTab: { tabId: 42, title: 'Live Show Injected', lineCount: 20 },
              untrustedExternalData: true,
            },
            error: null,
          });
        }

        const snapRes = await spawnCli(
          tempCliBundle,
          ['snapshot', '--json', '--session-file', sessionFile],
          cleanEnv,
        );
        expect(snapRes.exitCode).toBe(0);
        assertNoSecretLeak(snapRes);
        expect(JSON.parse(snapRes.stdout)).toMatchObject({
          ok: true,
          code: 'OK',
          data: {
            hub: { port: address.port, role: 'follower', trackedTabs: 1 },
            activeTab: { tabId: 42, episodeKey: 'ep-live-42', lineCount: 20 },
            playback: { timeMs: 12_500, paused: true, pip: { active: false } },
            activeCueWindow: { activeIndex: 3, current: { index: 3 } },
            untrustedExternalData: true,
          },
          error: null,
        });

        const windowQuery = await spawnCli(
          tempCliBundle,
          ['query', '--around-ms', '8500', '--before', '1', '--after', '1', '--json', '--session-file', sessionFile],
          cleanEnv,
        );
        expect(windowQuery.exitCode).toBe(0);
        assertNoSecretLeak(windowQuery);
        expect(JSON.parse(windowQuery.stdout)).toMatchObject({
          ok: true,
          code: 'OK',
          data: {
            mode: 'window',
            matchedCount: 3,
            items: [{ index: 1 }, { index: 2 }, { index: 3 }],
          },
        });

        const searchQuery = await spawnCli(
          tempCliBundle,
          ['query', '--search', 'SIGNAL', '--field', 'top', '--limit', '3', '--json', '--session-file', sessionFile],
          cleanEnv,
        );
        expect(searchQuery.exitCode).toBe(0);
        assertNoSecretLeak(searchQuery);
        expect(JSON.parse(searchQuery.stdout)).toMatchObject({
          ok: true,
          code: 'OK',
          data: { mode: 'search', matchedCount: 5, limit: 3, truncated: true },
        });

        const rangeQuery = await spawnCli(
          tempCliBundle,
          ['query', '--start-ms', '4000', '--end-ms', '12000', '--json', '--session-file', sessionFile],
          cleanEnv,
        );
        expect(rangeQuery.exitCode).toBe(0);
        assertNoSecretLeak(rangeQuery);
        expect(JSON.parse(rangeQuery.stdout)).toMatchObject({
          ok: true,
          code: 'OK',
          data: { mode: 'range', matchedCount: 2, items: [{ index: 1 }, { index: 2 }] },
        });

        const dryRunRes = await spawnCli(
          tempCliBundle,
          ['act', 'seek-to', '--time-ms', '6000', '--dry-run', '--json', '--session-file', sessionFile],
          cleanEnv,
        );
        expect(dryRunRes.exitCode).toBe(0);
        expect(receivedCommands).toEqual([]);
        expect(JSON.parse(dryRunRes.stdout)).toEqual({
          ok: true,
          code: 'OK',
          data: { action: 'seek-to', dryRun: true, allowed: true, executed: false },
          error: null,
        });

        const seekRes = await spawnCli(
          tempCliBundle,
          [
            'act',
            'seek-to',
            '--time-ms',
            '6000',
            '--expected-episode-key',
            'ep-live-42',
            '--expected-content-generation',
            '2',
            '--json',
            '--session-file',
            sessionFile,
          ],
          cleanEnv,
        );
        expect(seekRes.exitCode).toBe(0);
        assertNoSecretLeak(seekRes);
        expect(JSON.parse(seekRes.stdout)).toMatchObject({
          ok: true,
          code: 'OK',
          data: { action: 'seek-to', executed: true, appliedTimeMs: 6000 },
        });

        const relSeekRes = await spawnCli(
          tempCliBundle,
          ['act', 'seek-relative', '--delta-ms', '-2000', '--json', '--session-file', sessionFile],
          cleanEnv,
        );
        expect(relSeekRes.exitCode).toBe(0);
        expect(JSON.parse(relSeekRes.stdout)).toMatchObject({
          ok: true,
          code: 'OK',
          data: { action: 'seek-relative', executed: true, appliedTimeMs: 4000 },
        });

        const modeRes = await spawnCli(
          tempCliBundle,
          ['act', 'overlay-mode', '--mode', 'top-only', '--json', '--session-file', sessionFile],
          cleanEnv,
        );
        expect(modeRes.exitCode).toBe(0);
        expect(JSON.parse(modeRes.stdout)).toMatchObject({
          ok: true,
          code: 'OK',
          data: {
            action: 'overlay-mode',
            executed: true,
            control: { displayMode: 'top-only' },
          },
        });

        const deniedRes = await spawnCli(
          tempCliBundle,
          ['act', 'exit-pip', '--json', '--session-file', sessionFile],
          cleanEnv,
        );
        expect(deniedRes.exitCode).toBe(3);
        assertNoSecretLeak(deniedRes);
        expect(JSON.parse(deniedRes.stdout)).toMatchObject({
          ok: false,
          code: 'ACTION_NOT_ALLOWED',
        });

        const staleRes = await spawnCli(
          tempCliBundle,
          ['act', 'toggle-play', '--expected-episode-key', 'wrong-ep', '--json', '--session-file', sessionFile],
          cleanEnv,
        );
        expect(staleRes.exitCode).toBe(5);
        assertNoSecretLeak(staleRes);
        expect(JSON.parse(staleRes.stdout)).toMatchObject({
          ok: false,
          code: 'STALE_EPISODE',
        });

        const wrongPortRes = await spawnCli(
          tempCliBundle,
          ['snapshot', '--json', '--session-file', sessionFile, '--port', String(address.port === 65535 ? 65534 : address.port + 1)],
          cleanEnv,
        );
        expect(wrongPortRes.exitCode).toBe(4);
        assertNoSecretLeak(wrongPortRes);
        expect(JSON.parse(wrongPortRes.stdout)).toMatchObject({
          ok: false,
          code: 'HUB_UNREACHABLE',
        });

        const missingSessionRes = await spawnCli(
          tempCliBundle,
          ['status', '--json', '--session-file', path.join(root, 'missing.json')],
          cleanEnv,
        );
        expect(missingSessionRes.exitCode).toBe(4);
        assertNoSecretLeak(missingSessionRes);
        expect(JSON.parse(missingSessionRes.stdout)).toMatchObject({
          ok: false,
          code: 'HUB_UNREACHABLE',
        });

        const concurrentRuns = await Promise.all(
          Array.from({ length: 5 }, () =>
            spawnCli(
              tempCliBundle,
              ['snapshot', '--json', '--session-file', sessionFile],
              cleanEnv,
            ),
          ),
        );
        for (const run of concurrentRuns) {
          expect(run.exitCode).toBe(0);
          assertNoSecretLeak(run);
          const parsed = JSON.parse(run.stdout) as CliEnvelope<{
            activeTab: { tabId: number };
            overlay: { displayMode: string };
          }>;
          expect(parsed.ok).toBe(true);
          expect(parsed.code).toBe('OK');
          expect(parsed.data?.activeTab.tabId).toBe(42);
          expect(parsed.data?.overlay.displayMode).toBe('top-only');
        }
      } finally {
        extWs?.terminate();
        await hub.stop();
        await rm(root, { recursive: true, force: true });
      }
    }, 20_000);
  });

  describe('install-local.mjs standalone installation', () => {
    async function fixture() {
      const root = await mkdtemp(path.join(tmpdir(), 'duetsub-install-test-'));
      const pluginsDir = path.join(root, 'plugins');
      const binDir = path.join(root, 'bin');
      const plugin = path.join(pluginsDir, 'duetsub-companion');
      const cli = path.join(binDir, 'duetsub');
      const install = (...args: string[]) => execFileSync(process.execPath, [installLocalScript, ...args], {
        env: { ...process.env, DUETSUB_PLUGINS_DIR: pluginsDir, DUETSUB_CLI_BIN_DIR: binDir },
        stdio: 'pipe',
      });
      return { root, pluginsDir, binDir, plugin, cli, install };
    }

    it('migrates both links to self-contained copies and supports in-place upgrades', async ({ onTestFinished }) => {
      const { root, pluginsDir, binDir, plugin, cli, install } = await fixture();
      onTestFinished(() => rm(root, { recursive: true, force: true }));
      await mkdir(pluginsDir);
      await mkdir(binDir);
      await symlink(pluginRoot, plugin);
      await symlink(distCliPath, cli);

      install();
      expect((await lstat(plugin)).isDirectory()).toBe(true);
      expect((await lstat(cli)).isFile()).toBe(true);
      expect((await readdir(plugin)).sort()).toEqual(['assets', 'dist', 'mcp_config.json', 'plugin.json']);
      expect((await readdir(path.join(plugin, 'dist'))).sort()).toEqual(['cli.cjs', 'pane.html', 'server.cjs']);
      for (const file of await readdir(plugin, { recursive: true })) {
        const installed = path.join(plugin, file);
        const stat = await lstat(installed);
        expect(stat.isSymbolicLink(), file).toBe(false);
        if (stat.isFile()) {
          const contents = await readFile(installed, 'utf8');
          expect(contents.includes(path.dirname(pluginRoot)), file).toBe(false);
          expect(contents.includes('/Volumes/'), file).toBe(false);
        }
      }
      const bundledCli = path.join(plugin, 'dist', 'cli.cjs');
      for (const file of [cli, bundledCli]) {
        expect((await lstat(file)).mode & 0o777).toBe(0o755);
        expect((await readFile(file)).equals(await readFile(distCliPath))).toBe(true);
      }
      expect(execFileSync(cli, ['--help'], { cwd: root, encoding: 'utf8' })).toContain('Usage: duetsub');

      await writeFile(path.join(plugin, 'dist', 'pane.html'), 'old pane');
      install();
      expect(await readFile(path.join(plugin, 'dist', 'pane.html'), 'utf8')).not.toBe('old pane');
      expect(await readdir(pluginsDir)).toEqual(['duetsub-companion']);
      expect(await readdir(binDir)).toEqual(['duetsub']);
    }, 15_000);

    it('protects unmanaged destinations before publishing either copy and honors --no-cli and --force', async ({ onTestFinished }) => {
      const { root, binDir, plugin, cli, install } = await fixture();
      onTestFinished(() => rm(root, { recursive: true, force: true }));
      await mkdir(binDir);
      await writeFile(cli, 'custom-user-binary');
      expect(() => install()).toThrow(/--force/);
      expect(existsSync(plugin)).toBe(false);

      install('--no-cli');
      expect((await lstat(plugin)).isDirectory()).toBe(true);
      expect(await readFile(cli, 'utf8')).toBe('custom-user-binary');

      await rm(plugin, { recursive: true });
      await mkdir(plugin);
      const custom = path.join(plugin, 'custom');
      await writeFile(custom, 'keep');
      expect(() => install('--no-cli')).toThrow(/--force/);
      expect(await readFile(custom, 'utf8')).toBe('keep');

      await rm(custom);
      const manifest = path.join(plugin, 'plugin.json');
      await writeFile(manifest, '{"name":"duetsub-companion"}');
      expect(() => install('--no-cli')).toThrow(/--force/);
      expect(await readFile(manifest, 'utf8')).toBe('{"name":"duetsub-companion"}');

      install('--force');
      expect(existsSync(path.join(plugin, 'dist', 'server.cjs'))).toBe(true);
      expect((await lstat(plugin)).isDirectory()).toBe(true);
      expect((await lstat(cli)).isFile()).toBe(true);
      expect(execFileSync(cli, ['--help'], { encoding: 'utf8' })).toContain('Usage: duetsub');
    }, 15_000);
  });
});
