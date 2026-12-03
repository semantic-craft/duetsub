import {
  RESOURCE_MIME_TYPE,
  registerAppResource,
  registerAppTool,
} from '@modelcontextprotocol/ext-apps/server';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

import type { CompanionHub, PaneBootstrapPayload } from './hub';

export const PANE_RESOURCE_URI = 'ui://duetsub-companion/pane.html';

export interface CreateCompanionMcpServerOptions {
  readonly hub: CompanionHub;
  readonly loadPaneHtml: () => Promise<string>;
  readonly getBootstrapPayload?: () => Promise<PaneBootstrapPayload> | PaneBootstrapPayload;
}

function buildResourceUiMeta(port: number) {
  return {
    prefersBorder: false,
    csp: {
      connectDomains: [
        `ws://127.0.0.1:${port}`,
        `http://127.0.0.1:${port}`,
      ],
    },
  };
}

function formatBootstrapStatusText(payload: PaneBootstrapPayload): string {
  const tabCount = payload.tabList.tabs.length;
  if (payload.activeSnapshot !== null) {
    const label =
      payload.activeSnapshot.title.trim().length > 0
        ? payload.activeSnapshot.title
        : payload.activeSnapshot.siteId;
    return `DuetSub Companion ready on 127.0.0.1:${payload.port}. Active tab: ${label} (${payload.activeSnapshot.lines.length} subtitle lines, ${tabCount} tab(s) tracked).`;
  }
  return `DuetSub Companion ready on 127.0.0.1:${payload.port}. Waiting for an active DuetSub streaming tab (${tabCount} tab(s) tracked).`;
}

function toStructuredBootstrap(
  payload: PaneBootstrapPayload,
): Record<string, unknown> {
  return {
    wsUrl: payload.wsUrl,
    sessionToken: payload.sessionToken,
    port: payload.port,
    tabList: payload.tabList,
    activeSnapshot: payload.activeSnapshot,
    activeTick: payload.activeTick,
  };
}

export function createCompanionMcpServer(
  options: CreateCompanionMcpServerOptions,
): McpServer {
  const { hub, loadPaneHtml, getBootstrapPayload = () => hub.getBootstrapPayload() } = options;

  const server = new McpServer({
    name: 'duetsub-companion',
    version: '0.3.0',
  });

  registerAppResource(
    server,
    'DuetSub Companion Pane',
    PANE_RESOURCE_URI,
    {
      description: 'Live bilingual subtitle side pane for DuetSub.',
      mimeType: RESOURCE_MIME_TYPE,
      _meta: {
        ui: buildResourceUiMeta(hub.getBootstrapPayload().port),
      },
    },
    async () => {
      const html = await loadPaneHtml();
      const { port } = await getBootstrapPayload();
      return {
        contents: [
          {
            uri: PANE_RESOURCE_URI,
            mimeType: RESOURCE_MIME_TYPE,
            text: html,
            _meta: {
              ui: buildResourceUiMeta(port),
            },
          },
        ],
      };
    },
  );

  registerAppTool(
    server,
    'open_duetsub_pane',
    {
      title: 'DuetSub',
      description:
        'Open the DuetSub Companion side pane to follow live bilingual subtitles and control playback.',
      inputSchema: {},
      _meta: {
        ui: {
          resourceUri: PANE_RESOURCE_URI,
        },
        'com.google.antigravity/ui': {
          entrypoints: [{ type: 'aux_pane', title: 'DuetSub' }],
        },
      },
    },
    async () => {
      const payload = await getBootstrapPayload();
      return {
        content: [
          {
            type: 'text',
            text: formatBootstrapStatusText(payload),
          },
        ],
        structuredContent: {
          port: payload.port,
          tabCount: payload.tabList.tabs.length,
          activeTabId: payload.tabList.activeTabId,
        },
      };
    },
  );

  registerAppTool(
    server,
    'duetsub_bootstrap',
    {
      title: 'DuetSub Companion Bootstrap',
      description:
        'App-only tool returning fresh WebSocket connection parameters and current subtitle state.',
      inputSchema: {},
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
    async () => {
      const payload = await getBootstrapPayload();
      return {
        content: [
          {
            type: 'text',
            text: formatBootstrapStatusText(payload),
          },
        ],
        structuredContent: toStructuredBootstrap(payload),
      };
    },
  );

  return server;
}
