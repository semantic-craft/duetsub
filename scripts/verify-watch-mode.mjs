import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..');
const serverBundle = path.join(repoRoot, 'antigravity-plugin', 'dist', 'server.cjs');
const paneBundle = path.join(repoRoot, 'antigravity-plugin', 'dist', 'pane.html');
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
const smokeHtmlPath = path.join(repoRoot, 'smoke', 'video.html');
const chromeBinary = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const liveSessionPath = path.join(os.homedir(), '.cache', 'duetsub-companion', 'session.json');
const EXTENSION_ORIGIN = 'chrome-extension://nopbidmmkeonplhniidecfeibhnanmig';

const skipBuilds = process.argv.includes('--skip-builds');
const captureArg = process.argv.find((arg) => arg.startsWith('--capture-dir='));
const captureDir = captureArg ? path.resolve(captureArg.slice('--capture-dir='.length)) : null;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function sha256IfExists(filePath) {
  if (!existsSync(filePath)) return null;
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = createNetServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (addr === null || typeof addr === 'string') {
        server.close();
        reject(new Error('failed-to-bind-ephemeral-port'));
        return;
      }
      const { port } = addr;
      server.close(() => resolve(port));
    });
  });
}

function runGate(name, command, args, cwd = repoRoot) {
  const startedAt = Date.now();
  execFileSync(command, args, { cwd, stdio: 'inherit' });
  return { name, pass: true, durationMs: Date.now() - startedAt };
}

async function waitForFileJson(filePath, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const raw = await readFile(filePath, 'utf8');
      if (raw.trim().length > 0) return JSON.parse(raw);
    } catch {}
    await sleep(60);
  }
  throw new Error(`Timed out waiting for JSON file: ${filePath}`);
}

async function waitForDiagnostics(filePath, predicate, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    try {
      const parsed = JSON.parse(await readFile(filePath, 'utf8'));
      last = parsed;
      if (predicate(parsed)) return parsed;
    } catch {}
    await sleep(60);
  }
  throw new Error(`Timed out waiting for diagnostics predicate. Last: ${JSON.stringify(last)}`);
}

function parsePsCpuTimeMs(raw) {
  const match = raw.trim().match(/^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)$/);
  if (!match) return 0;
  const days = Number(match[1] ?? 0);
  const hours = Number(match[2] ?? 0);
  const mins = Number(match[3] ?? 0);
  const secs = Number(match[4] ?? 0);
  return (((days * 24 + hours) * 60 + mins) * 60 + secs) * 1000;
}

async function sampleProcess(pid, settleMs = 600, windowMs = 2500) {
  await sleep(settleMs);
  const readOnce = () => {
    const raw = execFileSync('ps', ['-o', 'time=,rss=', '-p', String(pid)], { encoding: 'utf8' }).trim();
    const parts = raw.split(/\s+/);
    return {
      cpuMs: parsePsCpuTimeMs(parts[0] ?? '0:00.00'),
      rssMb: Number(parts[1] ?? 0) / 1024,
    };
  };
  const start = readOnce();
  const t0 = Date.now();
  await sleep(windowMs);
  const end = readOnce();
  const elapsedMs = Math.max(1, Date.now() - t0);
  const avgCpu = Math.max(0, ((end.cpuMs - start.cpuMs) / elapsedMs) * 100);
  const maxRssMb = Math.max(start.rssMb, end.rssMb);
  return { avgCpu: Number(avgCpu.toFixed(2)), maxRssMb: Number(maxRssMb.toFixed(1)), windowMs: elapsedMs };
}

function runSwiftJson(swiftSource) {
  const raw = execFileSync('swift', ['-'], { input: swiftSource, encoding: 'utf8', timeout: 15_000 }).trim();
  const lines = raw.split(/\r?\n/).filter(Boolean);
  return JSON.parse(lines[lines.length - 1]);
}

function inspectWindowFrames(chromePid, overlayPid, targetHostPid = 0) {
  return runSwiftJson(`
import AppKit
import ApplicationServices
import Foundation

func readAXFrame(_ w: AXUIElement) -> [String: Double]? {
    var pRef: CFTypeRef?; var sRef: CFTypeRef?
    guard AXUIElementCopyAttributeValue(w, kAXPositionAttribute as CFString, &pRef) == .success,
          AXUIElementCopyAttributeValue(w, kAXSizeAttribute as CFString, &sRef) == .success,
          let pRef, let sRef else { return nil }
    var pt = CGPoint.zero; var sz = CGSize.zero
    AXValueGetValue(pRef as! AXValue, .cgPoint, &pt)
    AXValueGetValue(sRef as! AXValue, .cgSize, &sz)
    return ["x": Double(pt.x), "y": Double(pt.y), "width": Double(sz.width), "height": Double(sz.height)]
}

var result: [String: Any] = ["axTrusted": AXIsProcessTrusted()]

let explicitTargetPid = pid_t(${targetHostPid})
let agyPidToInspect: pid_t? = explicitTargetPid > 0 ? explicitTargetPid : nil

if let targetPid = agyPidToInspect {
    result["agyPid"] = Int(targetPid)
    let appEl = AXUIElementCreateApplication(targetPid)
    var wRef: CFTypeRef?
    if AXUIElementCopyAttributeValue(appEl, kAXFocusedWindowAttribute as CFString, &wRef) == .success ||
       AXUIElementCopyAttributeValue(appEl, kAXMainWindowAttribute as CFString, &wRef) == .success,
       let wRef {
        if let f = readAXFrame(wRef as! AXUIElement) { result["agyFrame"] = f }
    } else if AXUIElementCopyAttributeValue(appEl, kAXWindowsAttribute as CFString, &wRef) == .success,
              let wins = wRef as? [AXUIElement], let first = wins.first,
              let f = readAXFrame(first) {
        result["agyFrame"] = f
    }
    let cgOn = (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]) ?? []
    result["agyOnScreen"] = cgOn.contains { info in
        let owner = (info[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value ?? 0
        let onscreen = (info[kCGWindowIsOnscreen as String] as? NSNumber)?.boolValue ?? false
        let layer = (info[kCGWindowLayer as String] as? NSNumber)?.intValue ?? -1
        return owner == targetPid && onscreen && (layer == 0 || explicitTargetPid > 0)
    }
}

let cgList = (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]) ?? []
var pipBounds: CGRect?
for info in cgList {
    let ownerPid = (info[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value ?? 0
    let layer = (info[kCGWindowLayer as String] as? NSNumber)?.intValue ?? -1
    let onscreen = (info[kCGWindowIsOnscreen as String] as? NSNumber)?.boolValue ?? false
    if ownerPid == pid_t(${chromePid}) && layer == 3 && onscreen,
       let dict = info[kCGWindowBounds as String] as? NSDictionary,
       let rect = CGRect(dictionaryRepresentation: dict), rect.width >= 200, rect.height >= 110 {
        pipBounds = rect
        result["pipCgFrame"] = ["x": Double(rect.origin.x), "y": Double(rect.origin.y), "width": Double(rect.width), "height": Double(rect.height)]
    }
    if ownerPid == pid_t(${overlayPid}) && layer == 3 && onscreen,
       let dict = info[kCGWindowBounds as String] as? NSDictionary,
       let rect = CGRect(dictionaryRepresentation: dict) {
        result["overlayFrame"] = ["x": Double(rect.origin.x), "y": Double(rect.origin.y), "width": Double(rect.width), "height": Double(rect.height)]
    }
}

if let pipBounds {
    let chromeEl = AXUIElementCreateApplication(pid_t(${chromePid}))
    var wRef: CFTypeRef?
    if AXUIElementCopyAttributeValue(chromeEl, kAXWindowsAttribute as CFString, &wRef) == .success,
       let wins = wRef as? [AXUIElement] {
        for w in wins {
            if let f = readAXFrame(w),
               abs(f["x"]! - Double(pipBounds.origin.x)) <= 6,
               abs(f["y"]! - Double(pipBounds.origin.y)) <= 6 {
                result["pipAxFrame"] = f
                break
            }
        }
    }
}

let data = try JSONSerialization.data(withJSONObject: result)
print(String(data: data, encoding: .utf8)!)
`);
}

function moveChromePipViaAX(chromePid, targetX, targetY) {
  return runSwiftJson(`
import AppKit
import ApplicationServices
import Foundation

let cgList = (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]) ?? []
var pipBounds: CGRect?
for info in cgList {
    let ownerPid = (info[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value ?? 0
    let layer = (info[kCGWindowLayer as String] as? NSNumber)?.intValue ?? -1
    let onscreen = (info[kCGWindowIsOnscreen as String] as? NSNumber)?.boolValue ?? false
    if ownerPid == pid_t(${chromePid}) && layer == 3 && onscreen,
       let dict = info[kCGWindowBounds as String] as? NSDictionary,
       let rect = CGRect(dictionaryRepresentation: dict), rect.width >= 200, rect.height >= 110 {
        pipBounds = rect
        break
    }
}

var moved = false
if let pipBounds {
    let chromeEl = AXUIElementCreateApplication(pid_t(${chromePid}))
    var wRef: CFTypeRef?
    if AXUIElementCopyAttributeValue(chromeEl, kAXWindowsAttribute as CFString, &wRef) == .success,
       let wins = wRef as? [AXUIElement] {
        for w in wins {
            var pRef: CFTypeRef?; var sRef: CFTypeRef?
            guard AXUIElementCopyAttributeValue(w, kAXPositionAttribute as CFString, &pRef) == .success,
                  AXUIElementCopyAttributeValue(w, kAXSizeAttribute as CFString, &sRef) == .success,
                  let pRef else { continue }
            var pt = CGPoint.zero
            AXValueGetValue(pRef as! AXValue, .cgPoint, &pt)
            if abs(pt.x - pipBounds.origin.x) <= 6 && abs(pt.y - pipBounds.origin.y) <= 6 {
                var nextPt = CGPoint(x: ${targetX}, y: ${targetY})
                if let val = AXValueCreate(.cgPoint, &nextPt) {
                    moved = AXUIElementSetAttributeValue(w, kAXPositionAttribute as CFString, val) == .success
                }
                break
            }
        }
    }
}
print("{\\"moved\\": \\(moved)}")
`);
}

function captureRect(outputPath, rect) {
  const r = `${Math.max(0, Math.round(rect.x))},${Math.max(0, Math.round(rect.y))},${Math.max(10, Math.round(rect.width))},${Math.max(10, Math.round(rect.height))}`;
  execFileSync('screencapture', ['-x', '-R', r, outputPath], { stdio: 'ignore' });
}

function openWs(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    const inbox = [];
    ws.on('message', (data) => {
      try {
        inbox.push(JSON.parse(String(data)));
      } catch {}
    });
    ws.once('open', () => resolve({ ws, inbox }));
    ws.once('error', reject);
  });
}

async function main() {
  const liveSessionBefore = sha256IfExists(liveSessionPath);
  const gates = [];

  if (!skipBuilds) {
    gates.push(runGate('tsc-check', 'npm', ['run', 'check']));
    gates.push(runGate('vitest', 'npm', ['test']));
    gates.push(runGate('swift-test', 'swift', ['test'], path.join(repoRoot, 'macos-overlay')));
    gates.push(runGate('build-ext-and-plugin', 'npm', ['run', 'build']));
    gates.push(runGate('build-signed-overlay-app', 'npm', ['run', 'overlay:build-app']));
  }

  const paneHtml = await readFile(paneBundle, 'utf8');
  const forbiddenMediaMatches = paneHtml.match(/<(video|canvas|iframe)\b/gi) ?? [];
  if (forbiddenMediaMatches.length > 0) {
    throw new Error(`Forbidden media tags found in pane.html: ${forbiddenMediaMatches.join(', ')}`);
  }
  gates.push({ name: 'pane-zero-video-invariant', pass: true, forbiddenTagCount: 0 });

  if (captureDir) {
    await mkdir(captureDir, { recursive: true });
  }

  const workDir = await mkdtemp(path.join(os.tmpdir(), 'duetsub-watch-verify-'));
  const sessionFile = path.join(workDir, 'session.json');
  const diagnosticsFile = path.join(workDir, 'diagnostics.json');
  const chromeProfileDir = path.join(workDir, 'chrome-profile');
  const hubPort = await getFreePort();
  const cdpPort = await getFreePort();

  const smokeHtml = readFileSync(smokeHtmlPath, 'utf8').replace(
    '</body>',
    '<button id="pip-btn" style="position:fixed;top:16px;left:16px;z-index:9999;font-size:24px;padding:12px 24px" onclick="document.querySelector(\'video\').requestPictureInPicture()">PIP</button></body>',
  );
  const httpServer = createHttpServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(smokeHtml);
  });
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const httpPort = httpServer.address().port;

  let hubProc = null;
  let overlayProc = null;
  let chromeProc = null;
  let mockHostProc = null;
  let mockPipProc = null;
  let extWs = null;
  let paneWs = null;
  let cdpWs = null;
  let targetHostPid = 0;
  let dockHeartbeat;
  const marker = 'DuetSub-' + randomBytes(16).toString('hex');

  try {
    hubProc = spawn(process.execPath, [serverBundle], {
      env: {
        ...process.env,
        DUETSUB_COMPANION_PORT: String(hubPort),
        DUETSUB_SESSION_FILE: sessionFile,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const session = await waitForFileJson(sessionFile, 8000);
    if (session.port !== hubPort) {
      throw new Error(`Expected hub port ${hubPort}, got ${session.port}`);
    }

    // Use a disposable, labelled test window. A real host must never be
    // selected implicitly, even if the user has one in the foreground.
    {
      execFileSync('codesign', ['--verify', '--strict', path.resolve(overlayBinary, '../../..')]);
      const { writeFile } = await import('node:fs/promises');
      const hostSwiftPath = path.join(workDir, 'mock_host.swift');
      const hostBinPath = path.join(workDir, 'mock_host');
      await writeFile(
        hostSwiftPath,
        `
import AppKit
final class HostDelegate: NSObject, NSApplicationDelegate {
    var win: NSWindow!
    var activate: DispatchSourceSignal!
    func applicationDidFinishLaunching(_ notification: Notification) {
        let vis = NSScreen.screens.first?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        let w: CGFloat = min(1240, vis.width - 120)
        let h: CGFloat = min(740, vis.height - 120)
        let frame = NSRect(x: floor(vis.midX - w / 2), y: floor(vis.midY - h / 2), width: w, height: h)
        win = NSWindow(
            contentRect: frame,
            styleMask: [.titled, .resizable],
            backing: .buffered,
            defer: false
        )
        win.title = "Antigravity Verification Host"
        win.level = .normal
        win.hidesOnDeactivate = false
        win.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        let bg = NSView(frame: win.contentView!.bounds)
        bg.wantsLayer = true
        bg.layer?.backgroundColor = NSColor(srgbRed: 0.10, green: 0.11, blue: 0.14, alpha: 1).cgColor
        bg.layer?.cornerRadius = 12
        bg.layer?.borderWidth = 1
        bg.layer?.borderColor = NSColor.white.withAlphaComponent(0.14).cgColor
        bg.autoresizingMask = [.width, .height]
        let side = NSView(frame: NSRect(x: bg.bounds.width - 380, y: 0, width: 380, height: bg.bounds.height))
        side.wantsLayer = true
        side.layer?.backgroundColor = NSColor(srgbRed: 0.13, green: 0.14, blue: 0.18, alpha: 1).cgColor
        side.layer?.borderWidth = 1
        side.layer?.borderColor = NSColor.white.withAlphaComponent(0.10).cgColor
        side.autoresizingMask = [.minXMargin, .height]
        bg.addSubview(side)
        let hdr = NSTextField(labelWithString: "DuetSub Companion · 右侧停靠槽 (380pt)")
        hdr.textColor = NSColor.white.withAlphaComponent(0.85)
        hdr.font = .systemFont(ofSize: 13, weight: .semibold)
        hdr.frame = NSRect(x: 16, y: side.bounds.height - 64, width: 348, height: 22)
        hdr.autoresizingMask = [.width, .minYMargin]
        side.addSubview(hdr)
        let slot = NSView(frame: NSRect(x: 8, y: side.bounds.height - 86 - 205, width: 364, height: 205))
        slot.autoresizingMask = [.minYMargin]
        slot.setAccessibilityElement(true)
        slot.setAccessibilityRole(.group)
        slot.setAccessibilityLabel("${marker}")
        side.addSubview(slot)
        let sub = NSTextField(labelWithString: "Good architecture makes verification effortless.\\n好的架构让验证变得毫不费力。")
        sub.textColor = NSColor.white.withAlphaComponent(0.80)
        sub.font = .systemFont(ofSize: 14, weight: .medium)
        sub.frame = NSRect(x: 16, y: side.bounds.height - 370, width: 348, height: 56)
        sub.autoresizingMask = [.width, .minYMargin]
        side.addSubview(sub)
        win.contentView?.addSubview(bg)
        win.makeKeyAndOrderFront(nil)
        signal(SIGUSR1, SIG_IGN)
        activate = DispatchSource.makeSignalSource(signal: SIGUSR1, queue: .main)
        activate.setEventHandler { [weak self] in
            self?.win.makeKeyAndOrderFront(nil)
            NSApp.activate(ignoringOtherApps: true)
        }
        activate.resume()
        let box = win.convertToScreen(slot.convert(slot.bounds, to: nil))
        let rect = ["x": box.minX, "y": NSScreen.screens.first!.frame.height - box.maxY, "width": box.width]
        try! JSONEncoder().encode(rect).write(to: URL(fileURLWithPath: CommandLine.arguments[1]), options: .atomic)
    }
}
let app = NSApplication.shared
app.setActivationPolicy(.regular)
let delegate = HostDelegate()
app.delegate = delegate
app.run()
`,
        'utf8',
      );
      execFileSync('swiftc', [hostSwiftPath, '-o', hostBinPath], { stdio: 'ignore' });
      mockHostProc = spawn(hostBinPath, [path.join(workDir, 'slot.json')], { stdio: 'ignore' });
      const hostDeadline = Date.now() + 8000;
      while (Date.now() < hostDeadline) {
        if (inspectWindowFrames(0, 0, mockHostProc.pid).agyFrame) {
          targetHostPid = mockHostProc.pid;
          break;
        }
        await sleep(150);
      }
      if (!targetHostPid) throw new Error('Mock host window did not appear');
    }

    const launchHelper = (fixtureBrowserPid = 0) => spawn(
      overlayBinary,
      ['--session-file', sessionFile, '--diagnostics-file', diagnosticsFile, '--controls-visible'],
      {
        env: {
          ...process.env,
          DUETSUB_DOCK_TARGET_PID: String(targetHostPid),
          DUETSUB_DOCK_BROWSER_PID: String(fixtureBrowserPid),
        },
        stdio: ['ignore', 'pipe', process.env.DUETSUB_DOCK_DEBUG === '1' ? 'inherit' : 'pipe'],
      },
    );

    overlayProc = launchHelper();
    const extConn = await openWs(`ws://127.0.0.1:${hubPort}/ws?role=extension`, { Origin: EXTENSION_ORIGIN });
    extWs = extConn.ws;
    const paneConn = await openWs(`ws://127.0.0.1:${hubPort}/ws?role=pane&token=${session.desktopTokens.antigravity}`);
    paneWs = paneConn.ws;

    const nowEpoch = Date.now();
    extWs.send(JSON.stringify({
      version: 1,
      type: 'session-snapshot',
      tabId: 7,
      siteId: 'netflix',
      title: 'DuetSub Watch Mode Verification',
      episodeKey: 'verify-ep-1',
      generation: { contentGeneration: 1, selectionGeneration: 1, clockGeneration: 1 },
      topLang: 'en',
      bottomLang: 'zh-Hans',
      lines: [
        {
          id: 'line-1',
          startMs: 0,
          endMs: 600_000,
          topText: 'Good architecture makes verification effortless.',
          bottomText: '好的架构让验证变得毫不费力。',
          machineTranslated: false,
        },
      ],
    }));
    extWs.send(JSON.stringify({
      version: 1,
      type: 'playback-tick',
      tabId: 7,
      generation: { contentGeneration: 1, selectionGeneration: 1, clockGeneration: 1 },
      timeMs: 12_000,
      paused: false,
      playbackRate: 1,
      sentAtEpochMs: nowEpoch,
      pip: { active: false },
    }));

    await waitForDiagnostics(diagnosticsFile, (d) => d.state === 'active' && d.isVisible === true && d.activeLine?.id === 'line-1');

    if (captureDir) {
      await sleep(300);
      const frames = inspectWindowFrames(0, overlayProc.pid);
      if (frames.overlayFrame) {
        captureRect(path.join(captureDir, '01-overlay-controls.png'), frames.overlayFrame);
      }
    }

    paneWs.send(JSON.stringify({ version: 1, type: 'overlay-control', visible: false }));
    await waitForDiagnostics(diagnosticsFile, (d) => d.isVisible === false);
    // macOS ps reports CPU time in 10 ms ticks. A single tick in 2.5 s
    // reads as 0.4%, four times the idle budget. Sample two heartbeat
    // intervals for 0.05 percentage point resolution at the same limit.
    const hiddenSample = await sampleProcess(overlayProc.pid, 600, 20000);
    const hubSample = await sampleProcess(hubProc.pid, 200, 1500);
    const receivedHiddenAck = paneConn.inbox.some((m) => m.type === 'overlay-control' && m.overlayVisible === false);
    if (!receivedHiddenAck) {
      throw new Error('Pane did not receive overlayVisible=false sync from overlay');
    }

    paneWs.send(JSON.stringify({ version: 1, type: 'overlay-control', visible: true }));
    await waitForDiagnostics(diagnosticsFile, (d) => d.isVisible === true);
    const activeSample = await sampleProcess(overlayProc.pid, 1200, 3000);

    gates.push({
      name: 'overlay-hide-show-and-resources',
      pass:
        hiddenSample.avgCpu <= 0.1 &&
        hiddenSample.maxRssMb <= 105 &&
        activeSample.avgCpu <= 1.0 &&
        activeSample.maxRssMb <= 105 &&
        hubSample.avgCpu <= 0.5 &&
        hubSample.maxRssMb <= 75,
      hiddenOverlay: hiddenSample,
      activeOverlay: activeSample,
      hub: hubSample,
    });

    chromeProc = spawn(
      chromeBinary,
      [
        `--user-data-dir=${chromeProfileDir}`,
        `--remote-debugging-port=${cdpPort}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--window-size=640,480',
        '--window-position=80,80',
        `http://127.0.0.1:${httpPort}/video.html`,
      ],
      { stdio: 'ignore' },
    );

    let cdpWsUrl = null;
    for (let i = 0; i < 40; i += 1) {
      await sleep(250);
      try {
        const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
        const page = targets.find((t) => t.type === 'page' && t.url.includes(`127.0.0.1:${httpPort}`));
        if (page?.webSocketDebuggerUrl) {
          cdpWsUrl = page.webSocketDebuggerUrl;
          break;
        }
      } catch {}
    }
    if (!cdpWsUrl) throw new Error('Temp Chrome CDP target did not appear');

    cdpWs = new WebSocket(cdpWsUrl);
    await new Promise((resolve, reject) => {
      cdpWs.once('open', resolve);
      cdpWs.once('error', reject);
    });
    let cdpSeq = 0;
    const cdpSend = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = ++cdpSeq;
        const onMsg = (raw) => {
          const msg = JSON.parse(String(raw));
          if (msg.id === id) {
            cdpWs.off('message', onMsg);
            msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
          }
        };
        cdpWs.on('message', onMsg);
        cdpWs.send(JSON.stringify({ id, method, params }));
      });

    await sleep(1200);
    await cdpSend('Input.dispatchMouseEvent', { type: 'mousePressed', x: 50, y: 40, button: 'left', clickCount: 1 });
    await cdpSend('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 50, y: 40, button: 'left', clickCount: 1 });
    await sleep(1200);

    const pipEval = await cdpSend('Runtime.evaluate', {
      expression: 'JSON.stringify({ active: Boolean(document.pictureInPictureElement), vw: document.querySelector("video")?.videoWidth, vh: document.querySelector("video")?.videoHeight })',
      returnByValue: true,
    });
    const pipPage = JSON.parse(pipEval.result?.value ?? '{}');
    if (!pipPage.active) {
      throw new Error(`Temp Chrome did not enter PiP: ${JSON.stringify(pipPage)}`);
    }

    const preFrames = inspectWindowFrames(chromeProc.pid, overlayProc.pid);
    let dockTargetBrowserPid = chromeProc.pid;
    let dockSurfaceMode = 'live-chrome-pip';

    if (!preFrames.pipAxFrame) {
      dockSurfaceMode = 'fullscreen-space-ax-layer3-harness';
      const mockSwiftPath = path.join(workDir, 'mock_pip.swift');
      const { writeFile } = await import('node:fs/promises');
      await writeFile(
        mockSwiftPath,
        `
import AppKit
final class PipDelegate: NSObject, NSApplicationDelegate {
    var panel: NSPanel!
    func applicationDidFinishLaunching(_ notification: Notification) {
        let frame = NSRect(x: 400, y: 300, width: 363, height: 204)
        panel = NSPanel(
            contentRect: frame,
            styleMask: [.borderless, .resizable, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        panel.title = "Picture in Picture"
        panel.level = .floating
        panel.isFloatingPanel = true
        panel.hidesOnDeactivate = false
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        let bg = NSView(frame: panel.contentView!.bounds)
        bg.wantsLayer = true
        bg.layer?.backgroundColor = NSColor(srgbRed: 0.11, green: 0.16, blue: 0.25, alpha: 1).cgColor
        bg.layer?.cornerRadius = 10
        bg.layer?.borderWidth = 1.5
        bg.layer?.borderColor = NSColor(srgbRed: 0.96, green: 0.62, blue: 0.04, alpha: 0.85).cgColor
        bg.autoresizingMask = [.width, .height]
        let label = NSTextField(labelWithString: "Chrome PiP Video (16:9 · Docked)")
        label.textColor = .white
        label.font = .systemFont(ofSize: 15, weight: .semibold)
        label.alignment = .center
        label.frame = NSRect(x: 12, y: 86, width: 339, height: 28)
        label.autoresizingMask = [.width, .minYMargin, .maxYMargin]
        bg.addSubview(label)
        panel.contentView?.addSubview(bg)
        panel.orderFrontRegardless()
        panel.setFrame(frame, display: true)
    }
}
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let delegate = PipDelegate()
app.delegate = delegate
app.run()
`,
        'utf8',
      );
      const mockBinPath = path.join(workDir, 'mock_pip');
      execFileSync('swiftc', [mockSwiftPath, '-o', mockBinPath], { stdio: 'ignore' });
      mockPipProc = spawn(mockBinPath, [], { stdio: 'ignore' });
      const mockDeadline = Date.now() + 10_000;
      let mockFound = false;
      while (Date.now() < mockDeadline) {
        const probe = inspectWindowFrames(mockPipProc.pid, overlayProc.pid);
        if (probe.pipAxFrame) {
          mockFound = true;
          break;
        }
        await sleep(150);
      }
      if (!mockFound) throw new Error('Mock layer=3 floating PiP window did not appear');
      dockTargetBrowserPid = mockPipProc.pid;
    }

    // The fixture publisher is Node, not the browser. Give only this test
    // process an explicit browser PID, never trust a browserPid from a pane.
    const exited = new Promise((resolve) => overlayProc.once('exit', resolve));
    overlayProc.kill('SIGTERM');
    await Promise.race([exited, sleep(3000)]);
    if (overlayProc.exitCode === null && !overlayProc.signalCode) throw new Error('Helper did not stop');
    await rm(diagnosticsFile, { force: true });
    overlayProc = launchHelper(dockTargetBrowserPid);
    await waitForDiagnostics(diagnosticsFile, (d) => d.state === 'active');

    const passiveLayout = {
      version: 1, type: 'pane-layout', dockSlotVisible: true, dockEnabled: true,
      paneWidth: 380, slotTopOffset: 48, slotInsetX: 8,
    };
    const control = (docking) => paneWs.send(JSON.stringify({ version: 1, type: 'overlay-control', docking }));
    let lastClaim = 0;
    const claimDock = async () => {
      clearInterval(dockHeartbeat);
      mockHostProc.kill('SIGUSR1');
      await sleep(450);
      control({ kind: 'request', marker });
      const deadline = Date.now() + 4500;
      while (Date.now() < deadline) {
        const answer = paneConn.inbox.map((m) => m.docking).find((m) =>
          m?.marker === marker && m.claim > lastClaim && ['accepted', 'rejected'].includes(m.kind));
        if (answer) {
          if (answer.kind !== 'accepted') throw new Error('Dock capture rejected: ' + answer.reason);
          lastClaim = answer.claim;
          dockHeartbeat = setInterval(() => {
            if (paneWs.readyState === WebSocket.OPEN) control({ kind: 'renew', marker, claim: lastClaim });
          }, 2000);
          return;
        }
        await sleep(40);
      }
      throw new Error('Dock capture was not acknowledged');
    };
    paneWs.send(JSON.stringify(passiveLayout));
    paneWs.send(JSON.stringify({ version: 1, type: 'overlay-control', redock: true, dockEnabled: true }));
    extWs.send(JSON.stringify({
      version: 1,
      type: 'playback-tick',
      tabId: 7,
      generation: { contentGeneration: 1, selectionGeneration: 1, clockGeneration: 1 },
      timeMs: 14_000,
      paused: false,
      playbackRate: 1,
      sentAtEpochMs: Date.now(),
      pip: { active: true, aspectRatio: pipPage.vw / pipPage.vh },
    }));

    await waitForDiagnostics(diagnosticsFile, (d) => d.pipActive);
    await sleep(350);
    if ((await waitForFileJson(diagnosticsFile)).dockStatus === 'docked') {
      throw new Error('Legacy layout unexpectedly acquired a dock');
    }
    await claimDock();
    const dockedDiag = await waitForDiagnostics(diagnosticsFile, (d) => d.dockStatus === 'docked', 8000);
    await sleep(300);
    const dockedFrames1 = inspectWindowFrames(dockTargetBrowserPid, overlayProc.pid, targetHostPid);
    await sleep(300);
    const dockedFrames2 = inspectWindowFrames(dockTargetBrowserPid, overlayProc.pid, targetHostPid);

    if (!dockedFrames1.agyFrame || !dockedFrames1.pipAxFrame || !dockedFrames2.pipAxFrame) {
      throw new Error(`Missing AX frames while docked: ${JSON.stringify(dockedFrames1)}`);
    }

    const { x: expectedX, y: expectedY } = await waitForFileJson(path.join(workDir, 'slot.json'));
    const posErrorX = Math.abs(dockedFrames1.pipAxFrame.x - expectedX);
    const posErrorY = Math.abs(dockedFrames1.pipAxFrame.y - expectedY);
    const oscillationPt = Math.max(
      Math.abs(dockedFrames1.pipAxFrame.x - dockedFrames2.pipAxFrame.x),
      Math.abs(dockedFrames1.pipAxFrame.y - dockedFrames2.pipAxFrame.y),
      Math.abs(dockedFrames1.pipAxFrame.width - dockedFrames2.pipAxFrame.width),
      Math.abs(dockedFrames1.pipAxFrame.height - dockedFrames2.pipAxFrame.height),
    );

    if (captureDir) {
      const agy = dockedFrames1.agyFrame;
      const capX = Math.max(agy.x, agy.x + agy.width - 440);
      const capY = Math.max(0, agy.y);
      const capW = Math.min(440, agy.x + agy.width - capX);
      const capH = Math.min(460, agy.height);
      captureRect(path.join(captureDir, '02-pip-docked.png'), {
        x: capX,
        y: capY,
        width: capW,
        height: capH,
      });
    }

    const draggedTargetX = Math.max(80, Math.round(dockedFrames1.pipAxFrame.x - 240));
    const draggedTargetY = Math.round(dockedFrames1.pipAxFrame.y + 180);
    const dragRes = moveChromePipViaAX(dockTargetBrowserPid, draggedTargetX, draggedTargetY);
    if (!dragRes.moved) throw new Error('Failed to simulate manual PiP drag via AX');

    await waitForDiagnostics(diagnosticsFile, (d) => d.dockStatus === 'undocked', 4000);
    await sleep(350);
    const afterDragFrames = inspectWindowFrames(dockTargetBrowserPid, overlayProc.pid, targetHostPid);
    const stayedAtDragPos =
      afterDragFrames.pipAxFrame &&
      Math.abs(afterDragFrames.pipAxFrame.x - draggedTargetX) <= 6 &&
      Math.abs(afterDragFrames.pipAxFrame.y - draggedTargetY) <= 6;

    if (captureDir && afterDragFrames.pipAxFrame) {
      const pip = afterDragFrames.pipAxFrame;
      captureRect(path.join(captureDir, '03-pip-undocked.png'), {
        x: Math.max(0, pip.x - 24),
        y: Math.max(0, pip.y - 24),
        width: pip.width + 48,
        height: pip.height + 48,
      });
    }

    paneWs.send(JSON.stringify(passiveLayout));
    await sleep(240);
    if ((await waitForFileJson(diagnosticsFile)).dockStatus !== 'undocked') {
      throw new Error('A passive resize overrode a manual drag');
    }
    await claimDock();
    await waitForDiagnostics(diagnosticsFile, (d) => d.dockStatus === 'docked', 5000);
    await sleep(200);
    const redockedFrames = inspectWindowFrames(dockTargetBrowserPid, overlayProc.pid, targetHostPid);
    const redockError = Math.max(
      Math.abs((redockedFrames.pipAxFrame?.x ?? -999) - expectedX),
      Math.abs((redockedFrames.pipAxFrame?.y ?? -999) - expectedY),
    );

    gates.push({
      name: 'pip-docking-undock-redock',
      host: 'isolated-labelled-test-window',
      explicitClaims: lastClaim,
      surfaceMode: dockSurfaceMode,
      pass:
        dockedDiag.dockStatus === 'docked' &&
        posErrorX <= 2.0 &&
        posErrorY <= 2.0 &&
        oscillationPt <= 1.0 &&
        Boolean(stayedAtDragPos) &&
        redockError <= 2.0,
      posErrorPt: Number(Math.max(posErrorX, posErrorY).toFixed(2)),
      oscillationPt: Number(oscillationPt.toFixed(2)),
      stayedAtDragPos: Boolean(stayedAtDragPos),
      redockErrorPt: Number(redockError.toFixed(2)),
      dockedFrame: dockedFrames1.pipAxFrame,
      expectedTopLeft: { x: Number(expectedX.toFixed(1)), y: Number(expectedY.toFixed(1)) },
    });
    clearInterval(dockHeartbeat);
    paneWs.close();
    await waitForDiagnostics(diagnosticsFile, (d) => d.dockStatus === 'disabled' && d.state === 'active');
    gates.push({ name: 'close-dock-view-keeps-serving-hub', pass: hubProc.exitCode === null && extWs.readyState === WebSocket.OPEN });
    hubProc.stdin.end();
    await waitForDiagnostics(diagnosticsFile, (d) => d.state === 'waitingForServer');
    gates.push({ name: 'serving-hub-exit-clears-helper', pass: extWs.readyState === WebSocket.CLOSED });
  } finally {
    clearInterval(dockHeartbeat);
    try { cdpWs?.close(); } catch {}
    try { extWs?.close(); } catch {}
    try { paneWs?.close(); } catch {}
    for (const proc of [overlayProc, mockPipProc, mockHostProc, chromeProc, hubProc]) {
      if (proc && !proc.killed) {
        try { proc.kill('SIGTERM'); } catch {}
      }
    }
    await sleep(400);
    for (const proc of [overlayProc, mockPipProc, mockHostProc, chromeProc, hubProc]) {
      if (proc && proc.exitCode === null) {
        try { proc.kill('SIGKILL'); } catch {}
      }
    }
    httpServer.close();
    await rm(workDir, { recursive: true, force: true });
  }

  const liveSessionAfter = sha256IfExists(liveSessionPath);
  const sessionUnchanged = liveSessionBefore === liveSessionAfter;
  gates.push({ name: 'live-session-file-untouched', pass: sessionUnchanged });

  const allPassed = gates.every((gate) => gate.pass);
  const summary = { overall: allPassed ? 'PASS' : 'FAIL', gates };
  console.log('\nWATCH_MODE_VERIFY_SUMMARY=' + JSON.stringify(summary, null, 2));
  if (!allPassed) {
    process.exit(1);
  }
}

await main().catch((err) => {
  console.error('verify-watch-mode failed:', err);
  process.exit(1);
});
