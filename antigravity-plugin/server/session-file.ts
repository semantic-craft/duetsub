import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { COMPANION_DEFAULT_PORT } from '../../src/companion/protocol';

export const COMPANION_SESSION_FILE_VERSION = 1;

export interface CompanionSessionFileRecord {
  readonly version: 1;
  readonly host: '127.0.0.1';
  readonly port: number;
  readonly pid: number;
  readonly sessionToken: string;
  readonly wsUrl: string;
  readonly startedAtEpochMs: number;
}

export function resolveDefaultSessionFilePath(
  env: NodeJS.ProcessEnv = process.env,
  homeDir?: string,
): string | null {
  const explicit = env.DUETSUB_SESSION_FILE?.trim();
  if (explicit) return explicit;
  if (env.VITEST === 'true') return null;
  const rawPort = env.DUETSUB_COMPANION_PORT?.trim();
  if (rawPort && Number(rawPort) !== COMPANION_DEFAULT_PORT) return null;
  return path.join(homeDir ?? os.homedir(), '.cache', 'duetsub-companion', 'session.json');
}

export async function writeCompanionSessionFile(
  filePath: string,
  record: CompanionSessionFileRecord,
): Promise<void> {
  const dir = path.dirname(filePath);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
  const tmpPath = `${filePath}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmpPath, JSON.stringify(record), { mode: 0o600, flag: 'wx' });
    await chmod(tmpPath, 0o600);
    await rename(tmpPath, filePath);
  } catch (err) {
    await unlink(tmpPath).catch(() => undefined);
    throw err;
  }
}

export async function removeCompanionSessionFileIfOwned(
  filePath: string,
  expectedPid: number,
  expectedToken: string,
): Promise<void> {
  try {
    const parsed = JSON.parse(await readFile(filePath, 'utf8')) as Partial<CompanionSessionFileRecord> | null;
    if (parsed?.pid === expectedPid && parsed.sessionToken === expectedToken) {
      await unlink(filePath);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
}
