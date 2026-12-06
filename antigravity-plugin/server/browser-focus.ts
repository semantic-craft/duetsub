import { execFile } from 'node:child_process';
import { existsSync as fsExistsSync } from 'node:fs';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export type BrowserFocusRunner = (appName: string) => Promise<void>;
export interface BrowserFocusRequest {
  readonly browserHint?: string;
  readonly peerPort?: number;
  readonly hubPort?: number;
}

export type BrowserFocuser = (request?: BrowserFocusRequest) => Promise<void>;
export type HostFocuser = () => Promise<void>;

export interface MacPeerInfo {
  readonly appPath: string;
  readonly appPid: number;
}

export interface MacHostFocuserOptions {
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  readonly runFocus?: BrowserFocusRunner;
}

export interface MacBrowserFocuserOptions {
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  readonly existsSync?: (appPath: string) => boolean;
  readonly runFocus?: BrowserFocusRunner;
  readonly resolvePeerApp?: (peerPort: number, hubPort: number) => Promise<string | null>;
}

const KNOWN_MAC_BROWSER_APPS: ReadonlyArray<{
  readonly hint: string;
  readonly appName: string;
  readonly bundlePath: string;
}> = [
  { hint: 'chrome', appName: 'Google Chrome', bundlePath: '/Applications/Google Chrome.app' },
  { hint: 'tabbit', appName: 'Tabbit Browser', bundlePath: '/Applications/Tabbit Browser.app' },
];

async function defaultMacFocusRunner(appName: string): Promise<void> {
  await execFileAsync('open', ['-a', appName]);
}

export function extractOutermostAppBundlePath(executablePath: string): string | null {
  return executablePath.match(/^(.+?\.app)(?:\/|$)/)?.[1] ?? null;
}

export function parseLsofPeerPid(
  lsofOutput: string,
  peerPort: number,
  hubPort: number,
  selfPid: number,
): number | null {
  const ipv4 = 'n127.0.0.1:' + peerPort + '->127.0.0.1:' + hubPort;
  const ipv6 = 'n[::1]:' + peerPort + '->[::1]:' + hubPort;
  let pid: number | null = null;
  for (const line of lsofOutput.split(/\r?\n/)) {
    if (line.startsWith('p')) {
      const value = Number(line.slice(1));
      pid = /^p\d+$/.test(line) && Number.isSafeInteger(value) && value > 0 ? value : null;
    } else if (pid !== null && pid !== selfPid && (line === ipv4 || line === ipv6)) {
      return pid;
    }
  }
  return null;
}

export async function resolveMacPeerInfo(
  peerPort: number,
  hubPort: number,
  existsSync: (appPath: string) => boolean = fsExistsSync,
): Promise<MacPeerInfo | null> {
  let result: MacPeerInfo | null = null;
  try {
    const { stdout } = await execFileAsync(
      'lsof', ['-nP', '-F', 'pn', '-iTCP@127.0.0.1:' + peerPort], { timeout: 1500 },
    );
    let pid = parseLsofPeerPid(stdout, peerPort, hubPort, process.pid);
    for (let hop = 0; pid !== null && pid > 1 && hop < 16; hop += 1) {
      const { stdout } = await execFileAsync(
        'ps', ['-o', 'ppid=,comm=', '-p', String(pid)], { timeout: 1500 },
      );
      const match = stdout.trim().match(/^(\d+)\s+(.+)$/);
      if (match === null) break;
      const [, parent, comm] = match;
      const candidate = extractOutermostAppBundlePath(comm);
      if (candidate !== null && existsSync(candidate)) {
        const isOutermostProcess =
          extractOutermostAppBundlePath(comm.slice(candidate.length)) === null;
        if (result === null || isOutermostProcess) {
          result = { appPath: candidate, appPid: pid };
        }
        if (isOutermostProcess) break;
      }
      const parentPid = Number(parent);
      if (parentPid === pid) break;
      pid = parentPid;
    }
  } catch {
    return result;
  }
  return result;
}

async function resolveMacPeerApp(
  peerPort: number,
  hubPort: number,
  existsSync: (appPath: string) => boolean,
): Promise<string | null> {
  const info = await resolveMacPeerInfo(peerPort, hubPort, existsSync);
  return info?.appPath ?? null;
}

export function createMacHostFocuser(
  options: MacHostFocuserOptions = {},
): HostFocuser {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const runFocus = options.runFocus ?? defaultMacFocusRunner;

  return async (): Promise<void> => {
    if (platform !== 'darwin') {
      return;
    }
    const appName = env.DUETSUB_HOST_APP?.trim() || 'Antigravity';
    await runFocus(appName);
  };
}

function isValidPort(port?: number): port is number {
  return port !== undefined && Number.isInteger(port) && port >= 1 && port <= 65535;
}

export function createMacBrowserFocuser(
  options: MacBrowserFocuserOptions = {},
): BrowserFocuser {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const existsSync = options.existsSync ?? fsExistsSync;
  const runFocus = options.runFocus ?? defaultMacFocusRunner;
  const resolvePeerApp = options.resolvePeerApp ??
    ((peerPort, hubPort) => resolveMacPeerApp(peerPort, hubPort, existsSync));

  return async (request?: BrowserFocusRequest): Promise<void> => {
    if (platform !== 'darwin') {
      return;
    }

    const envOverride = env.DUETSUB_BROWSER_APP?.trim();
    if (envOverride) {
      await runFocus(envOverride);
      return;
    }

    if (isValidPort(request?.peerPort) && isValidPort(request?.hubPort)) {
      const appPath = await resolvePeerApp(request.peerPort, request.hubPort);
      if (appPath && appPath.endsWith('.app') && existsSync(appPath)) {
        await runFocus(appPath);
        return;
      }
    }

    const normalizedHint = request?.browserHint?.trim().toLowerCase();
    const hintedApp = KNOWN_MAC_BROWSER_APPS.find((app) => app.hint === normalizedHint);
    const candidates = hintedApp === undefined
      ? KNOWN_MAC_BROWSER_APPS
      : [hintedApp, ...KNOWN_MAC_BROWSER_APPS.filter((app) => app !== hintedApp)];

    let lastError: unknown;
    for (const app of candidates) {
      if (!existsSync(app.bundlePath)) continue;
      try {
        await runFocus(app.appName);
        return;
      } catch (error) {
        lastError = error;
      }
    }
    throw new Error(
      'Could not activate a macOS browser. Check Chrome or Tabbit, or set DUETSUB_BROWSER_APP.',
      { cause: lastError },
    );
  };
}
