import { execFile } from 'node:child_process';
import { existsSync as fsExistsSync } from 'node:fs';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export type BrowserFocusRunner = (appName: string) => Promise<void>;
export type BrowserFocuser = (browserHint?: string) => Promise<void>;

export interface MacBrowserFocuserOptions {
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  readonly existsSync?: (appPath: string) => boolean;
  readonly runFocus?: BrowserFocusRunner;
}

const TABBIT_APP = 'Tabbit Browser';
const CHROME_APP = 'Google Chrome';

const KNOWN_MAC_BROWSER_APPS: ReadonlyArray<{
  readonly appName: string;
  readonly bundlePath: string;
}> = [
  { appName: TABBIT_APP, bundlePath: '/Applications/Tabbit Browser.app' },
  { appName: CHROME_APP, bundlePath: '/Applications/Google Chrome.app' },
];

async function defaultMacFocusRunner(appName: string): Promise<void> {
  await execFileAsync('open', ['-a', appName]);
}

export function createMacBrowserFocuser(
  options: MacBrowserFocuserOptions = {},
): BrowserFocuser {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const existsSync = options.existsSync ?? fsExistsSync;
  const runFocus = options.runFocus ?? defaultMacFocusRunner;

  return async (browserHint?: string): Promise<void> => {
    if (platform !== 'darwin') {
      return;
    }

    const envOverride = env.DUETSUB_BROWSER_APP?.trim();
    if (envOverride) {
      await runFocus(envOverride);
      return;
    }

    const candidates: string[] = [];
    const normalizedHint = browserHint?.trim().toLowerCase();
    if (normalizedHint === 'tabbit') {
      candidates.push(TABBIT_APP);
    } else if (normalizedHint === 'chrome') {
      candidates.push(CHROME_APP);
    }

    for (const app of KNOWN_MAC_BROWSER_APPS) {
      if (candidates.includes(app.appName)) continue;
      if (existsSync(app.bundlePath)) {
        candidates.push(app.appName);
      }
    }

    for (const appName of candidates) {
      try {
        await runFocus(appName);
        return;
      } catch {
        continue;
      }
    }
  };
}
