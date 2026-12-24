import {
  RESOURCE_MIME_TYPE,
  registerAppResource,
  registerAppTool,
} from '@modelcontextprotocol/ext-apps/server';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';

import pluginPackage from '../package.json';
import type {
  CommandAckMessage,
  CompanionCommandAction,
} from '../../src/companion/protocol';
import {
  AGENT_ACTION_NAMES,
  AGENT_SUBTITLE_DISPLAY_MODES,
  MAX_QUERY_LIMIT,
  MAX_TITLE_LENGTH,
  MAX_WINDOW_RADIUS,
  buildAgentSnapshot,
  evaluateActionPolicy,
  mapCommandErrorToAgentCode,
  parseAgentActionInput,
  querySubtitles,
  sanitizeUntrustedText,
  toHubDispatch,
  type AgentErrorCode,
  type AgentRuntimeState,
  type HubOverlayControlPayload,
  type SubtitleQuery,
} from './agent-domain';
import { CompanionClientError } from './companion-client';
import type {
  CompanionHub,
  LocalCommandTarget,
  PaneBootstrapPayload,
} from './hub';

export const PANE_RESOURCE_URI = 'ui://duetsub-companion/pane.html';
export const MCP_SERVER_VERSION = pluginPackage.version;
export const MODEL_VISIBLE_MCP_TOOLS = [
  'open_duetsub_pane',
  'duetsub_snapshot',
  'duetsub_query',
  'duetsub_act',
] as const;

export interface AgentBackend {
  getState(): Promise<AgentRuntimeState> | AgentRuntimeState;
  dispatchCommand(
    action: CompanionCommandAction,
    target?: LocalCommandTarget,
  ): Promise<CommandAckMessage>;
  dispatchOverlayControl(control: HubOverlayControlPayload): Promise<void> | void;
}

export interface CreateCompanionMcpServerOptions {
  readonly hub: CompanionHub;
  readonly loadPaneHtml: () => Promise<string>;
  readonly getBootstrapPayload?: () =>
    | Promise<PaneBootstrapPayload>
    | PaneBootstrapPayload;
  readonly agentBackend?: AgentBackend;
  readonly now?: () => number;
}

interface AgentToolEnvelope<T = unknown> {
  readonly ok: boolean;
  readonly code: AgentErrorCode;
  readonly data: T | null;
  readonly error: string | null;
}

const duetsubSnapshotInputSchema = z.object({}).strict();

const duetsubQueryInputSchema = z
  .object({
    mode: z
      .enum(['window', 'search', 'range'])
      .describe(
        'Query mode: window around playhead/timestamp, substring search, or time range.',
      ),
    aroundMs: z
      .number()
      .finite()
      .min(0)
      .optional()
      .describe('Center timestamp in ms for window mode (defaults to playhead).'),
    before: z
      .number()
      .int()
      .min(0)
      .max(MAX_WINDOW_RADIUS)
      .optional()
      .describe('Cues before center in window mode (default 2, max 25).'),
    after: z
      .number()
      .int()
      .min(0)
      .max(MAX_WINDOW_RADIUS)
      .optional()
      .describe('Cues after center in window mode (default 2, max 25).'),
    text: z
      .string()
      .optional()
      .describe('Case-insensitive substring for search mode.'),
    field: z
      .enum(['top', 'bottom', 'both'])
      .optional()
      .describe('Subtitle track field for search mode (default both).'),
    startMs: z
      .number()
      .finite()
      .min(0)
      .optional()
      .describe('Range start timestamp in ms for range mode.'),
    endMs: z
      .number()
      .finite()
      .min(0)
      .optional()
      .describe('Range end timestamp in ms for range mode.'),
    limit: z
      .number()
      .int()
      .min(1)
      .max(MAX_QUERY_LIMIT)
      .optional()
      .describe('Maximum cues to return (default 10, max 50).'),
    offset: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe('Pagination offset (default 0).'),
  })
  .strict();

const duetsubActInputSchema = z
  .object({
    action: z
      .enum(AGENT_ACTION_NAMES)
      .describe(
        'Playback, tab, or overlay action to execute against DuetSub Companion.',
      ),
    deltaMs: z
      .number()
      .finite()
      .optional()
      .describe('Relative seek offset in ms (required for seek-relative).'),
    timeMs: z
      .number()
      .finite()
      .min(0)
      .optional()
      .describe('Absolute seek timestamp in ms (required for seek-to).'),
    tabId: z
      .number()
      .int()
      .min(0)
      .nullable()
      .optional()
      .describe(
        'Tab ID (required number|null for pin-tab; optional number for focus-tab).',
      ),
    dockEnabled: z
      .boolean()
      .optional()
      .describe('Enable or disable PiP docking (required for overlay-dock).'),
    displayMode: z
      .enum(AGENT_SUBTITLE_DISPLAY_MODES)
      .optional()
      .describe('Subtitle display mode (required for overlay-mode).'),
    locked: z
      .boolean()
      .optional()
      .describe('Overlay click-through lock state (required for overlay-lock).'),
    targetTabId: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe('Optional explicit target tab ID.'),
    expectedEpisodeKey: z
      .string()
      .min(1)
      .optional()
      .describe('Optional episode key guard to reject stale-episode actions.'),
    expectedSelectionGeneration: z.number().int().nonnegative().optional(),
    expectedContentGeneration: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe(
        'Optional contentGeneration guard to reject stale-episode actions.',
      ),
    dryRun: z
      .boolean()
      .optional()
      .describe('Evaluate action policy without mutating playback or overlay state.'),
  })
  .strict();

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
    const sanitizedTitle = sanitizeUntrustedText(
      payload.activeSnapshot.title,
      MAX_TITLE_LENGTH,
    );
    const titlePart =
      sanitizedTitle.length > 0
        ? `untrusted title: ${JSON.stringify(sanitizedTitle)}, `
        : '';
    return `DuetSub Companion ready on 127.0.0.1:${payload.port}. Active tab (${payload.activeSnapshot.siteId}, ${titlePart}${payload.activeSnapshot.lines.length} subtitle lines, ${tabCount} tab(s) tracked).`;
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

function buildAgentToolResult<T>(envelope: AgentToolEnvelope<T>) {
  const structured: Record<string, unknown> = {
    ok: envelope.ok,
    code: envelope.code,
    data: envelope.data,
    error: envelope.error,
  };
  return {
    ...(envelope.ok ? {} : { isError: true }),
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(structured),
      },
    ],
    structuredContent: structured,
  };
}

function mapUnexpectedBackendError(err: unknown): AgentToolEnvelope<null> {
  if (err instanceof CompanionClientError) {
    return {
      ok: false,
      code: err.code,
      data: null,
      error: sanitizeUntrustedText(err.message, MAX_TITLE_LENGTH),
    };
  }
  return {
    ok: false,
    code: 'HUB_UNREACHABLE',
    data: null,
    error: 'Companion Hub request failed.',
  };
}

export function createCompanionMcpServer(
  options: CreateCompanionMcpServerOptions,
): McpServer {
  const {
    hub,
    loadPaneHtml,
    getBootstrapPayload = () => hub.getBootstrapPayload(),
    agentBackend = {
      getState: () => hub.getAgentHubState(),
      dispatchCommand: (action, target) =>
        hub.dispatchLocalCommand(action, target),
      dispatchOverlayControl: (control) =>
        hub.dispatchLocalOverlayControl(control),
    },
    now = () => Date.now(),
  } = options;

  const server = new McpServer({
    name: 'duetsub-companion',
    version: MCP_SERVER_VERSION,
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

  server.registerTool(
    'duetsub_snapshot',
    {
      title: 'DuetSub Snapshot',
      description:
        'Read sanitized DuetSub runtime state: tracked tabs, active playback position, up to 3 cues around the playhead, overlay status, and currently allowed actions.',
      inputSchema: duetsubSnapshotInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async () => {
      try {
        const state = await agentBackend.getState();
        const snapshot = buildAgentSnapshot(state, now());
        return buildAgentToolResult({
          ok: true,
          code: 'OK',
          data: snapshot,
          error: null,
        });
      } catch (err) {
        return buildAgentToolResult(mapUnexpectedBackendError(err));
      }
    },
  );

  server.registerTool(
    'duetsub_query',
    {
      title: 'DuetSub Subtitle Query',
      description:
        'Query sanitized bilingual subtitles for the active tab by playhead window, case-insensitive substring search, or millisecond range (hard cap 50 cues per page).',
      inputSchema: duetsubQueryInputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      let query: SubtitleQuery;
      if (args.mode === 'window') {
        query = {
          mode: 'window',
          ...(args.aroundMs === undefined ? {} : { aroundMs: args.aroundMs }),
          ...(args.before === undefined ? {} : { before: args.before }),
          ...(args.after === undefined ? {} : { after: args.after }),
          ...(args.limit === undefined ? {} : { limit: args.limit }),
          ...(args.offset === undefined ? {} : { offset: args.offset }),
        };
      } else if (args.mode === 'search') {
        if (typeof args.text !== 'string' || args.text.trim().length === 0) {
          return buildAgentToolResult({
            ok: false,
            code: 'INVALID_ARGS',
            data: null,
            error: 'search mode requires non-empty text.',
          });
        }
        query = {
          mode: 'search',
          text: args.text,
          ...(args.field === undefined ? {} : { field: args.field }),
          ...(args.limit === undefined ? {} : { limit: args.limit }),
          ...(args.offset === undefined ? {} : { offset: args.offset }),
        };
      } else {
        if (args.startMs === undefined || args.endMs === undefined) {
          return buildAgentToolResult({
            ok: false,
            code: 'INVALID_ARGS',
            data: null,
            error: 'range mode requires startMs and endMs.',
          });
        }
        query = {
          mode: 'range',
          startMs: args.startMs,
          endMs: args.endMs,
          ...(args.limit === undefined ? {} : { limit: args.limit }),
          ...(args.offset === undefined ? {} : { offset: args.offset }),
        };
      }

      try {
        const state = await agentBackend.getState();
        const result = querySubtitles(state, query, now());
        if (!result.ok) {
          return buildAgentToolResult({
            ok: false,
            code: result.code,
            data: null,
            error: result.error,
          });
        }
        return buildAgentToolResult({
          ok: true,
          code: 'OK',
          data: result.data,
          error: null,
        });
      } catch (err) {
        return buildAgentToolResult(mapUnexpectedBackendError(err));
      }
    },
  );

  server.registerTool(
    'duetsub_act',
    {
      title: 'DuetSub Action',
      description:
        'Execute a policy-checked DuetSub playback, tab, or overlay action (supports dryRun precondition checks and episode staleness guards).',
      inputSchema: duetsubActInputSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (args) => {
      const parsed = parseAgentActionInput(args);
      if (!parsed.ok) {
        return buildAgentToolResult({
          ok: false,
          code: parsed.code,
          data: null,
          error: parsed.error,
        });
      }
      const action = parsed.action;

      try {
        const state = await agentBackend.getState();
        const decision = evaluateActionPolicy(action, state);
        if (!decision.allowed) {
          return buildAgentToolResult({
            ok: false,
            code: decision.code,
            data: {
              action: action.action,
              dryRun: Boolean(action.dryRun),
              allowed: false,
            },
            error: decision.reason,
          });
        }

        if (action.dryRun === true) {
          return buildAgentToolResult({
            ok: true,
            code: 'OK',
            data: {
              action: action.action,
              dryRun: true,
              allowed: true,
              executed: false,
            },
            error: null,
          });
        }

        const dispatch = toHubDispatch(action, state);
        if (dispatch.kind === 'overlay-control') {
          await agentBackend.dispatchOverlayControl(dispatch.control);
          return buildAgentToolResult({
            ok: true,
            code: 'OK',
            data: {
              action: action.action,
              dryRun: false,
              executed: true,
              control: dispatch.control,
            },
            error: null,
          });
        }

        const ack = await agentBackend.dispatchCommand(
          dispatch.command,
          dispatch.target,
        );
        if (!ack.ok) {
          return buildAgentToolResult({
            ok: false,
            code: mapCommandErrorToAgentCode(ack.error),
            data: {
              action: action.action,
              dryRun: false,
              executed: false,
              cmdId: ack.cmdId,
            },
            error: sanitizeUntrustedText(
              ack.error ?? 'Command failed.',
              MAX_TITLE_LENGTH,
            ),
          });
        }

        return buildAgentToolResult({
          ok: true,
          code: 'OK',
          data: {
            action: action.action,
            dryRun: false,
            executed: true,
            cmdId: ack.cmdId,
            ...(ack.appliedTimeMs === undefined
              ? {}
              : { appliedTimeMs: ack.appliedTimeMs }),
            ...(ack.paused === undefined ? {} : { paused: ack.paused }),
          },
          error: null,
        });
      } catch (err) {
        return buildAgentToolResult(mapUnexpectedBackendError(err));
      }
    },
  );

  return server;
}
