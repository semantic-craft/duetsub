import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import {
  CompanionClientError,
  dispatchCompanionCommand,
  dispatchCompanionOverlayControl,
  fetchCompanionRuntimeState,
  type CompanionEndpointCredentials,
} from './companion-client';
import { CompanionHub, isAddrInUseError, type PaneBootstrapPayload } from './hub';
import { createCompanionMcpServer, type AgentBackend } from './mcp-server';
import { createMacOverlayLauncher } from './overlay-launcher';
import { probeCompanionSession, resolveDefaultSessionFilePath } from './session-file';

function getRuntimeDir(): string {
  if (typeof __dirname === 'string' && __dirname.length > 0) {
    return __dirname;
  }
  const scriptPath = process.argv[1];
  return scriptPath ? path.dirname(path.resolve(scriptPath)) : process.cwd();
}

async function loadPaneHtml(file = 'pane.html'): Promise<string> {
  const candidates: string[] = [];
  const envPath = process.env.DUETSUB_PANE_HTML?.trim();
  if (envPath && file === 'pane.html') {
    candidates.push(envPath);
  }
  const runtimeDir = getRuntimeDir();
  candidates.push(path.resolve(runtimeDir, file));
  candidates.push(path.resolve(runtimeDir, '../dist', file));

  for (const filePath of candidates) {
    try {
      return await readFile(filePath, 'utf8');
    } catch {
      continue;
    }
  }

  throw new Error(
    `Unable to read DuetSub pane HTML from any candidate path: ${candidates.join(', ')}`,
  );
}

function toEndpointCredentials(payload: PaneBootstrapPayload): CompanionEndpointCredentials {
  return {
    port: payload.port,
    wsUrl: payload.wsUrl,
    sessionToken: payload.sessionToken,
  };
}

export async function startOrReuse(hub: CompanionHub, sessionFilePath: string | null, bindRetries = 10) {
  let fast = bindRetries > 0 && sessionFilePath !== null && process.env.DUETSUB_NO_FAST_PROBE !== '1';
  for (;;) {
    try {
      await hub.start(fast ? 0 : bindRetries);
      return hub.getBootstrapPayload();
    } catch (err) {
      if (sessionFilePath === null || !isAddrInUseError(err)) throw err;
      const probe = probeCompanionSession(sessionFilePath, hub.getBootstrapPayload().port);
      const payload = fast ? await probe.catch(() => undefined) : await probe;
      if (payload) return payload;
      if (!fast) throw err;
      // A primary may have bound the port but not published its session yet.
      fast = false;
    }
  }
}

export async function runCompanion(
  adapter: import('./surfaces').HostIntegration,
  share?: (
    factory: () => ReturnType<typeof createCompanionMcpServer>,
    stop: () => Promise<void>,
  ) => void,
): Promise<void> {
  const sessionFilePath = resolveDefaultSessionFilePath();
  const hub = new CompanionHub({
    sessionFilePath,
    ensureOverlayApp: createMacOverlayLauncher({ runtimeDir: getRuntimeDir() }),
  });
  const initialPayload = await startOrReuse(hub, sessionFilePath).catch(() => null);
  let cachedFollowerCredentials: CompanionEndpointCredentials | null =
    initialPayload && hub.getAddress() === null ? toEndpointCredentials(initialPayload) : null;

  let acquiring: Promise<PaneBootstrapPayload> | undefined;
  function getBootstrapPayload(): Promise<PaneBootstrapPayload> | PaneBootstrapPayload {
    if (acquiring !== undefined) return acquiring;
    if (hub.getAddress() !== null) return hub.getBootstrapPayload();
    acquiring = startOrReuse(hub, sessionFilePath, 0).finally(() => {
      acquiring = undefined;
    });
    return acquiring;
  }

  async function withAgentBackend<T>(
    localFn: () => Promise<T> | T,
    remoteFn: (credentials: CompanionEndpointCredentials) => Promise<T>,
    operation: 'read' | 'write',
  ): Promise<T> {
    if (hub.getAddress() !== null) {
      cachedFollowerCredentials = null;
      return await localFn();
    }

    const cached = cachedFollowerCredentials;
    if (cached !== null) {
      try {
        return await remoteFn(cached);
      } catch (err) {
        if (!(err instanceof CompanionClientError) || err.code !== 'HUB_UNREACHABLE') {
          throw err;
        }
        if (cachedFollowerCredentials === cached) {
          cachedFollowerCredentials = null;
        }
        // Routed tab IDs belong to one owner. Only repeat the read on takeover.
        if (operation === 'write') {
          await readState().catch(() => undefined);
          throw err;
        }
      }
    }

    let fresh: PaneBootstrapPayload;
    try {
      fresh = await getBootstrapPayload();
    } catch {
      throw new CompanionClientError(
        'HUB_UNREACHABLE',
        'Unable to reach or acquire DuetSub Companion Hub.',
      );
    }

    if (hub.getAddress() !== null) {
      cachedFollowerCredentials = null;
      return await localFn();
    }

    const credentials = toEndpointCredentials(fresh);
    cachedFollowerCredentials = credentials;
    return await remoteFn(credentials);
  }

  function readState() {
    return withAgentBackend(
      () => hub.getAgentHubState(),
      (credentials) => fetchCompanionRuntimeState({ credentials, role: 'follower' }),
      'read',
    );
  }

  const agentBackend: AgentBackend = {
    getState: readState,
    dispatchCommand: (action, target) =>
      withAgentBackend(
        () => hub.dispatchLocalCommand(action, target),
        (credentials) =>
          dispatchCompanionCommand(
            { credentials, refreshState: readState },
            { ...action, ...target },
          ),
        'write',
      ),
    dispatchOverlayControl: (control) =>
      withAgentBackend(
        () => hub.dispatchLocalOverlayControl(control),
        (credentials) =>
          dispatchCompanionOverlayControl({ credentials, refreshState: readState }, control),
        'write',
      ),
  };

  const createSession = () =>
    createCompanionMcpServer({
      hub,
      adapter,
      loadPaneHtml,
      getBootstrapPayload,
      agentBackend,
    });
  let mcpServer: ReturnType<typeof createSession> | undefined;

  let shuttingDown = false;
  const shutdown = async (exitCode = 0): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    try {
      await mcpServer?.close();
    } catch {
      void 0;
    }
    try {
      await acquiring?.catch(() => undefined);
      await hub.stop();
    } catch {
      void 0;
    }
    process.exit(exitCode);
  };

  process.on('SIGINT', () => {
    void shutdown(0);
  });
  process.on('SIGTERM', () => {
    void shutdown(0);
  });
  if (share) {
    share(createSession, () => shutdown(0));
    return;
  }
  mcpServer = createSession();
  const transport = new StdioServerTransport();
  transport.onclose = () => {
    void shutdown(0);
  };
  process.stdin.once('end', () => {
    void shutdown(0);
  });
  process.stdin.once('close', () => {
    void shutdown(0);
  });
  await mcpServer.connect(transport);
}
