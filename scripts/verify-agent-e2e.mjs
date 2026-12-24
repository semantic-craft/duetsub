import { execFile, execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import WebSocket from 'ws';

const execFileAsync = promisify(execFile);
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..');
const pluginRoot = path.join(repoRoot, 'antigravity-plugin');
const serverBundle = path.join(pluginRoot, 'dist', 'server.cjs');
const cliBundle = path.join(pluginRoot, 'dist', 'cli.cjs');
const paneBundle = path.join(pluginRoot, 'dist', 'pane.html');
const smokeHtmlPath = path.join(repoRoot, 'smoke', 'video.html');
const overlayBinary = path.join(
  repoRoot,
  'macos-overlay',
  '.build',
  'release',
  'DuetSubOverlay.app',
  'Contents',
  'MacOS',
  'DuetSubOverlay',
);
const chromeBinary =
  process.platform === 'darwin'
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    : 'google-chrome';
const liveSessionPath = path.join(
  os.homedir(),
  '.cache',
  'duetsub-companion',
  'session.json',
);
const EXTENSION_ORIGIN =
  'chrome-extension://nopbidmmkeonplhniidecfeibhnanmig';

const EXPECTED_MODEL_TOOLS = [
  'duetsub_selection',
  'open_duetsub_pane',
  'duetsub_snapshot',
  'duetsub_query',
  'duetsub_act',
];

const EXPECTED_PANE_TEST_IDS = [
  'pane-app',
  'pane-status-dot',
  'pane-title',
  'pane-pin-btn',
  'pane-tab-select',
  'pane-dock-banner',
  'pane-dock-redock-btn',
  'pane-lyrics-panel',
  'pane-lyrics-list',
  'pane-resume-follow-btn',
  'pane-mode-tablist',
  'pane-mode-bilingual',
  'pane-mode-top-only',
  'pane-mode-bottom-only',
  'pane-rewind-btn',
  'pane-play-pause-btn',
  'pane-focus-btn',
  'pane-pip-btn',
  'pane-dock-btn',
  'pane-overlay-btn',
  'pane-dock-toast',
];

const EXPECTED_PANE_STATE_ATTRS = [
  'data-connection-status',
  'data-active-tab-id',
  'data-pip-active',
  'data-dock-status',
  'data-dock-enabled',
  'data-overlay-visible',
  'data-display-mode',
];

const skipOverlayArg = process.argv.includes('--skip-overlay');
const captureDir = parseCaptureDirArg(process.argv.slice(2));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function parseCaptureDirArg(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--capture-dir=')) {
      const value = arg.slice('--capture-dir='.length).trim();
      return value ? path.resolve(value) : null;
    }
    if (arg === '--capture-dir' && argv[i + 1]) {
      return path.resolve(argv[i + 1]);
    }
  }
  return null;
}

function sha256IfExists(filePath) {
  if (!existsSync(filePath)) return null;
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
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

function buildSmokeLines() {
  return Array.from({ length: 30 }, (_, index) => {
    const startMs = index * 4_000;
    const endMs = startMs + 3_600;
    return {
      id: `line-${index}-${startMs}-${endMs}`,
      startMs,
      endMs,
      topText: `Scene ${index + 1}: The city lights flicker across the harbor.`,
      bottomText: `第 ${index + 1} 幕：城市的灯光在海港上闪烁。`,
      machineTranslated: false,
    };
  });
}

async function runCliProcess(argv, env) {
  try {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      [cliBundle, ...argv],
      {
        env,
        encoding: 'utf8',
        timeout: 10_000,
      },
    );
    return { exitCode: 0, stdout, stderr };
  } catch (err) {
    const failure = err;
    return {
      exitCode: typeof failure.code === 'number' ? failure.code : 1,
      stdout: failure.stdout ?? '',
      stderr: failure.stderr ?? '',
    };
  }
}

async function waitFor(predicate, label, timeoutMs = 8_000, intervalMs = 60) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch (err) {
      lastError = err;
    }
    await sleep(intervalMs);
  }
  const detail = lastError instanceof Error ? ` (${lastError.message})` : '';
  throw new Error(`Timed out waiting for ${label}${detail}`);
}

function openWs(url, headers = {}, onMessage = null) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    if (typeof onMessage === 'function') {
      ws.on('message', (raw) => onMessage(raw, ws));
    }
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

async function makeCdpSession(wsUrl) {
  let nextId = 1;
  const pending = new Map();
  const errors = [];
  const ws = await openWs(wsUrl, {}, (raw) => {
    const msg = JSON.parse(raw.toString('utf8'));
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      errors.push(msg.params?.exceptionDetails?.text ?? 'Uncaught exception');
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
}

function probeOverlayAX(overlayPid) {
  const swiftCode = `
import ApplicationServices
import CoreGraphics
import Foundation

let pid = pid_t(${overlayPid})
let appEl = AXUIElementCreateApplication(pid)

func copyAttr(_ el: AXUIElement, _ attr: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(el, attr as CFString, &value) == .success else { return nil }
    return value
}

func stringAttr(_ el: AXUIElement, _ attr: String) -> String? {
    guard let ref = copyAttr(el, attr) else { return nil }
    if let s = ref as? String { return s }
    if let n = ref as? NSNumber { return n.stringValue }
    return nil
}

var nodes: [String: [String: Any]] = [:]

func walk(_ el: AXUIElement, depth: Int) {
    if depth > 14 { return }
    if let ident = stringAttr(el, kAXIdentifierAttribute), ident.hasPrefix("duetsub.") {
        var entry: [String: Any] = ["id": ident]
        if let role = stringAttr(el, kAXRoleAttribute) { entry["role"] = role }
        if let val = stringAttr(el, kAXValueAttribute) { entry["value"] = val }
        if let title = stringAttr(el, kAXTitleAttribute) { entry["title"] = title }
        if let desc = stringAttr(el, kAXDescriptionAttribute) { entry["description"] = desc }
        nodes[ident] = entry
    }
    if let children = copyAttr(el, kAXChildrenAttribute) as? [AXUIElement] {
        for child in children {
            walk(child, depth: depth + 1)
        }
    }
}

var windowCount = 0
if let windows = copyAttr(appEl, kAXWindowsAttribute) as? [AXUIElement] {
    windowCount = windows.count
    for w in windows {
        walk(w, depth: 0)
    }
}

var cgWindowId: Int? = nil
var cgFrame: [String: Double]? = nil
let cgList = (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]) ?? []
for info in cgList {
    let owner = (info[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value ?? 0
    let layer = (info[kCGWindowLayer as String] as? NSNumber)?.intValue ?? -1
    let onscreen = (info[kCGWindowIsOnscreen as String] as? NSNumber)?.boolValue ?? false
    if owner == pid && onscreen && layer >= 3,
       let num = (info[kCGWindowNumber as String] as? NSNumber)?.intValue,
       let dict = info[kCGWindowBounds as String] as? NSDictionary,
       let rect = CGRect(dictionaryRepresentation: dict),
       rect.width >= 200, rect.height >= 40 {
        cgWindowId = num
        cgFrame = ["x": Double(rect.origin.x), "y": Double(rect.origin.y), "width": Double(rect.width), "height": Double(rect.height)]
        break
    }
}

var result: [String: Any] = [
    "axTrusted": AXIsProcessTrusted(),
    "windowCount": windowCount,
    "nodes": nodes,
]
if let cgWindowId { result["cgWindowId"] = cgWindowId }
if let cgFrame { result["cgFrame"] = cgFrame }
let data = try JSONSerialization.data(withJSONObject: result)
print(String(data: data, encoding: .utf8)!)
`;
  const raw = execFileSync('swift', ['-'], {
    input: swiftCode,
    encoding: 'utf8',
    timeout: 20_000,
  }).trim();
  const lines = raw.split(/\r?\n/u).filter(Boolean);
  return JSON.parse(lines[lines.length - 1]);
}

function captureOverlayWindow(cgWindowId, outputPath) {
  execFileSync('screencapture', ['-x', '-o', '-l', String(cgWindowId), outputPath], {
    stdio: 'ignore',
    timeout: 10_000,
  });
}

async function killProcessCleanly(proc) {
  if (!proc || proc.exitCode !== null) return;
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch {}
      resolve();
    }, 2_000);
    timer.unref?.();
    proc.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    try {
      proc.kill('SIGTERM');
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

async function main() {
  const liveSessionBefore = sha256IfExists(liveSessionPath);
  const rootPkg = JSON.parse(
    await readFile(path.join(repoRoot, 'package.json'), 'utf8'),
  );
  const expectedVersion = rootPkg.version;

  assert(existsSync(serverBundle), `Missing ${serverBundle}; run npm run build first.`);
  assert(existsSync(cliBundle), `Missing ${cliBundle}; run npm run build first.`);
  assert(existsSync(paneBundle), `Missing ${paneBundle}; run npm run build first.`);

  const useOverlay = !skipOverlayArg && process.platform === 'darwin';
  if (useOverlay) {
    assert(
      existsSync(overlayBinary),
      `Missing ${overlayBinary}; run npm run overlay:build-app first (or pass --skip-overlay).`,
    );
  }

  if (captureDir) {
    await mkdir(captureDir, { recursive: true });
  }

  const workDir = await mkdtemp(path.join(os.tmpdir(), 'duetsub-agent-e2e-'));
  const userDataDir = await mkdtemp(path.join(os.tmpdir(), 'duetsub-agent-chrome-'));
  const sessionFile = path.join(workDir, 'session.json');
  const diagnosticsFile = path.join(workDir, 'overlay-diagnostics.json');

  const cleanEnv = { ...process.env };
  delete cleanEnv.VITEST;
  delete cleanEnv.DUETSUB_SESSION_FILE;
  delete cleanEnv.DUETSUB_COMPANION_PORT;

  let mcpClient = null;
  let extWs = null;
  let staticServer = null;
  let chromeProc = null;
  let overlayProc = null;
  let smokeCdp = null;
  let paneCdp = null;

  const leakedOutputs = [];
  const recordOutput = (label, text) => {
    leakedOutputs.push({ label, text });
  };

  let report = null;

  try {
    const serverEnv = {
      ...cleanEnv,
      DUETSUB_COMPANION_PORT: '0',
      DUETSUB_SESSION_FILE: sessionFile,
      DUETSUB_PANE_HTML: paneBundle,
      ...(useOverlay ? {} : { VITEST: 'true' }),
    };

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [serverBundle],
      env: serverEnv,
      stderr: 'pipe',
    });
    mcpClient = new Client({ name: 'duetsub-agent-e2e', version: '1.0.0' });
    await mcpClient.connect(transport, { timeout: 6_000 });

    const serverVersion = mcpClient.getServerVersion();
    assert(
      serverVersion?.name === 'duetsub-companion' &&
        serverVersion?.version === expectedVersion,
      `Unexpected MCP server version: ${JSON.stringify(serverVersion)}`,
    );

    const listed = await mcpClient.listTools();
    const modelVisibleTools = listed.tools
      .filter((tool) => {
        const vis = tool._meta?.ui?.visibility;
        return !Array.isArray(vis) || vis.includes('model');
      })
      .map((tool) => tool.name);
    assert(
      JSON.stringify(modelVisibleTools) === JSON.stringify(EXPECTED_MODEL_TOOLS),
      `Expected model-visible tools ${JSON.stringify(EXPECTED_MODEL_TOOLS)}, got ${JSON.stringify(modelVisibleTools)}`,
    );

    const openRes = await mcpClient.callTool({
      name: 'open_duetsub_pane',
      arguments: {},
    });
    recordOutput('mcp:open_duetsub_pane', JSON.stringify(openRes.structuredContent));

    // Only the synthetic pane uses the temporary discovery file. This MCP client
    // has no UI capability and must never receive the connection via a tool.
    const session = JSON.parse(await readFile(sessionFile, 'utf8'));
    const { port, sessionToken, wsUrl } = session;
    assert(
      session.version === 1 && session.pid === transport.pid && session.host === '127.0.0.1' &&
        Number.isInteger(port) && port > 0 && port <= 65535 &&
        wsUrl === `ws://127.0.0.1:${port}/ws?role=pane` &&
        typeof sessionToken === 'string' && sessionToken.length > 0,
      'Invalid isolated Hub discovery session',
    );

    assert(!openRes.isError && openRes.structuredContent?.port === port,
      'open_duetsub_pane did not identify the isolated Hub');

    const lines = buildSmokeLines();
    let currentTimeMs = 14_000;
    let paused = true;
    let clockGeneration = 1;
    const receivedCommands = [];

    let resolveSync;
    let rejectSync;
    const syncPromise = new Promise((resolve, reject) => {
      resolveSync = resolve;
      rejectSync = reject;
    });
    syncPromise.catch(() => undefined);
    const syncTimer = setTimeout(
      () => rejectSync(new Error('Timed out waiting for extension sync')),
      5_000,
    );
    syncTimer.unref?.();

    const handleExtensionMessage = (raw, ws) => {
      const msg = JSON.parse(raw.toString('utf8'));
      if (msg.type === 'request-sync') {
        ws.send(
          JSON.stringify({
            version: 1,
            type: 'session-snapshot',
            tabId: 404,
            siteId: 'youtube',
            title: 'DuetSub Agent E2E Smoke',
            episodeKey: 'ep-agent-e2e',
            selectionGuard: true,
            episodeVerified: true,
            generation: {
              contentGeneration: 1,
              selectionGeneration: 3,
              clockGeneration,
            },
            topLang: 'en',
            bottomLang: 'zh-Hans',
            lines,
          }),
        );
        ws.send(
          JSON.stringify({
            version: 1,
            type: 'playback-tick',
            tabId: 404,
            generation: {
              contentGeneration: 1,
              selectionGeneration: 3,
              clockGeneration,
            },
            timeMs: currentTimeMs,
            paused,
            playbackRate: 1,
            sentAtEpochMs: Date.now(),
            pip: { active: false },
          }),
        );
        ws.send(
          JSON.stringify({ version: 1, type: 'ping', sentAtEpochMs: 111 }),
        );
        return;
      }
      if (msg.type === 'pong' && msg.sentAtEpochMs === 111) {
        clearTimeout(syncTimer);
        resolveSync();
        return;
      }
      if (msg.type === 'companion-command') {
        receivedCommands.push(msg);
        if (msg.action === 'seek-to') currentTimeMs = msg.timeMs;
        else if (msg.action === 'seek-relative') {
          currentTimeMs = Math.max(0, currentTimeMs + msg.deltaMs);
        } else if (msg.action === 'toggle-play') {
          paused = !paused;
        }
        clockGeneration += 1;
        ws.send(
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
        ws.send(
          JSON.stringify({
            version: 1,
            type: 'playback-tick',
            tabId: 404,
            generation: {
              contentGeneration: 1,
              selectionGeneration: 3,
              clockGeneration,
            },
            timeMs: currentTimeMs,
            paused,
            playbackRate: 1,
            sentAtEpochMs: Date.now(),
            pip: { active: false },
          }),
        );
      }
    };

    try {
      extWs = await openWs(
        `ws://127.0.0.1:${port}/ws?role=extension`,
        { Origin: EXTENSION_ORIGIN },
        handleExtensionMessage,
      );
      await syncPromise;
    } finally {
      clearTimeout(syncTimer);
    }

    const bootstrapRes = await mcpClient.callTool({
      name: 'duetsub_bootstrap', arguments: {},
    });
    const deniedPayload = JSON.stringify(bootstrapRes);
    recordOutput('mcp:duetsub_bootstrap', deniedPayload);
    assert(
      bootstrapRes.isError === true && !bootstrapRes._meta?.duetsub &&
        !deniedPayload.includes('activeSnapshot') && !deniedPayload.includes(lines[0].topText),
      'A non-UI client received private bootstrap data',
    );

    if (useOverlay) {
      overlayProc = spawn(
        overlayBinary,
        [
          '--controls-visible',
          '--session-file',
          sessionFile,
          '--diagnostics-file',
          diagnosticsFile,
        ],
        { stdio: 'ignore' },
      );

      await waitFor(async () => {
        const diag = JSON.parse(await readFile(diagnosticsFile, 'utf8'));
        return (
          diag.state === 'active' &&
          diag.displayMode === 'bilingual' &&
          diag.activeLine?.topText?.includes('Scene 4')
        );
      }, 'DuetSubOverlay initial active diagnostics');

      await waitFor(async () => {
        const snap = await mcpClient.callTool({
          name: 'duetsub_snapshot',
          arguments: {},
        });
        return snap.structuredContent?.data?.hub?.overlayConnected === true;
      }, 'Hub overlayConnected === true');
    }

    const smokeHtml = await readFile(smokeHtmlPath, 'utf8');
    const paneHtml = await readFile(paneBundle, 'utf8');
    const paneBootstrap = {
      wsUrl,
      sessionToken,
      port,
      tabList: {
        version: 1,
        type: 'tab-list',
        tabs: [],
        activeTabId: null,
        pinnedTabId: null,
      },
      activeSnapshot: null,
      activeTick: null,
    };
    const injectedPaneHtml = paneHtml.replace(
      '<script>',
      `<script>globalThis.__DUETSUB_STANDALONE_BOOTSTRAP__=${JSON.stringify(paneBootstrap)};</script><script>`,
    );

    staticServer = createHttpServer((req, res) => {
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
    await new Promise((resolve) => staticServer.listen(0, '127.0.0.1', resolve));
    const staticPort = staticServer.address().port;

    const chromeReport = { skipped: false };
    const screenshots = {};

    if (!existsSync(chromeBinary) && process.platform === 'darwin') {
      throw new Error(`Google Chrome not found at ${chromeBinary}`);
    }

    const debugPort = await getFreePort();
    chromeProc = spawn(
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

    await waitFor(async () => {
      const res = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
      return res.ok;
    }, 'Chrome DevTools endpoint');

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

    smokeCdp = await makeCdpSession(smokeTarget.webSocketDebuggerUrl);
    paneCdp = await makeCdpSession(paneTarget.webSocketDebuggerUrl);
    await paneCdp.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 760,
      deviceScaleFactor: 2,
      mobile: false,
    });

    const evalPane = async (expression) => {
      const res = await paneCdp.send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (res.exceptionDetails) {
        throw new Error(
          `Pane evaluate exception: ${res.exceptionDetails.text ?? 'unknown'}`,
        );
      }
      return res.result?.value;
    };

    const smokeVideo = await waitFor(async () => {
      const res = await smokeCdp.send('Runtime.evaluate', {
        expression: `(() => {
          const v = document.querySelector('video');
          return v ? { exists: true, currentTime: v.currentTime, paused: v.paused } : null;
        })()`,
        returnByValue: true,
      });
      const val = res.result?.value;
      return val && val.exists && val.currentTime > 0 ? val : null;
    }, 'smoke/video.html <video> playback');

    await waitFor(
      () =>
        evalPane(
          `document.querySelector('[data-testid="pane-app"]')?.getAttribute('data-connection-status') === 'connected' && document.querySelectorAll('.lyric-line').length === 30`,
        ),
      'pane.html connected with 30 cues',
    );

    const domAudit = await evalPane(`(() => {
      const expectedTestIds = ${JSON.stringify(EXPECTED_PANE_TEST_IDS)};
      const expectedAttrs = ${JSON.stringify(EXPECTED_PANE_STATE_ATTRS)};
      const missingTestIds = expectedTestIds.filter((id) => !document.querySelector('[data-testid="' + id + '"]'));
      const appEl = document.querySelector('#app');
      const attrs = {};
      for (const name of expectedAttrs) {
        attrs[name] = appEl?.getAttribute(name) ?? null;
      }
      return {
        missingTestIds,
        attrs,
        hasAgentHandle: Boolean(window.__DUETSUB_PANE_AGENT__),
      };
    })()`);

    assert(
      domAudit.missingTestIds.length === 0,
      `Missing PANE_TEST_IDS in DOM: ${domAudit.missingTestIds.join(', ')}`,
    );
    for (const attr of EXPECTED_PANE_STATE_ATTRS) {
      assert(
        domAudit.attrs[attr] !== null,
        `Missing #app state attribute ${attr}`,
      );
    }
    assert(
      domAudit.attrs['data-connection-status'] === 'connected' &&
        domAudit.attrs['data-active-tab-id'] === '404' &&
        domAudit.attrs['data-display-mode'] === 'bilingual',
      `Unexpected #app state attrs: ${JSON.stringify(domAudit.attrs)}`,
    );
    assert(domAudit.hasAgentHandle, 'window.__DUETSUB_PANE_AGENT__ missing');

    const paneAgentCheck = await evalPane(`(async () => {
      const agent = window.__DUETSUB_PANE_AGENT__;
      const snap = agent.snapshot();
      const q = agent.query({ text: 'Scene 4' });
      const denied = await agent.act({ type: 'exit-pip' });
      const toTop = await agent.act({ type: 'set-display-mode', mode: 'top-only' });
      const backBi = await agent.act({ type: 'set-display-mode', mode: 'bilingual' });
      return {
        snapActiveIndex: snap.activeLineIndex,
        snapLineCount: snap.lineCount,
        snapAllowedHasSeek: snap.allowedActions.includes('seek-to'),
        snapAllowedHasExitPip: snap.allowedActions.includes('exit-pip'),
        queryMatched: q.matched,
        queryFirstIndex: q.items[0]?.index ?? -1,
        deniedCode: denied.ok ? null : denied.code,
        toTopMode: toTop.snapshot.displayMode,
        backBiMode: backBi.snapshot.displayMode,
      };
    })()`);

    assert(
      paneAgentCheck.snapActiveIndex === 3 &&
        paneAgentCheck.snapLineCount === 30 &&
        paneAgentCheck.snapAllowedHasSeek &&
        !paneAgentCheck.snapAllowedHasExitPip &&
        paneAgentCheck.queryMatched === 1 &&
        paneAgentCheck.queryFirstIndex === 3 &&
        paneAgentCheck.deniedCode === 'ACTION_NOT_ALLOWED' &&
        paneAgentCheck.toTopMode === 'top-only' &&
        paneAgentCheck.backBiMode === 'bilingual',
      `Pane agent contract failed: ${JSON.stringify(paneAgentCheck)}`,
    );

    if (captureDir) {
      const png = await paneCdp.send('Page.captureScreenshot', { format: 'png' });
      const filePath = path.join(captureDir, 'pane-before.png');
      await writeFile(filePath, Buffer.from(png.data, 'base64'));
      screenshots.paneBefore = filePath;
    }

    const mcpSnapBefore = await mcpClient.callTool({
      name: 'duetsub_snapshot',
      arguments: {},
    });
    recordOutput('mcp:duetsub_snapshot', JSON.stringify(mcpSnapBefore));
    assert(!mcpSnapBefore.isError, 'MCP duetsub_snapshot failed');

    const mcpQueryRes = await mcpClient.callTool({
      name: 'duetsub_query',
      arguments: { mode: 'search', text: 'Scene 4' },
    });
    recordOutput('mcp:duetsub_query', JSON.stringify(mcpQueryRes));
    assert(
      !mcpQueryRes.isError &&
        mcpQueryRes.structuredContent?.data?.matchedCount === 1 &&
        mcpQueryRes.structuredContent?.data?.items?.[0]?.index === 3,
      `MCP duetsub_query failed: ${JSON.stringify(mcpQueryRes.structuredContent)}`,
    );

    const mcpDryRun = await mcpClient.callTool({
      name: 'duetsub_act',
      arguments: { action: 'seek-to', timeMs: 8_000, dryRun: true },
    });
    recordOutput('mcp:duetsub_act:dryRun', JSON.stringify(mcpDryRun));
    assert(
      !mcpDryRun.isError &&
        mcpDryRun.structuredContent?.data?.dryRun === true &&
        mcpDryRun.structuredContent?.data?.executed === false,
      'MCP duetsub_act dryRun failed',
    );

    const mcpDenied = await mcpClient.callTool({
      name: 'duetsub_act',
      arguments: { action: 'exit-pip' },
    });
    recordOutput('mcp:duetsub_act:deny', JSON.stringify(mcpDenied));
    assert(
      mcpDenied.isError === true &&
        mcpDenied.structuredContent?.code === 'ACTION_NOT_ALLOWED',
      'MCP duetsub_act allow-gate reject failed',
    );

    const mcpSeek = await mcpClient.callTool({
      name: 'duetsub_act',
      arguments: { action: 'seek-to', timeMs: 14_000 },
    });
    recordOutput('mcp:duetsub_act:seek', JSON.stringify(mcpSeek));
    assert(
      !mcpSeek.isError &&
        mcpSeek.structuredContent?.data?.appliedTimeMs === 14_000,
      'MCP duetsub_act seek-to failed',
    );

    const mcpMode = await mcpClient.callTool({
      name: 'duetsub_act',
      arguments: { action: 'overlay-mode', displayMode: 'bilingual' },
    });
    recordOutput('mcp:duetsub_act:overlay-mode', JSON.stringify(mcpMode));
    assert(!mcpMode.isError, 'MCP duetsub_act overlay-mode failed');

    const cliStatus = await runCliProcess(
      ['status', '--json', '--session-file', sessionFile, '--port', String(port)],
      cleanEnv,
    );
    recordOutput('cli:status', cliStatus.stdout + cliStatus.stderr);
    assert(cliStatus.exitCode === 0, `CLI status failed: ${cliStatus.stdout}${cliStatus.stderr}`);
    const statusJson = JSON.parse(cliStatus.stdout);
    assert(
      statusJson.ok === true &&
        statusJson.code === 'OK' &&
        statusJson.data.reachable === true &&
        statusJson.data.hub.port === port &&
        statusJson.data.hub.trackedTabs === 1,
      `Unexpected CLI status payload: ${cliStatus.stdout}`,
    );

    const [mcpParitySnap, cliParitySnapRun] = await Promise.all([
      mcpClient.callTool({ name: 'duetsub_snapshot', arguments: {} }),
      runCliProcess(['snapshot', '--json', '--session-file', sessionFile], cleanEnv),
    ]);
    recordOutput('mcp:parity-snapshot', JSON.stringify(mcpParitySnap));
    recordOutput('cli:snapshot', cliParitySnapRun.stdout + cliParitySnapRun.stderr);
    assert(cliParitySnapRun.exitCode === 0, 'CLI snapshot failed');
    const cliSnapJson = JSON.parse(cliParitySnapRun.stdout);
    const mcpSnapData = mcpParitySnap.structuredContent.data;
    const cliSnapData = cliSnapJson.data;

    const paritySnapshotOk =
      mcpSnapData.hub.port === cliSnapData.hub.port &&
      mcpSnapData.hub.trackedTabs === cliSnapData.hub.trackedTabs &&
      JSON.stringify(mcpSnapData.tabs) === JSON.stringify(cliSnapData.tabs) &&
      JSON.stringify(mcpSnapData.activeTab) === JSON.stringify(cliSnapData.activeTab) &&
      JSON.stringify(mcpSnapData.playback) === JSON.stringify(cliSnapData.playback) &&
      JSON.stringify(mcpSnapData.activeCueWindow) ===
        JSON.stringify(cliSnapData.activeCueWindow) &&
      JSON.stringify(mcpSnapData.overlay) === JSON.stringify(cliSnapData.overlay) &&
      JSON.stringify(mcpSnapData.availableActions) ===
        JSON.stringify(cliSnapData.availableActions) &&
      mcpSnapData.untrustedExternalData === cliSnapData.untrustedExternalData;
    assert(paritySnapshotOk, 'MCP vs CLI snapshot parity mismatch');

    const cliQueryRun = await runCliProcess(
      ['query', '--search', 'Scene 4', '--json', '--session-file', sessionFile],
      cleanEnv,
    );
    recordOutput('cli:query', cliQueryRun.stdout + cliQueryRun.stderr);
    assert(cliQueryRun.exitCode === 0, 'CLI query failed');
    const cliQueryJson = JSON.parse(cliQueryRun.stdout);
    const parityQueryOk =
      JSON.stringify(cliQueryJson.data) ===
      JSON.stringify(mcpQueryRes.structuredContent.data);
    assert(parityQueryOk, 'MCP vs CLI query parity mismatch');

    const cliSeekRun = await runCliProcess(
      ['act', 'seek-to', '--time-ms', '6000', '--json', '--session-file', sessionFile],
      cleanEnv,
    );
    recordOutput('cli:act:seek-to', cliSeekRun.stdout + cliSeekRun.stderr);
    assert(
      cliSeekRun.exitCode === 0 &&
        JSON.parse(cliSeekRun.stdout).data?.appliedTimeMs === 6000,
      `CLI seek-to failed: ${cliSeekRun.stdout}`,
    );

    await waitFor(
      () =>
        evalPane(
          `window.__DUETSUB_PANE_AGENT__?.snapshot().activeLineIndex === 1 && document.querySelector('.lyric-line.is-active .lyric-top')?.textContent?.includes('Scene 2')`,
        ),
      'pane.html updating active cue to Scene 2 after CLI seek-to 6000',
    );

    if (captureDir) {
      const png = await paneCdp.send('Page.captureScreenshot', { format: 'png' });
      const filePath = path.join(captureDir, 'pane-after-seek.png');
      await writeFile(filePath, Buffer.from(png.data, 'base64'));
      screenshots.paneAfterSeek = filePath;
    }

    let overlayReport = { skipped: true, reason: '--skip-overlay or non-macOS' };

    if (useOverlay && overlayProc) {
      await waitFor(async () => {
        const diag = JSON.parse(await readFile(diagnosticsFile, 'utf8'));
        return diag.activeLine?.topText?.includes('Scene 2');
      }, 'overlay reflecting Scene 2 after seek');

      const axInitial = await waitFor(() => {
        const probe = probeOverlayAX(overlayProc.pid);
        const modeVal = probe.nodes['duetsub.desktop.btn.display-mode']?.value;
        const topVal = probe.nodes['duetsub.desktop.caption.top']?.value ?? '';
        const bottomVal =
          probe.nodes['duetsub.desktop.caption.bottom']?.value ?? '';
        return probe.nodes['duetsub.panel.desktop'] &&
          modeVal === 'bilingual' &&
          topVal.includes('Scene 2') &&
          bottomVal.includes('第 2 幕')
          ? probe
          : null;
      }, 'overlay AX bilingual state');

      const cliTopOnly = await runCliProcess(
        [
          'act',
          'overlay-mode',
          '--mode',
          'top-only',
          '--json',
          '--session-file',
          sessionFile,
        ],
        cleanEnv,
      );
      recordOutput('cli:act:overlay-mode:top-only', cliTopOnly.stdout + cliTopOnly.stderr);
      assert(cliTopOnly.exitCode === 0, 'CLI overlay-mode top-only failed');

      const axTopOnly = await waitFor(() => {
        const probe = probeOverlayAX(overlayProc.pid);
        const modeVal = probe.nodes['duetsub.desktop.btn.display-mode']?.value;
        const topVal = probe.nodes['duetsub.desktop.caption.top']?.value ?? '';
        const bottomVal =
          probe.nodes['duetsub.desktop.caption.bottom']?.value ?? '';
        return modeVal === 'top-only' &&
          topVal.includes('Scene 2') &&
          bottomVal.length === 0
          ? probe
          : null;
      }, 'overlay AX top-only state');

      if (captureDir && axTopOnly.cgWindowId) {
        const outPath = path.join(captureDir, 'overlay-top-only.png');
        captureOverlayWindow(axTopOnly.cgWindowId, outPath);
        screenshots.overlayTopOnly = outPath;
      }

      const cliBilingual = await runCliProcess(
        [
          'act',
          'overlay-mode',
          '--mode',
          'bilingual',
          '--json',
          '--session-file',
          sessionFile,
        ],
        cleanEnv,
      );
      recordOutput('cli:act:overlay-mode:bilingual', cliBilingual.stdout + cliBilingual.stderr);
      assert(cliBilingual.exitCode === 0, 'CLI overlay-mode bilingual failed');

      const axBilingual = await waitFor(() => {
        const probe = probeOverlayAX(overlayProc.pid);
        const modeVal = probe.nodes['duetsub.desktop.btn.display-mode']?.value;
        const topVal = probe.nodes['duetsub.desktop.caption.top']?.value ?? '';
        const bottomVal =
          probe.nodes['duetsub.desktop.caption.bottom']?.value ?? '';
        return modeVal === 'bilingual' &&
          topVal.includes('Scene 2') &&
          bottomVal.includes('第 2 幕')
          ? probe
          : null;
      }, 'overlay AX bilingual restored state');

      if (captureDir && axBilingual.cgWindowId) {
        const outPath = path.join(captureDir, 'overlay-bilingual.png');
        captureOverlayWindow(axBilingual.cgWindowId, outPath);
        screenshots.overlayBilingual = outPath;
      }

      overlayReport = {
        skipped: false,
        axTrusted: axBilingual.axTrusted,
        cgWindowId: axBilingual.cgWindowId ?? null,
        transitions: [
          axInitial.nodes['duetsub.desktop.btn.display-mode']?.value,
          axTopOnly.nodes['duetsub.desktop.btn.display-mode']?.value,
          axBilingual.nodes['duetsub.desktop.btn.display-mode']?.value,
        ],
        desktopPanelPresent: Boolean(axBilingual.nodes['duetsub.panel.desktop']),
        topCaption: axBilingual.nodes['duetsub.desktop.caption.top']?.value ?? '',
        bottomCaption:
          axBilingual.nodes['duetsub.desktop.caption.bottom']?.value ?? '',
        pass: true,
      };
    } else {
      const cliTopOnly = await runCliProcess(
        [
          'act',
          'overlay-mode',
          '--mode',
          'top-only',
          '--json',
          '--session-file',
          sessionFile,
        ],
        cleanEnv,
      );
      recordOutput('cli:act:overlay-mode:top-only', cliTopOnly.stdout + cliTopOnly.stderr);
      assert(cliTopOnly.exitCode === 0, 'CLI overlay-mode top-only failed');

      const cliBilingual = await runCliProcess(
        [
          'act',
          'overlay-mode',
          '--mode',
          'bilingual',
          '--json',
          '--session-file',
          sessionFile,
        ],
        cleanEnv,
      );
      recordOutput('cli:act:overlay-mode:bilingual', cliBilingual.stdout + cliBilingual.stderr);
      assert(cliBilingual.exitCode === 0, 'CLI overlay-mode bilingual failed');
    }

    const cliBadArgs = await runCliProcess(['act', 'seek-to', '--json'], cleanEnv);
    recordOutput('cli:bad-args', cliBadArgs.stdout + cliBadArgs.stderr);
    assert(
      cliBadArgs.exitCode === 2 &&
        JSON.parse(cliBadArgs.stdout).code === 'INVALID_ARGS',
      `Expected exit 2 INVALID_ARGS, got ${cliBadArgs.exitCode}`,
    );

    const cliPolicyDeny = await runCliProcess(
      ['act', 'exit-pip', '--json', '--session-file', sessionFile],
      cleanEnv,
    );
    recordOutput('cli:policy-deny', cliPolicyDeny.stdout + cliPolicyDeny.stderr);
    assert(
      cliPolicyDeny.exitCode === 3 &&
        JSON.parse(cliPolicyDeny.stdout).code === 'ACTION_NOT_ALLOWED',
      `Expected exit 3 ACTION_NOT_ALLOWED, got ${cliPolicyDeny.exitCode}`,
    );

    const cliUnreachable = await runCliProcess(
      ['status', '--json', '--session-file', path.join(workDir, 'missing.json')],
      cleanEnv,
    );
    recordOutput('cli:unreachable', cliUnreachable.stdout + cliUnreachable.stderr);
    assert(
      cliUnreachable.exitCode === 4 &&
        JSON.parse(cliUnreachable.stdout).code === 'HUB_UNREACHABLE',
      `Expected exit 4 HUB_UNREACHABLE, got ${cliUnreachable.exitCode}`,
    );

    const cliStale = await runCliProcess(
      [
        'act',
        'toggle-play',
        '--expected-episode-key',
        'wrong-ep',
        '--json',
        '--session-file',
        sessionFile,
      ],
      cleanEnv,
    );
    recordOutput('cli:stale', cliStale.stdout + cliStale.stderr);
    assert(
      cliStale.exitCode === 5 &&
        JSON.parse(cliStale.stdout).code === 'STALE_EPISODE',
      `Expected exit 5 STALE_EPISODE, got ${cliStale.exitCode}`,
    );

    const staleSelection = await runCliProcess([
      'act', 'seek-to', '--time-ms', '12000', '--expected-selection-generation', '2',
      '--session-file', sessionFile, '--json',
    ], cleanEnv);
    recordOutput('cli:stale-selection', staleSelection.stdout + staleSelection.stderr);
    assert(
      staleSelection.exitCode === 5 && JSON.parse(staleSelection.stdout).code === 'STALE_EPISODE',
      'A stale subtitle selection must be rejected before seeking',
    );

    const concurrentSnapshots = await Promise.all(
      Array.from({ length: 5 }, () =>
        runCliProcess(['snapshot', '--json', '--session-file', sessionFile], cleanEnv),
      ),
    );
    for (let i = 0; i < concurrentSnapshots.length; i += 1) {
      const run = concurrentSnapshots[i];
      recordOutput(`cli:concurrent-${i}`, run.stdout + run.stderr);
      assert(run.exitCode === 0, `Concurrent snapshot #${i} exited ${run.exitCode}`);
      const parsed = JSON.parse(run.stdout);
      assert(
        parsed.ok === true && parsed.data.activeTab.tabId === 404,
        `Concurrent snapshot #${i} returned unexpected payload`,
      );
    }

    assert(
      receivedCommands.length === 2 &&
        receivedCommands.every((cmd) => cmd.action === 'seek-to' && cmd.targetTabId === 404 &&
          cmd.expectedEpisodeKey === 'ep-agent-e2e' && cmd.expectedContentGeneration === 1 &&
          cmd.expectedSelectionGeneration === 3),
      `Expected exactly 2 guarded seek-to commands dispatched to extension (dryRun/denied/stale must not dispatch), got ${receivedCommands.length}`,
    );

    const secretLeakViolations = leakedOutputs
      .filter(
        ({ text }) =>
          text.includes(sessionToken) ||
          text.includes(wsUrl) ||
          text.includes('sessionToken'),
      )
      .map(({ label }) => label);
    assert(
      secretLeakViolations.length === 0,
      `Secret leaked in outputs: ${secretLeakViolations.join(', ')}`,
    );

    chromeReport.smokeVideoCurrentTimeSec = Number(
      smokeVideo.currentTime.toFixed(2),
    );
    chromeReport.testIdsVerified = EXPECTED_PANE_TEST_IDS.length;
    chromeReport.stateAttrs = domAudit.attrs;
    chromeReport.paneAgentContract = paneAgentCheck;
    chromeReport.consoleErrors = [...paneCdp.errors, ...smokeCdp.errors];
    chromeReport.pass = chromeReport.consoleErrors.length === 0;
    assert(
      chromeReport.pass,
      `Browser console errors detected: ${chromeReport.consoleErrors.join('; ')}`,
    );

    report = {
      ephemeralPort: port,
      mcp: {
        version: serverVersion.version,
        modelVisibleTools,
        nonUiBootstrapDenied: true,
        pass: true,
      },
      cli: {
        statusOk: true,
        paritySnapshotOk,
        parityQueryOk,
        concurrentSnapshotsOk: concurrentSnapshots.length,
        exitCodesVerified: [0, 2, 3, 4, 5],
        secretLeakViolations,
        pass: true,
      },
      chrome: chromeReport,
      overlay: overlayReport,
      screenshots,
    };
  } finally {
    try {
      paneCdp?.ws.close();
    } catch {}
    try {
      smokeCdp?.ws.close();
    } catch {}
    try {
      extWs?.terminate();
    } catch {}
    await mcpClient?.close().catch(() => undefined);
    await killProcessCleanly(overlayProc);
    await killProcessCleanly(chromeProc);
    if (staticServer) {
      await new Promise((resolve) => staticServer.close(() => resolve()));
    }
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
    await rm(userDataDir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    }).catch(() => undefined);
  }

  const liveSessionAfter = sha256IfExists(liveSessionPath);
  const liveSessionUntouched = liveSessionBefore === liveSessionAfter;
  assert(
    liveSessionUntouched,
    'Live ~/.cache/duetsub-companion/session.json hash changed during E2E run',
  );

  const finalReport = {
    ...report,
    liveSessionIsolation: {
      beforeSha256: liveSessionBefore,
      afterSha256: liveSessionAfter,
      untouched: liveSessionUntouched,
    },
    allPassed:
      Boolean(report?.mcp?.pass) &&
      Boolean(report?.cli?.pass) &&
      Boolean(report?.chrome?.pass) &&
      (Boolean(report?.overlay?.skipped) || Boolean(report?.overlay?.pass)) &&
      liveSessionUntouched,
  };

  process.stdout.write(`${JSON.stringify(finalReport, null, 2)}\n`);
  if (!finalReport.allPassed) {
    process.exitCode = 1;
  }
}

await main().catch((err) => {
  const message = err instanceof Error ? err.stack ?? err.message : String(err);
  process.stderr.write(`verify-agent-e2e failed: ${message}\n`);
  process.exit(1);
});
