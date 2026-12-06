import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import { CompanionHub, isAddrInUseError, type PaneBootstrapPayload } from './hub';
import { createCompanionMcpServer } from './mcp-server';
import { createMacOverlayLauncher } from './overlay-launcher';
import { probeCompanionSession, resolveDefaultSessionFilePath } from './session-file';

function getRuntimeDir(): string {
  if (typeof __dirname === 'string' && __dirname.length > 0) {
    return __dirname;
  }
  const scriptPath = process.argv[1];
  return scriptPath ? path.dirname(path.resolve(scriptPath)) : process.cwd();
}

async function loadPaneHtml(): Promise<string> {
  const candidates: string[] = [];
  const envPath = process.env.DUETSUB_PANE_HTML?.trim();
  if (envPath) {
    candidates.push(envPath);
  }
  const runtimeDir = getRuntimeDir();
  candidates.push(path.resolve(runtimeDir, 'pane.html'));
  candidates.push(path.resolve(runtimeDir, '../dist/pane.html'));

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

async function main(): Promise<void> {
  const sessionFilePath = resolveDefaultSessionFilePath();
  const hub = new CompanionHub({
    sessionFilePath,
    ensureOverlayApp: createMacOverlayLauncher({ runtimeDir: getRuntimeDir() }),
  });
  const { port } = hub.getBootstrapPayload();

  async function startOrReuse(bindRetries: number): Promise<PaneBootstrapPayload> {
    try {
      await hub.start(bindRetries);
      return hub.getBootstrapPayload();
    } catch (err) {
      if (sessionFilePath === null || !isAddrInUseError(err)) throw err;
      const payload = await probeCompanionSession(sessionFilePath, port);
      if (payload === undefined) throw err;
      return payload;
    }
  }

  await startOrReuse(10);
  let acquiring: Promise<PaneBootstrapPayload> | undefined;
  function getBootstrapPayload(): Promise<PaneBootstrapPayload> | PaneBootstrapPayload {
    if (acquiring !== undefined) return acquiring;
    if (hub.getAddress() !== null) return hub.getBootstrapPayload();
    acquiring = startOrReuse(0).finally(() => { acquiring = undefined; });
    return acquiring;
  }

  const mcpServer = createCompanionMcpServer({ hub, loadPaneHtml, getBootstrapPayload });
  const transport = new StdioServerTransport();

  let shuttingDown = false;
  const shutdown = async (exitCode = 0): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    try {
      await mcpServer.close();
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

  transport.onclose = () => {
    void shutdown(0);
  };
  process.stdin.once('end', () => {
    void shutdown(0);
  });
  process.stdin.once('close', () => {
    void shutdown(0);
  });
  process.on('SIGINT', () => {
    void shutdown(0);
  });
  process.on('SIGTERM', () => {
    void shutdown(0);
  });

  await mcpServer.connect(transport);
}

void main().catch((err: unknown) => {
  const message = err instanceof Error ? err.stack ?? err.message : String(err);
  process.stderr.write(`[duetsub-companion] fatal: ${message}\n`);
  process.exit(1);
});
