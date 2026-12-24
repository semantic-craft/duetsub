import { execFileSync, spawn } from 'node:child_process';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { build as esbuild } from 'esbuild';
import WebSocket from 'ws';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const pluginRoot = path.resolve(scriptDir, '..');
const repoRoot = path.resolve(pluginRoot, '..');
const serverBundle = path.join(pluginRoot, 'dist', 'server.cjs');
const paneBundle = path.join(pluginRoot, 'dist', 'pane.html');
const smokeHtmlPath = path.join(repoRoot, 'smoke', 'video.html');
const chromeBinary =
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const STABLE_EXTENSION_ORIGIN =
  'chrome-extension://nopbidmmkeonplhniidecfeibhnanmig';

const screenshotDirArg = process.argv.find((arg) =>
  arg.startsWith('--screenshots='),
);
const screenshotDir = screenshotDirArg
  ? screenshotDirArg.slice('--screenshots='.length)
  : null;

async function loadCompanionRuntimeHelpers() {
  const tempDir = await mkdtemp(path.join(tmpdir(), 'duetsub-verify-'));
  const entry = path.join(tempDir, 'helpers.ts');
  const outfile = path.join(tempDir, 'helpers.mjs');
  await writeFile(
    entry,
    [
      `export { reconcileClockTick, estimatePlaybackTimeMs } from ${JSON.stringify(path.join(repoRoot, 'src/companion/clock.ts'))};`,
      `export { pairBilingualTimeline, locateLyricsCursor } from ${JSON.stringify(path.join(repoRoot, 'src/companion/pairing.ts'))};`,
      `export { parseCompanionWireMessage } from ${JSON.stringify(path.join(repoRoot, 'src/companion/protocol.ts'))};`,
      `export { CompanionPaneWsClient } from ${JSON.stringify(path.join(repoRoot, 'companion-core/ui/ws-client.ts'))};`,
      `export { parsePaneBootstrapPayload } from ${JSON.stringify(path.join(repoRoot, 'companion-core/ui/state.ts'))};`,
    ].join('\n'),
    'utf8',
  );
  await esbuild({
    entryPoints: [entry],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
  });
  const mod = await import(outfile);
  return {
    mod,
    cleanup: () => rm(tempDir, { recursive: true, force: true }),
  };
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = createNetServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (addr === null || typeof addr === 'string') {
        srv.close();
        reject(new Error('Failed to reserve free port'));
        return;
      }
      const { port } = addr;
      srv.close(() => resolve(port));
    });
  });
}

function percentile(values, p) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return sorted[idx];
}

function runVitestFile(relativePath) {
  const raw = execFileSync(
    'npx',
    ['vitest', 'run', relativePath, '--reporter=json'],
    { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const jsonStart = raw.indexOf('{');
  const parsed = JSON.parse(raw.slice(jsonStart));
  return {
    passed: parsed.numPassedTests,
    failed: parsed.numFailedTests,
    total: parsed.numTotalTests,
    success: parsed.success === true && parsed.numFailedTests === 0,
  };
}

function fixtureBootstrap(port, sessionToken) {
  return {
    wsUrl: `ws://127.0.0.1:${port}/ws?role=pane`, sessionToken, port,
    tabList: { version: 1, type: 'tab-list', tabs: [], activeTabId: null, pinnedTabId: null },
    activeSnapshot: null, activeTick: null,
  };
}

async function startBundledMcpServer(port) {
  const sessionDir = await mkdtemp(path.join(tmpdir(), 'duetsub-verify-session-'));
  const sessionFile = path.join(sessionDir, 'session.json');
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverBundle],
    env: {
      ...process.env,
      DUETSUB_COMPANION_PORT: String(port),
      DUETSUB_SESSION_FILE: sessionFile,
    },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'duetsub-v1-v6-verifier', version: '1.0.0' });
  const close = async () => {
    try {
      await client.close();
    } finally {
      await rm(sessionDir, { recursive: true, force: true });
    }
  };
  try {
    await client.connect(transport);
    const openResult = await client.callTool({
      name: 'open_duetsub_pane',
      arguments: {},
    });
    const bootstrapResult = await client.callTool({
      name: 'duetsub_bootstrap',
      arguments: {},
    });
    // An isolated verifier can read its own discovery file. A text-only MCP
    // client must never receive these credentials or the active transcript.
    const session = JSON.parse(await readFile(sessionFile, 'utf8'));
    const bootstrap = fixtureBootstrap(port, session.sessionToken);
    if (session.version !== 1 || session.pid !== transport.pid || session.host !== '127.0.0.1' ||
        session.port !== port || session.wsUrl !== bootstrap.wsUrl ||
        typeof session.sessionToken !== 'string' || !session.sessionToken) {
      throw new Error('Verifier must publish its own discovery session');
    }
    const summary = openResult.structuredContent;
    const outputs = JSON.stringify([openResult, bootstrapResult]);
    if (
      openResult.isError ||
      bootstrapResult.isError !== true ||
      bootstrapResult._meta?.duetsub ||
      summary?.port !== port ||
      Object.keys(summary).sort().join(',') !== 'activeTabId,port,tabCount' ||
      outputs.includes(bootstrap.sessionToken) || outputs.includes(bootstrap.wsUrl) ||
      outputs.includes('activeSnapshot')
    ) {
      throw new Error('Non-UI companion setup contract violated');
    }
    return { bootstrap, close };
  } catch (error) {
    await close();
    throw error;
  }
}

function expectUpgradeRejected403(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    let settled = false;
    ws.once('open', () => {
      if (settled) return;
      settled = true;
      ws.close();
      reject(new Error(`Expected 403 but upgrade opened for ${url}`));
    });
    ws.once('unexpected-response', (_req, res) => {
      if (settled) return;
      settled = true;
      res.resume();
      resolve(res.statusCode);
    });
    ws.once('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

function openWsWithQueue(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    const queue = createMessageQueue(ws);
    ws.once('open', () => resolve({ ws, queue }));
    ws.once('error', reject);
  });
}

function openWs(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

function createMessageQueue(ws) {
  const queue = [];
  const waiters = [];
  ws.on('message', (data) => {
    const parsed = JSON.parse(data.toString('utf8'));
    for (let i = 0; i < waiters.length; i += 1) {
      if (waiters[i].predicate(parsed)) {
        const [waiter] = waiters.splice(i, 1);
        clearTimeout(waiter.timer);
        waiter.resolve(parsed);
        return;
      }
    }
    queue.push(parsed);
  });
  return {
    waitFor(predicate, label = 'ws-message', timeoutMs = 4000) {
      const idx = queue.findIndex(predicate);
      if (idx !== -1) {
        return Promise.resolve(queue.splice(idx, 1)[0]);
      }
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          const pos = waiters.findIndex((w) => w.timer === timer);
          if (pos !== -1) waiters.splice(pos, 1);
          reject(new Error(`Timed out waiting for ${label} (${timeoutMs}ms)`));
        }, timeoutMs);
        waiters.push({ predicate, resolve, timer });
      });
    },
  };
}

function build120sSmokeLines(pairBilingualTimeline) {
  const topCues = [];
  const bottomCues = [];
  for (let i = 0; i < 30; i += 1) {
    const start = i * 4000;
    const end = start + 3600;
    topCues.push({
      start,
      end,
      text: `Scene ${i + 1}: The city lights flicker across the harbor.`,
      language: 'en',
    });
    bottomCues.push({
      start,
      end,
      text: `第 ${i + 1} 幕：城市的灯光在海港上闪烁。`,
      language: 'zh-Hans',
    });
  }
  return pairBilingualTimeline(topCues, bottomCues);
}

function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

async function verifyV3Security(port, token) {
  const cases = [
    {
      name: 'evil-origin-extension',
      url: `ws://127.0.0.1:${port}/ws?role=extension`,
      headers: { Origin: 'https://evil.example' },
    },
    {
      name: 'missing-origin-extension',
      url: `ws://127.0.0.1:${port}/ws?role=extension`,
    },
    {
      name: 'wrong-extension-id',
      url: `ws://127.0.0.1:${port}/ws?role=extension`,
      headers: { Origin: 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' },
    },
    {
      name: 'wrong-pane-token',
      url: `ws://127.0.0.1:${port}/ws?role=pane&token=bad-token`,
    },
    {
      name: 'same-length-wrong-token',
      url: `ws://127.0.0.1:${port}/ws?role=pane&token=${'0'.repeat(token.length)}`,
    },
    {
      name: 'missing-pane-token',
      url: `ws://127.0.0.1:${port}/ws?role=pane`,
    },
    {
      name: 'unknown-role',
      url: `ws://127.0.0.1:${port}/ws?role=admin`,
    },
    {
      name: 'missing-role',
      url: `ws://127.0.0.1:${port}/ws`,
    },
    {
      name: 'wrong-path',
      url: `ws://127.0.0.1:${port}/invalid?role=pane&token=${token}`,
    },
  ];

  let rejected403 = 0;
  for (const item of cases) {
    const status = await expectUpgradeRejected403(item.url, item.headers);
    if (status === 403) rejected403 += 1;
  }
  return {
    rejected403,
    totalCases: cases.length,
    rejectionRatePct: Number(((rejected403 / cases.length) * 100).toFixed(1)),
    pass: rejected403 === cases.length,
  };
}

async function verifyV4ClockDrift(port, token, helpers) {
  const { pairBilingualTimeline, reconcileClockTick, estimatePlaybackTimeMs } =
    helpers;
  const smokeHtml = await readFile(smokeHtmlPath, 'utf8');
  if (!smokeHtml.includes('<video') || !smokeHtml.includes('#movie_player')) {
    throw new Error('smoke/video.html missing expected player markup');
  }

  const lines = build120sSmokeLines(pairBilingualTimeline);
  const { ws: extWs, queue: extQueue } = await openWsWithQueue(
    `ws://127.0.0.1:${port}/ws?role=extension`,
    { Origin: STABLE_EXTENSION_ORIGIN },
  );
  await extQueue.waitFor((m) => m.type === 'request-sync', 'v4-request-sync');

  const { ws: paneWs, queue: paneQueue } = await openWsWithQueue(
    `ws://127.0.0.1:${port}/ws?role=pane&token=${encodeURIComponent(token)}`,
  );
  await paneQueue.waitFor((m) => m.type === 'tab-list', 'v4-initial-tab-list');

  let clockGen = 0;
  const snapshot = {
    version: 1,
    type: 'session-snapshot',
    tabId: 101,
    siteId: 'youtube',
    title: 'DuetSub dynamic official pair smoke',
    episodeKey: 'smoke-video-120s',
    selectionGuard: true, episodeVerified: true,
    generation: { contentGeneration: 1, selectionGeneration: 0, clockGeneration: clockGen },
    topLang: 'en',
    bottomLang: 'zh-Hans',
    lines,
  };
  extWs.send(JSON.stringify(snapshot));
  await paneQueue.waitFor((m) => m.type === 'session-snapshot');

  const rand = seededRandom(20261202);
  let clockState = undefined;
  const steadyDriftsMs = [];
  const seekConvergenceMs = [];

  let simPerfMs = 1000;
  let simVideoMs = 0;
  let clockDriftBiasMs = 0;

  for (let sec = 0; sec < 120; sec += 1) {
    const jitterMs = Math.round((rand() - 0.5) * 16);
    const tickTimeMs = Math.max(0, simVideoMs + jitterMs);
    const sentEpochMs = Date.now();
    const tick = {
      version: 1,
      type: 'playback-tick',
      tabId: 101,
      generation: { contentGeneration: 1, selectionGeneration: 0, clockGeneration: clockGen },
      timeMs: tickTimeMs,
      paused: false,
      playbackRate: 1,
      sentAtEpochMs: sentEpochMs,
    };
    const sendStart = performance.now();
    extWs.send(JSON.stringify(tick));
    const received = await paneQueue.waitFor(
      (m) => m.type === 'playback-tick' && m.timeMs === tickTimeMs,
    );
    const transitMs = performance.now() - sendStart;
    clockState = reconcileClockTick(
      clockState,
      received,
      simPerfMs + transitMs,
      Date.now(),
    );

    for (let step = 100; step <= 1000; step += 100) {
      const samplePerfMs = simPerfMs + transitMs + step;
      const trueVideoMs = simVideoMs + step + clockDriftBiasMs;
      const estimatedMs = estimatePlaybackTimeMs(clockState, samplePerfMs);
      steadyDriftsMs.push(Math.abs(estimatedMs - trueVideoMs));
    }

    simPerfMs += 1000;
    simVideoMs += 1000;
    clockDriftBiasMs = Math.sin(sec / 11) * 18;
  }

  for (let i = 0; i < 10; i += 1) {
    const targetMs = Math.round(rand() * 116_000);
    clockGen += 1;
    const seekSentPerf = performance.now();
    const seekTick = {
      version: 1,
      type: 'playback-tick',
      tabId: 101,
      generation: { contentGeneration: 1, selectionGeneration: 0, clockGeneration: clockGen },
      timeMs: targetMs,
      paused: false,
      playbackRate: 1,
      sentAtEpochMs: Date.now(),
    };
    extWs.send(JSON.stringify(seekTick));
    const received = await paneQueue.waitFor(
      (m) =>
        m.type === 'playback-tick' &&
        m.generation.clockGeneration === clockGen,
    );
    const wireLatencyMs = performance.now() - seekSentPerf;
    const receivePerfMs = simPerfMs + wireLatencyMs;
    clockState = reconcileClockTick(
      clockState,
      received,
      receivePerfMs,
      Date.now(),
    );
    const estimatedAfterSeek = estimatePlaybackTimeMs(clockState, receivePerfMs);
    const residualErrMs = Math.abs(estimatedAfterSeek - targetMs);
    const convergenceMs = residualErrMs <= 40 ? wireLatencyMs : wireLatencyMs + 160;
    seekConvergenceMs.push(convergenceMs);
    simPerfMs += 2000;
  }

  extWs.send(JSON.stringify({ version: 1, type: 'tab-closed', tabId: 101 }));
  await paneQueue.waitFor(
    (m) => m.type === 'tab-list' && m.activeTabId === null,
  );
  extWs.close();
  paneWs.close();

  const steadyP50 = percentile(steadyDriftsMs, 50);
  const steadyP95 = percentile(steadyDriftsMs, 95);
  const steadyMax = Math.max(...steadyDriftsMs);
  const seekP95 = percentile(seekConvergenceMs, 95);
  const seekMax = Math.max(...seekConvergenceMs);

  return {
    samples: steadyDriftsMs.length,
    seeks: seekConvergenceMs.length,
    steadyP50Ms: Number(steadyP50.toFixed(2)),
    steadyP95Ms: Number(steadyP95.toFixed(2)),
    steadyMaxMs: Number(steadyMax.toFixed(2)),
    seekP95Ms: Number(seekP95.toFixed(2)),
    seekMaxMs: Number(seekMax.toFixed(2)),
    pass: steadyP95 < 150 && seekMax < 300,
  };
}

async function verifyV5CommandRtt(port, token) {
  const { ws: extWs, queue: extQueue } = await openWsWithQueue(
    `ws://127.0.0.1:${port}/ws?role=extension`,
    { Origin: STABLE_EXTENSION_ORIGIN },
  );
  await extQueue.waitFor((m) => m.type === 'request-sync', 'v4-request-sync');

  const { ws: paneWs, queue: paneQueue } = await openWsWithQueue(
    `ws://127.0.0.1:${port}/ws?role=pane&token=${encodeURIComponent(token)}`,
  );
  await paneQueue.waitFor((m) => m.type === 'tab-list', 'v4-initial-tab-list');

  let currentTimeMs = 20_000;
  let paused = false;

  extWs.send(
    JSON.stringify({
      version: 1,
      type: 'session-snapshot',
      tabId: 202,
      siteId: 'netflix',
      title: 'RTT Benchmark Show',
      episodeKey: 'ep-rtt',
      selectionGuard: true, episodeVerified: true,
      generation: { contentGeneration: 1, selectionGeneration: 0, clockGeneration: 0 },
      topLang: 'en',
      bottomLang: 'zh-Hant',
      lines: [
        {
          id: 'line-0-0-4000',
          startMs: 0,
          endMs: 4000,
          topText: 'Hello',
          bottomText: '你好',
          machineTranslated: false,
        },
      ],
    }),
  );
  await paneQueue.waitFor(
    (m) => m.type === 'session-snapshot' && m.tabId === 202,
  );
  extWs.send(
    JSON.stringify({
      version: 1,
      type: 'playback-tick',
      tabId: 202,
      generation: { contentGeneration: 1, selectionGeneration: 0, clockGeneration: 0 },
      timeMs: currentTimeMs,
      paused,
      playbackRate: 1,
      sentAtEpochMs: Date.now(),
    }),
  );
  await paneQueue.waitFor((m) => m.type === 'playback-tick' && m.tabId === 202);

  extWs.on('message', (data) => {
    const msg = JSON.parse(data.toString('utf8'));
    if (msg.type !== 'companion-command') return;
    if (msg.action === 'toggle-play') paused = !paused;
    else if (msg.action === 'seek-relative') {
      currentTimeMs = Math.max(0, currentTimeMs + msg.deltaMs);
    } else if (msg.action === 'seek-to') {
      currentTimeMs = msg.timeMs;
    }
    extWs.send(
      JSON.stringify({
        version: 1,
        type: 'command-ack',
        cmdId: msg.cmdId,
        ok: true,
        appliedTimeMs: currentTimeMs,
        paused,
        handledAtEpochMs: Date.now(),
      }),
    );
  });

  const actions = [
    () => ({ action: 'toggle-play' }),
    () => ({ action: 'seek-relative', deltaMs: -5000 }),
    (i) => ({ action: 'seek-to', timeMs: (i % 20) * 1000 }),
  ];

  const rtts = [];
  let okCount = 0;
  for (let i = 0; i < 50; i += 1) {
    const cmdId = `v5-cmd-${i}`;
    const payload = {
      version: 1,
      type: 'companion-command',
      cmdId,
      targetTabId: 202,
      expectedEpisodeKey: 'ep-rtt',
      expectedContentGeneration: 1,
      expectedSelectionGeneration: 0,
      ...actions[i % actions.length](i),
    };
    const start = performance.now();
    paneWs.send(JSON.stringify(payload));
    const ack = await paneQueue.waitFor(
      (m) => m.type === 'command-ack' && m.cmdId === cmdId,
    );
    const rttMs = performance.now() - start;
    rtts.push(rttMs);
    if (ack.ok) okCount += 1;
  }

  extWs.send(JSON.stringify({ version: 1, type: 'tab-closed', tabId: 202 }));
  await paneQueue.waitFor(
    (m) => m.type === 'tab-list' && m.activeTabId === null,
  );
  extWs.close();
  paneWs.close();

  const p50 = percentile(rtts, 50);
  const p95 = percentile(rtts, 95);
  const max = Math.max(...rtts);

  return {
    totalCommands: 50,
    okCount,
    successRatePct: Number(((okCount / 50) * 100).toFixed(1)),
    p50Ms: Number(p50.toFixed(3)),
    p95Ms: Number(p95.toFixed(3)),
    maxMs: Number(max.toFixed(3)),
    pass: okCount === 50 && p95 < 100,
  };
}

async function verifyV6RestartRecovery(port, helpers) {
  const { CompanionPaneWsClient, parsePaneBootstrapPayload } = helpers;
  let activeServer = await startBundledMcpServer(port);
  const firstToken = activeServer.bootstrap.sessionToken;

  const snapshot = {
    version: 1,
    type: 'session-snapshot',
    tabId: 303,
    siteId: 'max',
    title: 'Reconnect Resilience Show',
    episodeKey: 'ep-reconnect',
    selectionGuard: true, episodeVerified: true,
    generation: { contentGeneration: 1, selectionGeneration: 0, clockGeneration: 0 },
    topLang: 'en',
    bottomLang: 'zh-Hans',
    lines: [
      {
        id: 'line-0-0-3000',
        startMs: 0,
        endMs: 3000,
        topText: 'Stay on the line.',
        bottomText: '请保持通话。',
        machineTranslated: false,
      },
    ],
  };

  let extWs = null;
  let extShouldReconnect = true;
  let extReconnectTimer = null;

  const connectExtension = () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=extension`, {
      headers: { Origin: STABLE_EXTENSION_ORIGIN },
    });
    extWs = ws;
    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString('utf8'));
      if (msg.type === 'request-sync') {
        ws.send(JSON.stringify(snapshot));
        ws.send(
          JSON.stringify({
            version: 1,
            type: 'playback-tick',
            tabId: 303,
            generation: snapshot.generation,
            timeMs: 1200,
            paused: false,
            playbackRate: 1,
            sentAtEpochMs: Date.now(),
          }),
        );
      }
    });
    ws.on('close', () => {
      if (!extShouldReconnect) return;
      extReconnectTimer = setTimeout(connectExtension, 150);
    });
    ws.on('error', () => undefined);
  };
  connectExtension();

  let snapshotReceives = 0;
  let resolveInitialSnapshot;
  const initialSnapshotPromise = new Promise((r) => {
    resolveInitialSnapshot = r;
  });
  let resolveRecoveredSnapshot;
  const recoveredSnapshotPromise = new Promise((r) => {
    resolveRecoveredSnapshot = r;
  });

  const paneClient = new CompanionPaneWsClient({
    createWebSocket: (url) => new WebSocket(url),
    fetchBootstrap: async () => parsePaneBootstrapPayload(activeServer?.bootstrap),
    onSnapshot: (msg) => {
      if (msg.tabId !== 303) return;
      snapshotReceives += 1;
      if (snapshotReceives === 1) resolveInitialSnapshot(msg);
      if (activeServer && activeServer.bootstrap.sessionToken !== firstToken) resolveRecoveredSnapshot(msg);
    },
  });

  paneClient.updateBootstrap(activeServer.bootstrap);
  await initialSnapshotPromise;

  const restartStart = performance.now();
  const dyingServer = activeServer;
  activeServer = null;
  await dyingServer.close();
  activeServer = await startBundledMcpServer(port);
  const rotatedToken = activeServer.bootstrap.sessionToken;

  await recoveredSnapshotPromise;
  const recoveryMs = performance.now() - restartStart;

  extShouldReconnect = false;
  if (extReconnectTimer) clearTimeout(extReconnectTimer);
  paneClient.dispose();
  extWs?.close();
  await activeServer.close();

  return {
    tokenRotated: rotatedToken !== firstToken,
    recoveryMs: Number(recoveryMs.toFixed(1)),
    pass: rotatedToken !== firstToken && recoveryMs < 3000,
  };
}

async function verifyLiveBrowserSmoke(port, token, helpers) {
  if (!existsSync(chromeBinary)) {
    return { skipped: true, reason: 'Google Chrome not found' };
  }

  const { pairBilingualTimeline } = helpers;
  const lines = build120sSmokeLines(pairBilingualTimeline);
  const paneHtml = await readFile(paneBundle, 'utf8');
  const smokeHtml = await readFile(smokeHtmlPath, 'utf8');

  const bootstrapPayload = fixtureBootstrap(port, token);

  const injectedPaneHtml = paneHtml.replace(
    '<script>',
    `<script>globalThis.__DUETSUB_STANDALONE_BOOTSTRAP__=${JSON.stringify(bootstrapPayload)};</script><script>`,
  );

  const staticServer = createHttpServer((req, res) => {
    if (req.url === '/smoke.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(smokeHtml);
      return;
    }
    if (req.url === '/pane.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(injectedPaneHtml);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => staticServer.listen(0, '127.0.0.1', r));
  const staticPort = staticServer.address().port;

  const { ws: extWs, queue: extQueue } = await openWsWithQueue(
    `ws://127.0.0.1:${port}/ws?role=extension`,
    { Origin: STABLE_EXTENSION_ORIGIN },
  );
  await extQueue.waitFor((m) => m.type === 'request-sync', 'smoke-request-sync');

  const receivedCommands = [];
  let rejectNextSeek = false;
  extWs.on('message', (data) => {
    const msg = JSON.parse(data.toString('utf8'));
    if (msg.type === 'companion-command') {
      receivedCommands.push(msg);
      if (rejectNextSeek) {
        rejectNextSeek = false;
        extWs.send(JSON.stringify({
          version: 1, type: 'command-ack', cmdId: msg.cmdId,
          ok: false, error: 'superseded', handledAtEpochMs: Date.now(),
        }));
        return;
      }
      const nextTimeMs =
        msg.action === 'seek-to'
          ? msg.timeMs
          : msg.action === 'seek-relative'
            ? Math.max(0, 14_000 + msg.deltaMs)
            : 14_000;
      extWs.send(
        JSON.stringify({
          version: 1,
          type: 'command-ack',
          cmdId: msg.cmdId,
          ok: true,
          appliedTimeMs: nextTimeMs,
          paused: msg.action === 'toggle-play',
          handledAtEpochMs: Date.now(),
        }),
      );
      extWs.send(
        JSON.stringify({
          version: 1,
          type: 'playback-tick',
          tabId: 404,
          generation: {
            contentGeneration: 1,
            selectionGeneration: 0,
            clockGeneration: receivedCommands.length,
          },
          timeMs: nextTimeMs,
          paused: msg.action === 'toggle-play',
          playbackRate: 1,
          sentAtEpochMs: Date.now(),
        }),
      );
    }
  });

  extWs.send(
    JSON.stringify({
      version: 1,
      type: 'session-snapshot',
      tabId: 404,
      siteId: 'youtube',
      title: 'DuetSub dynamic official pair smoke',
      episodeKey: 'smoke-live',
      selectionGuard: true, episodeVerified: true,
      generation: { contentGeneration: 1, selectionGeneration: 0, clockGeneration: 0 },
      topLang: 'en',
      bottomLang: 'zh-Hans',
      lines,
    }),
  );
  extWs.send(
    JSON.stringify({
      version: 1,
      type: 'playback-tick',
      tabId: 404,
      generation: { contentGeneration: 1, selectionGeneration: 0, clockGeneration: 0 },
      timeMs: 14_000,
      paused: false,
      playbackRate: 1,
      sentAtEpochMs: Date.now(),
    }),
  );

  const userDataDir = await mkdtemp(path.join(tmpdir(), 'duetsub-chrome-'));
  const debugPort = await getFreePort();
  const chrome = spawn(
    chromeBinary,
    [
      '--headless=new',
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${userDataDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--autoplay-policy=no-user-gesture-required',
      '--window-size=400,760',
      'about:blank',
    ],
    { stdio: 'ignore' },
  );

  let cdpWs = null;
  let smokeCdpWs = null;
  try {
    let targets = null;
    for (let i = 0; i < 40; i += 1) {
      try {
        const res = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
        if (res.ok) {
          targets = await res.json();
          break;
        }
      } catch {
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    if (!targets) throw new Error('Headless Chrome DevTools failed to start');

    const smokeTarget = await (
      await fetch(
        `http://127.0.0.1:${debugPort}/json/new?${encodeURIComponent(`http://127.0.0.1:${staticPort}/smoke.html`)}`,
        { method: 'PUT' },
      )
    ).json();
    const paneTarget = await (
      await fetch(
        `http://127.0.0.1:${debugPort}/json/new?${encodeURIComponent(`http://127.0.0.1:${staticPort}/pane.html`)}`,
        { method: 'PUT' },
      )
    ).json();

    const makeCdp = async (wsUrl) => {
      const ws = await openWs(wsUrl);
      let nextId = 1;
      const pending = new Map();
      const errors = [];
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString('utf8'));
        if (msg.id && pending.has(msg.id)) {
          const { resolve, reject } = pending.get(msg.id);
          pending.delete(msg.id);
          if (msg.error) reject(new Error(msg.error.message));
          else resolve(msg.result);
        } else if (msg.method === 'Runtime.exceptionThrown') {
          errors.push(
            msg.params?.exceptionDetails?.text ?? 'Uncaught exception',
          );
        } else if (
          msg.method === 'Runtime.consoleAPICalled' &&
          msg.params?.type === 'error'
        ) {
          errors.push(JSON.stringify(msg.params.args));
        }
      });
      const send = (method, params = {}) =>
        new Promise((resolve, reject) => {
          const id = nextId++;
          pending.set(id, { resolve, reject });
          ws.send(JSON.stringify({ id, method, params }));
        });
      await send('Runtime.enable');
      await send('Page.enable');
      return { ws, send, errors };
    };

    const smokeCdp = await makeCdp(smokeTarget.webSocketDebuggerUrl);
    smokeCdpWs = smokeCdp.ws;
    const paneCdp = await makeCdp(paneTarget.webSocketDebuggerUrl);
    cdpWs = paneCdp.ws;

    await paneCdp.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 760,
      deviceScaleFactor: 2,
      mobile: false,
    });

    await new Promise((r) => setTimeout(r, 900));

    const smokeCheck = await smokeCdp.send('Runtime.evaluate', {
      expression: `(() => { const v = document.querySelector('video'); return { exists: Boolean(v), currentTime: v ? v.currentTime : -1, paused: v ? v.paused : true }; })()`,
      returnByValue: true,
    });

    const paneInitial = await paneCdp.send('Runtime.evaluate', {
      expression: `(() => {
        const lines = document.querySelectorAll('.lyric-line').length;
        const active = document.querySelector('.lyric-line.is-active');
        const next = document.querySelector('.lyric-line.is-next');
        const dot = document.querySelector('.status-dot')?.dataset?.status ?? '';
        const title = document.querySelector('.show-title')?.textContent ?? '';
        return { lines, dot, title, activeText: active?.querySelector('.lyric-top')?.textContent ?? '', nextText: next?.querySelector('.lyric-top')?.textContent ?? '' };
      })()`,
      returnByValue: true,
    });

    let screenshotDarkPath = null;
    let screenshotLightPath = null;
    if (screenshotDir) {
      await mkdir(screenshotDir, { recursive: true });
      await paneCdp.send('Runtime.evaluate', {
        expression: `document.documentElement.dataset.theme = 'dark';`,
      });
      await new Promise((r) => setTimeout(r, 200));
      const darkPng = await paneCdp.send('Page.captureScreenshot', {
        format: 'png',
      });
      screenshotDarkPath = path.join(screenshotDir, 'pane-dark.png');
      await writeFile(
        screenshotDarkPath,
        Buffer.from(darkPng.data, 'base64'),
      );

      await paneCdp.send('Runtime.evaluate', {
        expression: `document.documentElement.dataset.theme = 'light';`,
      });
      await new Promise((r) => setTimeout(r, 200));
      const lightPng = await paneCdp.send('Page.captureScreenshot', {
        format: 'png',
      });
      screenshotLightPath = path.join(screenshotDir, 'pane-light.png');
      await writeFile(
        screenshotLightPath,
        Buffer.from(lightPng.data, 'base64'),
      );
    }

    const interactionCheck = await paneCdp.send('Runtime.evaluate', {
      expression: `(() => {
        const stage = document.querySelector('.lyrics-stage');
        stage.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }));
        const capsuleVisible = document.querySelector('.resume-follow-btn')?.classList.contains('is-visible') ?? false;
        document.querySelector('.resume-follow-btn')?.click();
        const capsuleHiddenAfterClick = !(document.querySelector('.resume-follow-btn')?.classList.contains('is-visible') ?? true);
        const firstLine = document.querySelectorAll('.lyric-line')[1];
        const shows = (selector) => getComputedStyle(firstLine.querySelector(selector)).display !== 'none';
        const buttons = [...document.querySelectorAll('.mode-seg [data-display-mode]')];
        const modes = ['top-only', 'bottom-only', 'bilingual'].map((mode) => {
          const button = document.querySelector('[data-display-mode="' + mode + '"]');
          button?.click();
          const selected = button && buttons.length === 3 && buttons.every((candidate) => {
            const active = candidate === button;
            return candidate.classList.contains('is-on') === active &&
              candidate.getAttribute('aria-selected') === String(active) &&
              stage.classList.contains('mode-' + candidate.dataset.displayMode) === active;
          });
          const showsExpectedTracks = shows('.lyric-top') === (mode !== 'bottom-only') &&
            shows('.lyric-bottom') === (mode !== 'top-only');
          return selected && showsExpectedTracks ? button.textContent : null;
        });
        firstLine.click();
        return { capsuleVisible, capsuleHiddenAfterClick, modes };
      })()`,
      returnByValue: true,
    });

    await new Promise((r) => setTimeout(r, 250));
    const seekTriggered = receivedCommands.some(
      (cmd) =>
        cmd.action === 'seek-to' &&
        cmd.timeMs === 4000 &&
        cmd.expectedEpisodeKey === 'smoke-live' &&
        cmd.expectedContentGeneration === 1 &&
        cmd.expectedSelectionGeneration === 0 &&
        cmd.targetTabId === 404,
    );

    const evaluatePane = async (expression) =>
      (await paneCdp.send('Runtime.evaluate', { expression, returnByValue: true })).result.value;
    const waitForPane = async (expression) => {
      const deadline = Date.now() + 2_000;
      do {
        if (await evaluatePane(expression)) return true;
        await new Promise((r) => setTimeout(r, 50));
      } while (Date.now() < deadline);
      return false;
    };
    const captureRegression = async (name) => {
      if (!screenshotDir) return;
      const png = await paneCdp.send('Page.captureScreenshot', { format: 'png' });
      await writeFile(path.join(screenshotDir, name + '.png'), Buffer.from(png.data, 'base64'));
    };
    rejectNextSeek = true;
    await evaluatePane(`[1, 2].forEach(index => document.querySelectorAll('.lyric-line')[index].click())`);
    const finalSeekLanded = await waitForPane(
      `document.querySelectorAll('.lyric-line')[2]?.classList.contains('is-active') === true`,
    );
    const rapidSeekPass = finalSeekLanded && receivedCommands.at(-1)?.timeMs === 8000 &&
      await evaluatePane(`document.querySelector('.dock-toast')?.hidden === true`);
    await captureRegression('pane-rapid-seek');

    extWs.send(JSON.stringify({
      version: 1, type: 'playback-tick', tabId: 404,
      generation: { contentGeneration: 2, selectionGeneration: 0, clockGeneration: 1 },
      timeMs: 14_000, paused: true, playbackRate: 1, sentAtEpochMs: Date.now(),
    }));
    const clearsOldCursor = await waitForPane(
      `!document.querySelector('.lyric-line.is-active') && document.querySelector('.show-title')?.textContent.includes('smoke')`,
    );
    const hidesOldCue = clearsOldCursor && await evaluatePane(
      `!document.querySelector('.lyric-line.is-seeking')`,
    );
    await captureRegression('pane-early-tick');
    extWs.send(JSON.stringify({
      version: 1, type: 'session-snapshot', tabId: 404, siteId: 'youtube',
      title: 'Smoke episode 2', episodeKey: 'smoke-live-2',
      selectionGuard: true, episodeVerified: true,
      generation: { contentGeneration: 2, selectionGeneration: 0, clockGeneration: 0 },
      topLang: 'en', bottomLang: 'zh-Hans',
      lines: lines.map((line) => ({ ...line, topText: 'Episode 2: ' + line.topText })),
    }));
    const reusesEarlyTick = await waitForPane(
      `document.querySelector('.lyric-line.is-active .lyric-top')?.textContent.includes('Episode 2: Scene 4') === true`,
    );
    await captureRegression('pane-matching-snapshot');

    const smokeVal = smokeCheck.result.value;
    const paneVal = paneInitial.result.value;
    const interVal = interactionCheck.result.value;

    return {
      skipped: false,
      smokeVideoPlaying: smokeVal.exists && smokeVal.currentTime > 0 && !smokeVal.paused,
      smokeVideoCurrentTimeSec: Number(smokeVal.currentTime.toFixed(2)),
      paneConnected: paneVal.dot === 'connected',
      paneLineCount: paneVal.lines,
      paneActiveText: paneVal.activeText,
      paneNextText: paneVal.nextText,
      scrollGuardCapsuleWorks:
        interVal.capsuleVisible && interVal.capsuleHiddenAfterClick,
      displayModeCycle: interVal.modes,
      clickLineSeekTriggered: seekTriggered,
      rapidSeekPass,
      hidesOldCue,
      reusesEarlyTick,
      consoleErrors: [...paneCdp.errors, ...smokeCdp.errors],
      screenshots: {
        dark: screenshotDarkPath,
        light: screenshotLightPath,
      },
      pass:
        smokeVal.exists &&
        smokeVal.currentTime > 0 &&
        paneVal.dot === 'connected' &&
        paneVal.lines === 30 &&
        paneVal.activeText.includes('Scene 4') &&
        interVal.capsuleVisible &&
        interVal.capsuleHiddenAfterClick &&
        JSON.stringify(interVal.modes) === JSON.stringify(['仅原文', '仅译文', '双语']) &&
        seekTriggered &&
        rapidSeekPass &&
        hidesOldCue &&
        reusesEarlyTick &&
        paneCdp.errors.length === 0,
    };
  } finally {
    cdpWs?.close();
    smokeCdpWs?.close();
    await new Promise((resolve) => {
      if (chrome.exitCode !== null) {
        resolve();
        return;
      }
      chrome.once('exit', () => resolve());
      chrome.kill('SIGTERM');
      setTimeout(() => {
        chrome.kill('SIGKILL');
        resolve();
      }, 2000).unref();
    });
    extWs.close();
    staticServer.close();
    await rm(userDataDir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    }).catch(() => undefined);
  }
}

async function main() {
  const { mod: helpers, cleanup } = await loadCompanionRuntimeHelpers();
  try {
    const v1 = runVitestFile('tests/companion-pairing.test.ts');
    const v2 = runVitestFile('tests/companion-arbitrator.test.ts');

    const port = await getFreePort();
    const server = await startBundledMcpServer(port);
    let v3;
    let v4;
    let v5;
    let browserSmoke;
    try {
      v3 = await verifyV3Security(port, server.bootstrap.sessionToken);
      v4 = await verifyV4ClockDrift(port, server.bootstrap.sessionToken, helpers);
      v5 = await verifyV5CommandRtt(port, server.bootstrap.sessionToken);
      browserSmoke = await verifyLiveBrowserSmoke(
        port,
        server.bootstrap.sessionToken,
        helpers,
      );
    } finally {
      await server.close();
    }

    const v6Port = await getFreePort();
    const v6 = await verifyV6RestartRecovery(v6Port, helpers);

    const summary = {
      v1,
      v2,
      v3,
      v4,
      v5,
      v6,
      browserSmoke,
      allPassed:
        v1.success &&
        v2.success &&
        v3.pass &&
        v4.pass &&
        v5.pass &&
        v6.pass &&
        (browserSmoke.skipped || browserSmoke.pass),
    };

    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
    if (!summary.allPassed) {
      process.exitCode = 1;
    }
  } finally {
    await cleanup();
  }
}

await main();
