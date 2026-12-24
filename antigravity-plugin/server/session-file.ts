import { bindDesktopTokens, type DesktopTokens } from '../../companion-core/server/docking';
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import {
  COMPANION_DEFAULT_PORT,
  COMPANION_PROTOCOL_VERSION,
  parseCompanionWireMessage,
  type PlaybackTickMessage,
  type SessionSnapshotMessage,
  type TabListMessage,
} from '../../src/companion/protocol';

export const COMPANION_SESSION_FILE_VERSION = 1;

export interface CompanionSessionFileRecord {
  readonly version: 1;
  readonly desktopTokens?: DesktopTokens;
  readonly host: '127.0.0.1';
  readonly port: number;
  readonly pid: number;
  readonly sessionToken: string;
  readonly wsUrl: string;
  readonly startedAtEpochMs: number;
}

export interface PaneBootstrapPayload {
  readonly wsUrl: string;
  readonly sessionToken: string;
  readonly port: number;
  readonly tabList: TabListMessage;
  readonly activeSnapshot: SessionSnapshotMessage | null;
  readonly activeTick: PlaybackTickMessage | null;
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

export async function probeCompanionSession(
  filePath: string,
  port: number,
): Promise<PaneBootstrapPayload | undefined> {
  const wsUrl = `ws://127.0.0.1:${port}/ws?role=pane`;
  const record: Partial<CompanionSessionFileRecord> | null = await readFile(filePath, 'utf8')
    .then((text) => JSON.parse(text))
    .catch(() => null);
  if (
    record?.version !== COMPANION_SESSION_FILE_VERSION ||
    record.host !== '127.0.0.1' ||
    record.port !== port ||
    record.wsUrl !== wsUrl ||
    typeof record.pid !== 'number' || !Number.isSafeInteger(record.pid) || record.pid <= 0 ||
    !Number.isFinite(record.startedAtEpochMs) ||
    typeof record.sessionToken !== 'string' || record.sessionToken.length === 0
  ) return undefined;

  const { sessionToken } = record;
  return new Promise((resolve) => {
    const socket = new WebSocket(`${wsUrl}&token=${encodeURIComponent(sessionToken)}`);
    const sentAtEpochMs = Date.now();
    let tabList: TabListMessage | undefined;
    let activeSnapshot: SessionSnapshotMessage | null = null;
    let activeTick: PlaybackTickMessage | null = null;
    let settled = false;
    const timer = setTimeout(() => fail(), 800);
    function fail() {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(undefined);
      socket.terminate();
    }

    socket.on('error', fail);
    socket.once('close', fail);
    socket.once('open', () => socket.send(JSON.stringify({
      version: COMPANION_PROTOCOL_VERSION, type: 'ping', sentAtEpochMs,
    })));
    socket.on('message', (data) => {
      if (settled) return;
      let raw: unknown;
      try {
        raw = JSON.parse(data.toString());
      } catch {
        fail();
        return;
      }
      const message = parseCompanionWireMessage(raw);
      switch (message?.type) {
        case 'tab-list': tabList = message; break;
        case 'session-snapshot': activeSnapshot = message; break;
        case 'playback-tick': activeTick = message; break;
        case 'pong': {
          if (message.sentAtEpochMs !== sentAtEpochMs) break;
          if (tabList === undefined) {
            fail();
            break;
          }
          settled = true;
          clearTimeout(timer);
          const { activeTabId } = tabList;
          resolve(bindDesktopTokens({
            port, wsUrl, sessionToken, tabList,
            activeSnapshot: activeSnapshot?.tabId === activeTabId ? activeSnapshot : null,
            activeTick: activeTick?.tabId === activeTabId ? activeTick : null,
          }, record.desktopTokens));
          socket.close();
          break;
        }
      }
    });
  });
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
