import { spawn } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

export interface OverlayLaunchOptions {
  readonly showPanel: boolean;
}

export type OverlayLauncher = (options: OverlayLaunchOptions) => void;

export interface CreateMacOverlayLauncherOptions {
  readonly runtimeDir: string;
  readonly env?: NodeJS.ProcessEnv;
}

export function resolveOverlayAppPath(
  runtimeDir: string,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const candidates: string[] = [];
  const envPath = env.DUETSUB_OVERLAY_APP?.trim();
  if (envPath) {
    candidates.push(envPath);
  }

  let resolvedRuntimeDir = runtimeDir;
  try {
    resolvedRuntimeDir = realpathSync(runtimeDir);
  } catch {
    // Keep original runtimeDir when path cannot be realpath-resolved.
  }

  candidates.push(
    path.resolve(resolvedRuntimeDir, '../../macos-overlay/.build/release/DuetSubOverlay.app'),
    path.resolve(resolvedRuntimeDir, '../macos-overlay/.build/release/DuetSubOverlay.app'),
    path.join(homedir(), 'Applications', 'DuetSubOverlay.app'),
    '/Applications/DuetSubOverlay.app',
  );

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function createMacOverlayLauncher(
  options: CreateMacOverlayLauncherOptions,
): OverlayLauncher {
  const env = options.env ?? process.env;
  return ({ showPanel }) => {
    if (process.platform !== 'darwin' || env.VITEST) return;
    const appPath = resolveOverlayAppPath(options.runtimeDir, env);
    if (appPath === null) return;

    const args = showPanel
      ? ['-g', '-a', appPath]
      : ['-g', '-a', appPath, '--args', '--hidden'];
    try {
      const child = spawn('open', args, {
        detached: true,
        stdio: 'ignore',
      });
      child.on('error', () => undefined);
      child.unref();
    } catch {
      // Best-effort helper launch; side pane continues working even if open fails.
    }
  };
}
