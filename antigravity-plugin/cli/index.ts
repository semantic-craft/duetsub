import { readFile } from 'node:fs/promises';
import {
  excerptDirectory,
  isExcerptId,
  querySaved,
  type SavedQuery,
  type SavedQueryData,
} from '../../companion-core/server/excerpts';

import {
  AGENT_ACTION_NAMES,
  AGENT_SUBTITLE_DISPLAY_MODES,
  MAX_QUERY_LIMIT,
  MAX_SUBTITLE_TEXT_LENGTH,
  MAX_TITLE_LENGTH,
  MAX_WINDOW_RADIUS,
  buildAgentSnapshot,
  evaluateActionPolicy,
  mapCommandErrorToAgentCode,
  parseAgentActionInput,
  querySubtitles,
  sanitizeUntrustedText,
  toHubDispatch,
  type AgentAction,
  type AgentActionName,
  type AgentActiveTabSummary,
  type AgentErrorCode,
  type AgentHubRole,
  type AgentOverlaySummary,
  type AgentPlaybackSummary,
  type AgentRuntimeState,
  type AgentSnapshot,
  type HubOverlayControlPayload,
  type RawAgentActionInput,
  type SubtitleQuery,
  type SubtitleQueryData,
  type SubtitleSearchField,
} from '../../companion-core/server/agent-domain';
import {
  CompanionClientError,
  dispatchCompanionCommand,
  dispatchCompanionOverlayControl,
  fetchCompanionRuntimeState,
  type CompanionClientOptions,
  type CompanionCommandInput,
  type CompanionEndpointCredentials,
} from '../../companion-core/server/companion-client';
import {
  COMPANION_SESSION_FILE_VERSION,
  resolveDefaultSessionFilePath,
} from '../../companion-core/server/session-file';
import type {
  CommandAckMessage,
  SubtitleDisplayMode,
} from '../../src/companion/protocol';

export const CLI_EXIT_CODES = {
  OK: 0,
  INVALID_ARGS: 2,
  ACTION_NOT_ALLOWED: 3,
  HUB_UNREACHABLE: 4,
  RUNTIME_ERROR: 5,
} as const;

type CliQuery = SubtitleQuery | SavedQuery;
type CliErrorCode = AgentErrorCode | 'NOT_FOUND';

export interface CliEnvelope<T = unknown> {
  readonly ok: boolean;
  readonly code: CliErrorCode;
  readonly data: T | null;
  readonly error: string | null;
}

export interface CliConnectionArgs {
  readonly sessionFile?: string;
  readonly port?: number;
}

export type ParsedCliCommand =
  | { readonly kind: 'help'; readonly json: boolean }
  | ({ readonly kind: 'status'; readonly json: boolean } & CliConnectionArgs)
  | ({ readonly kind: 'snapshot'; readonly json: boolean } & CliConnectionArgs)
  | ({
      readonly kind: 'query';
      readonly json: boolean;
      readonly query: CliQuery;
    } & CliConnectionArgs)
  | ({
      readonly kind: 'act';
      readonly json: boolean;
      readonly action: AgentAction;
    } & CliConnectionArgs);

export type ParseCliArgsResult =
  | { readonly ok: true; readonly command: ParsedCliCommand }
  | {
      readonly ok: false;
      readonly code: 'INVALID_ARGS';
      readonly error: string;
      readonly json: boolean;
    };

export interface CliSessionMeta {
  readonly port: number;
  readonly pid: number;
  readonly startedAtEpochMs: number;
}

export interface CliSessionRecord {
  readonly meta: CliSessionMeta;
  readonly credentials?: CompanionEndpointCredentials;
}

export interface CliStatusData {
  readonly reachable: true;
  readonly hub: {
    readonly port: number;
    readonly role: AgentHubRole;
    readonly pid: number | null;
    readonly startedAtEpochMs: number | null;
    readonly overlayConnected: boolean | null;
    readonly trackedTabs: number;
    readonly activeTabId: number | null;
    readonly pinnedTabId: number | null;
  };
  readonly activeTab: Pick<
    AgentActiveTabSummary,
    'tabId' | 'siteId' | 'title' | 'episodeKey' | 'lineCount'
  > | null;
  readonly playback: AgentPlaybackSummary | null;
  readonly overlay: AgentOverlaySummary;
  readonly untrustedExternalData: true;
}

export interface CliCompanionClient {
  fetchState(options: CompanionClientOptions): Promise<AgentRuntimeState>;
  dispatchCommand(
    options: CompanionClientOptions,
    command: CompanionCommandInput,
  ): Promise<CommandAckMessage>;
  dispatchOverlayControl(
    options: CompanionClientOptions,
    control: HubOverlayControlPayload,
  ): Promise<void>;
  readSession?(sessionFilePath: string): Promise<CliSessionRecord>;
  readSessionMeta?(sessionFilePath: string): Promise<CliSessionMeta>;
}

export interface CliIo {
  readonly stdout?: (chunk: string) => void;
  readonly stderr?: (chunk: string) => void;
  readonly env?: NodeJS.ProcessEnv;
  readonly now?: () => number;
  readonly client?: CliCompanionClient;
}

const HELP_TEXT = `Usage: duetsub <command> [options]

Commands:
  status                    Check Companion Hub liveness, session, tabs, and overlay
  snapshot                  Read sanitized tabs, playhead, 3-cue window, and allowed actions
  query [options]           Query live subtitles or saved excerpts offline (max 50)
  act <action> [options]    Execute a policy-checked playback, tab, or overlay action

Global options:
  --json                    Emit deterministic JSON envelope { ok, code, data, error }
  --session-file <path>     Override Companion session file path
  --port <n>                Require Companion Hub session on port <n>
  -h, --help                Show this help text

Query options:
  --mode <window|search|range|saved-search|saved-get>
  --id <id>                 Local excerpt ID for saved-get
  --search <text>           Optional filter for saved-search
  --around-ms <n> --before <0..25> --after <0..25>
  --search <text> --field <top|bottom|both>
  --start-ms <n> --end-ms <n>
  --limit <1..50> --offset <n>

Act options:
  Actions: ${AGENT_ACTION_NAMES.join(', ')}
  --delta-ms <n>            Relative seek offset in ms (seek-relative)
  --time-ms <n>             Absolute seek time in ms (seek-to)
  --tab-id <n|none>         Tab ID (pin-tab, focus-tab)
  --target-tab-id <n>       Explicit target tab ID
  --dock-enabled <true|false>
  --mode <bilingual|top-only|bottom-only>
  --locked <true|false>
  --expected-episode-key <key>
  --expected-content-generation <n>
  --expected-selection-generation <n>
  --dry-run                 Evaluate policy without mutating state

Exit codes:
  0  OK
  2  INVALID_ARGS
  3  ACTION_NOT_ALLOWED
  4  HUB_UNREACHABLE
  5  Runtime/command error (NOT_FOUND, NO_ACTIVE_TAB, UNKNOWN_TAB, STALE_EPISODE, EXTENSION_DISCONNECTED, COMMAND_TIMEOUT, COMMAND_FAILED)
`;

const ACTION_ALLOWED_FLAGS: Readonly<Record<AgentActionName, ReadonlySet<string>>> = {
  'toggle-play': new Set(),
  'seek-relative': new Set(['--delta-ms']),
  'seek-to': new Set(['--time-ms']),
  'pin-tab': new Set(['--tab-id']),
  'focus-tab': new Set(['--tab-id']),
  'prompt-pip': new Set(),
  'exit-pip': new Set(),
  'overlay-show': new Set(),
  'overlay-hide': new Set(),
  'overlay-toggle': new Set(),
  'overlay-dock': new Set(['--dock-enabled']),
  'overlay-redock': new Set(),
  'overlay-mode': new Set(['--mode']),
  'overlay-lock': new Set(['--locked']),
};

const GLOBAL_VALUE_FLAGS = new Set(['--session-file', '--port']);

const QUERY_VALUE_FLAGS = new Set([
  '--mode',
  '--id',
  '--around-ms',
  '--before',
  '--after',
  '--search',
  '--field',
  '--start-ms',
  '--end-ms',
  '--limit',
  '--offset',
]);

const ACT_VALUE_FLAGS = new Set([
  '--delta-ms',
  '--time-ms',
  '--tab-id',
  '--target-tab-id',
  '--dock-enabled',
  '--mode',
  '--locked',
  '--expected-episode-key',
  '--expected-content-generation',
  '--expected-selection-generation',
]);

const ACTION_SPECIFIC_FLAGS = new Set([
  '--delta-ms',
  '--time-ms',
  '--tab-id',
  '--dock-enabled',
  '--mode',
  '--locked',
]);

const DEFAULT_CLIENT: CliCompanionClient = {
  fetchState: (options) => fetchCompanionRuntimeState(options),
  dispatchCommand: (options, command) => dispatchCompanionCommand(options, command),
  dispatchOverlayControl: (options, control) =>
    dispatchCompanionOverlayControl(options, control),
  readSession: readSessionRecord,
};

export function mapErrorCodeToExitCode(code: CliErrorCode): number {
  switch (code) {
    case 'OK':
      return CLI_EXIT_CODES.OK;
    case 'INVALID_ARGS':
      return CLI_EXIT_CODES.INVALID_ARGS;
    case 'ACTION_NOT_ALLOWED':
      return CLI_EXIT_CODES.ACTION_NOT_ALLOWED;
    case 'HUB_UNREACHABLE':
      return CLI_EXIT_CODES.HUB_UNREACHABLE;
    case 'NOT_FOUND':
    case 'NO_ACTIVE_TAB':
    case 'UNKNOWN_TAB':
    case 'STALE_EPISODE':
    case 'EXTENSION_DISCONNECTED':
    case 'COMMAND_TIMEOUT':
    case 'COMMAND_FAILED':
      return CLI_EXIT_CODES.RUNTIME_ERROR;
    default: {
      const exhaustive: never = code;
      return exhaustive;
    }
  }
}

export function parseCliArgs(argv: readonly string[]): ParseCliArgsResult {
  const { hasJson, hasHelp } = scanFlagHints(argv);
  if (hasHelp) {
    return { ok: true, command: { kind: 'help', json: hasJson } };
  }

  const seen = new Set<string>();
  const globalState: { json: boolean; sessionFile?: string; port?: number } = {
    json: false,
  };
  let subcommandIndex = 0;
  while (subcommandIndex < argv.length) {
    const token = argv[subcommandIndex]!;
    if (!token.startsWith('-')) break;
    const parsed = splitFlagToken(token);
    const globalResult = parseGlobalFlag(
      argv,
      subcommandIndex,
      parsed,
      seen,
      globalState,
    );
    if (!globalResult.matched) {
      return invalidArgs(`Unknown option: ${parsed.name}`, hasJson);
    }
    if (!globalResult.ok) {
      return invalidArgs(globalResult.error, hasJson);
    }
    subcommandIndex = globalResult.nextIndex + 1;
  }

  if (subcommandIndex >= argv.length) {
    return invalidArgs(
      'Missing subcommand. Run `duetsub --help` for usage.',
      hasJson,
    );
  }

  const subcommand = argv[subcommandIndex]!;
  const rest = argv.slice(subcommandIndex + 1);
  if (subcommand === 'help') {
    const parsed = parseSimpleCommandFlags(rest, hasJson, seen, globalState);
    if (!parsed.ok) return parsed;
    if (
      parsed.connection.sessionFile !== undefined ||
      parsed.connection.port !== undefined
    ) {
      return invalidArgs('Unexpected connection options for help.', hasJson);
    }
    return { ok: true, command: { kind: 'help', json: parsed.json } };
  }

  if (subcommand === 'status' || subcommand === 'snapshot') {
    const parsed = parseSimpleCommandFlags(rest, hasJson, seen, globalState);
    if (!parsed.ok) return parsed;
    return {
      ok: true,
      command: {
        kind: subcommand,
        json: parsed.json,
        ...parsed.connection,
      },
    };
  }

  if (subcommand === 'query') {
    return parseQueryArgs(rest, hasJson, seen, globalState);
  }

  if (subcommand === 'act') {
    return parseActArgs(rest, hasJson, seen, globalState);
  }

  return invalidArgs(`Unknown subcommand: ${subcommand}`, hasJson);
}

export async function runCli(
  argv: readonly string[],
  io: CliIo = {},
): Promise<number> {
  const writeStdout = io.stdout ?? ((chunk: string) => {
    process.stdout.write(chunk);
  });
  const writeStderr = io.stderr ?? ((chunk: string) => {
    process.stderr.write(chunk);
  });
  const env = io.env ?? process.env;
  const now = io.now ?? (() => Date.now());
  const client = io.client ?? DEFAULT_CLIENT;

  const parsed = parseCliArgs(argv);
  if (!parsed.ok) {
    return emitEnvelope(
      { ok: false, code: parsed.code, data: null, error: parsed.error },
      parsed.json,
      writeStdout,
      writeStderr,
    );
  }

  const cmd = parsed.command;
  if (cmd.kind === 'help') {
    if (cmd.json) {
      return emitEnvelope(
        { ok: true, code: 'OK', data: { usage: HELP_TEXT }, error: null },
        true,
        writeStdout,
        writeStderr,
      );
    }
    writeStdout(HELP_TEXT);
    return CLI_EXIT_CODES.OK;
  }

  try {
    if (cmd.kind === 'query') {
      const { query } = cmd;
      if (query.mode === 'saved-search' || query.mode === 'saved-get') {
        const result = await querySaved(query, excerptDirectory(env.HOME));
        return emitEnvelope<SavedQueryData>(result, cmd.json, writeStdout, writeStderr, formatSavedText);
      }
      const { clientOptions } = await resolveSession(cmd, env, client);
      const state = await client.fetchState(clientOptions);
      const result = querySubtitles(state, query, now());
      if (!result.ok) {
        return emitEnvelope(
          { ok: false, code: result.code, data: null, error: result.error },
          cmd.json,
          writeStdout,
          writeStderr,
        );
      }
      return emitEnvelope(
        { ok: true, code: 'OK', data: result.data, error: null },
        cmd.json,
        writeStdout,
        writeStderr,
        formatQueryText,
      );
    }

    const { meta: sessionMeta, clientOptions } = await resolveSession(
      cmd,
      env,
      client,
    );

    if (cmd.kind === 'status') {
      const state = await client.fetchState(clientOptions);
      const snapshot = buildAgentSnapshot(state, now());
      const data: CliStatusData = {
        reachable: true,
        hub: {
          port: snapshot.hub.port,
          role: snapshot.hub.role,
          pid: sessionMeta?.pid ?? null,
          startedAtEpochMs: sessionMeta?.startedAtEpochMs ?? null,
          overlayConnected: snapshot.hub.overlayConnected,
          trackedTabs: snapshot.hub.trackedTabs,
          activeTabId: state.tabList.activeTabId,
          pinnedTabId: state.tabList.pinnedTabId,
        },
        activeTab:
          snapshot.activeTab === null
            ? null
            : {
                tabId: snapshot.activeTab.tabId,
                siteId: snapshot.activeTab.siteId,
                title: snapshot.activeTab.title,
                episodeKey: snapshot.activeTab.episodeKey,
                lineCount: snapshot.activeTab.lineCount,
              },
        playback: snapshot.playback,
        overlay: snapshot.overlay,
        untrustedExternalData: true,
      };
      return emitEnvelope(
        { ok: true, code: 'OK', data, error: null },
        cmd.json,
        writeStdout,
        writeStderr,
        formatStatusText,
      );
    }

    if (cmd.kind === 'snapshot') {
      const state = await client.fetchState(clientOptions);
      const snapshot = buildAgentSnapshot(state, now());
      return emitEnvelope(
        { ok: true, code: 'OK', data: snapshot, error: null },
        cmd.json,
        writeStdout,
        writeStderr,
        formatSnapshotText,
      );
    }

    const action = cmd.action;
    const state = await client.fetchState(clientOptions);
    const decision = evaluateActionPolicy(action, state);
    if (!decision.allowed) {
      return emitEnvelope(
        {
          ok: false,
          code: decision.code,
          data: {
            action: action.action,
            dryRun: Boolean(action.dryRun),
            allowed: false,
          },
          error: decision.reason,
        },
        cmd.json,
        writeStdout,
        writeStderr,
      );
    }

    if (action.dryRun === true) {
      return emitEnvelope(
        {
          ok: true,
          code: 'OK',
          data: {
            action: action.action,
            dryRun: true,
            allowed: true,
            executed: false,
          },
          error: null,
        },
        cmd.json,
        writeStdout,
        writeStderr,
        formatActText,
      );
    }

    const dispatch = toHubDispatch(action, state);
    if (dispatch.kind === 'overlay-control') {
      await client.dispatchOverlayControl(clientOptions, dispatch.control);
      return emitEnvelope(
        {
          ok: true,
          code: 'OK',
          data: {
            action: action.action,
            dryRun: false,
            executed: true,
            control: dispatch.control,
          },
          error: null,
        },
        cmd.json,
        writeStdout,
        writeStderr,
        formatActText,
      );
    }

    const ack = await client.dispatchCommand(clientOptions, {
      ...dispatch.command,
      ...dispatch.target,
    });
    if (!ack.ok) {
      const code = mapCommandErrorToAgentCode(ack.error);
      return emitEnvelope(
        {
          ok: false,
          code,
          data: {
            action: action.action,
            dryRun: false,
            executed: false,
            cmdId: ack.cmdId,
          },
          error: sanitizeErrorMessage(ack.error ?? 'Command failed.'),
        },
        cmd.json,
        writeStdout,
        writeStderr,
      );
    }

    return emitEnvelope(
      {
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
      },
      cmd.json,
      writeStdout,
      writeStderr,
      formatActText,
    );
  } catch (err) {
    return emitEnvelope(
      mapUnexpectedError(err),
      cmd.json,
      writeStdout,
      writeStderr,
    );
  }
}

async function resolveSession(
  cmd: Extract<ParsedCliCommand, { readonly sessionFile?: string; readonly port?: number }>,
  env: NodeJS.ProcessEnv,
  client: CliCompanionClient,
): Promise<{
  readonly meta: CliSessionMeta | null;
  readonly clientOptions: CompanionClientOptions;
}> {
  if (client.readSession !== undefined) {
    const filePath =
      cmd.sessionFile !== undefined
        ? cmd.sessionFile
        : resolveDefaultSessionFilePath(env);
    if (filePath === null || filePath.trim().length === 0) {
      throw new CompanionClientError(
        'HUB_UNREACHABLE',
        'No Companion session file path is configured.',
      );
    }
    const record = await client.readSession(filePath);
    if (cmd.port !== undefined && record.meta.port !== cmd.port) {
      throw new CompanionClientError(
        'HUB_UNREACHABLE',
        `Companion Hub session is on port ${record.meta.port}, not requested port ${cmd.port}.`,
      );
    }
    const clientOptions: CompanionClientOptions =
      record.credentials !== undefined
        ? { credentials: record.credentials, env, role: 'follower' }
        : { sessionFilePath: filePath, env, role: 'follower' };
    return { meta: record.meta, clientOptions };
  }

  let meta: CliSessionMeta | null = null;
  if (
    client.readSessionMeta !== undefined &&
    (cmd.kind === 'status' || cmd.port !== undefined)
  ) {
    const filePath =
      cmd.sessionFile !== undefined
        ? cmd.sessionFile
        : resolveDefaultSessionFilePath(env);
    if (filePath === null || filePath.trim().length === 0) {
      throw new CompanionClientError(
        'HUB_UNREACHABLE',
        'No Companion session file path is configured.',
      );
    }
    meta = await client.readSessionMeta(filePath);
    if (cmd.port !== undefined && meta.port !== cmd.port) {
      throw new CompanionClientError(
        'HUB_UNREACHABLE',
        `Companion Hub session is on port ${meta.port}, not requested port ${cmd.port}.`,
      );
    }
  }

  return {
    meta,
    clientOptions: {
      ...(cmd.sessionFile === undefined ? {} : { sessionFilePath: cmd.sessionFile }),
      env,
      role: 'follower',
    },
  };
}

async function readSessionRecord(
  filePath: string,
): Promise<CliSessionRecord> {
  let rawParsed: unknown;
  try {
    rawParsed = JSON.parse(await readFile(filePath, 'utf8'));
  } catch {
    throw new CompanionClientError(
      'HUB_UNREACHABLE',
      'Companion session file is missing or unreadable.',
    );
  }

  if (
    !isRecord(rawParsed) ||
    rawParsed.version !== COMPANION_SESSION_FILE_VERSION ||
    rawParsed.host !== '127.0.0.1' ||
    typeof rawParsed.port !== 'number' ||
    !Number.isSafeInteger(rawParsed.port) ||
    rawParsed.port < 1 ||
    rawParsed.port > 65_535 ||
    typeof rawParsed.pid !== 'number' ||
    !Number.isSafeInteger(rawParsed.pid) ||
    rawParsed.pid <= 0 ||
    typeof rawParsed.startedAtEpochMs !== 'number' ||
    !Number.isFinite(rawParsed.startedAtEpochMs) ||
    typeof rawParsed.wsUrl !== 'string' ||
    typeof rawParsed.sessionToken !== 'string' ||
    rawParsed.sessionToken.trim().length === 0
  ) {
    throw new CompanionClientError(
      'HUB_UNREACHABLE',
      'Companion session file failed validation.',
    );
  }

  return {
    meta: {
      port: rawParsed.port,
      pid: rawParsed.pid,
      startedAtEpochMs: rawParsed.startedAtEpochMs,
    },
    credentials: {
      port: rawParsed.port,
      wsUrl: rawParsed.wsUrl,
      sessionToken: rawParsed.sessionToken,
    },
  };
}

function scanFlagHints(argv: readonly string[]): {
  readonly hasJson: boolean;
  readonly hasHelp: boolean;
} {
  let hasJson = false;
  let hasHelp = false;
  let subcommand: string | undefined;
  let expectingActName = false;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]!;
    if (token === '--') break;

    if (!token.startsWith('-')) {
      if (subcommand === undefined) {
        subcommand = token;
        expectingActName = token === 'act';
      } else if (expectingActName) {
        expectingActName = false;
      }
      continue;
    }

    const parsed = splitFlagToken(token);
    if (
      parsed.inlineValue === undefined &&
      (parsed.name === '--help' || parsed.name === '-h')
    ) {
      hasHelp = true;
      continue;
    }
    if (parsed.name === '--json') {
      hasJson =
        parsed.inlineValue === undefined || parsed.inlineValue === 'true';
      continue;
    }

    const takesValue =
      GLOBAL_VALUE_FLAGS.has(parsed.name) ||
      (subcommand === 'query' && QUERY_VALUE_FLAGS.has(parsed.name)) ||
      (subcommand === 'act' && ACT_VALUE_FLAGS.has(parsed.name));
    if (takesValue && parsed.inlineValue === undefined) {
      i += 1;
    }
  }

  return { hasJson, hasHelp };
}

interface ParsedFlagToken {
  readonly name: string;
  readonly inlineValue?: string;
}

function splitFlagToken(token: string): ParsedFlagToken {
  const eqIndex = token.indexOf('=');
  if (eqIndex === -1) {
    return { name: token };
  }
  return {
    name: token.slice(0, eqIndex),
    inlineValue: token.slice(eqIndex + 1),
  };
}

function readFlagValue(
  tokens: readonly string[],
  index: number,
  parsed: ParsedFlagToken,
): { readonly ok: true; readonly value: string; readonly nextIndex: number } | { readonly ok: false; readonly error: string } {
  if (parsed.inlineValue !== undefined) {
    return { ok: true, value: parsed.inlineValue, nextIndex: index };
  }
  if (index + 1 >= tokens.length) {
    return { ok: false, error: `Missing value for ${parsed.name}.` };
  }
  return { ok: true, value: tokens[index + 1]!, nextIndex: index + 1 };
}

function parseGlobalFlag(
  tokens: readonly string[],
  index: number,
  parsed: ParsedFlagToken,
  seen: Set<string>,
  state: { json: boolean; sessionFile?: string; port?: number },
):
  | { readonly matched: false }
  | { readonly matched: true; readonly ok: true; readonly nextIndex: number }
  | { readonly matched: true; readonly ok: false; readonly error: string } {
  if (parsed.name === '--json') {
    if (seen.has('--json')) {
      return { matched: true, ok: false, error: 'Duplicate flag: --json.' };
    }
    seen.add('--json');
    if (parsed.inlineValue === undefined) {
      state.json = true;
      return { matched: true, ok: true, nextIndex: index };
    }
    const boolVal = parseStrictBoolean(parsed.inlineValue);
    if (boolVal === undefined) {
      return {
        matched: true,
        ok: false,
        error: '--json must be true or false when given a value.',
      };
    }
    state.json = boolVal;
    return { matched: true, ok: true, nextIndex: index };
  }

  if (parsed.name === '--session-file') {
    if (seen.has('--session-file')) {
      return {
        matched: true,
        ok: false,
        error: 'Duplicate flag: --session-file.',
      };
    }
    seen.add('--session-file');
    const val = readFlagValue(tokens, index, parsed);
    if (!val.ok) return { matched: true, ok: false, error: val.error };
    if (val.value.trim().length === 0) {
      return {
        matched: true,
        ok: false,
        error: '--session-file must be a non-empty path.',
      };
    }
    state.sessionFile = val.value;
    return { matched: true, ok: true, nextIndex: val.nextIndex };
  }

  if (parsed.name === '--port') {
    if (seen.has('--port')) {
      return { matched: true, ok: false, error: 'Duplicate flag: --port.' };
    }
    seen.add('--port');
    const val = readFlagValue(tokens, index, parsed);
    if (!val.ok) return { matched: true, ok: false, error: val.error };
    const port = parseStrictInt(val.value, 1, 65_535);
    if (port === undefined) {
      return {
        matched: true,
        ok: false,
        error: '--port must be an integer between 1 and 65535.',
      };
    }
    state.port = port;
    return { matched: true, ok: true, nextIndex: val.nextIndex };
  }

  return { matched: false };
}

function parseSimpleCommandFlags(
  tokens: readonly string[],
  hasJson: boolean,
  seen: Set<string>,
  globalState: { json: boolean; sessionFile?: string; port?: number },
):
  | {
      readonly ok: true;
      readonly json: boolean;
      readonly connection: CliConnectionArgs;
    }
  | {
      readonly ok: false;
      readonly code: 'INVALID_ARGS';
      readonly error: string;
      readonly json: boolean;
    } {
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    if (!token.startsWith('-')) {
      return invalidArgs(`Unexpected argument: ${token}`, hasJson);
    }
    const parsed = splitFlagToken(token);
    const globalResult = parseGlobalFlag(tokens, i, parsed, seen, globalState);
    if (!globalResult.matched) {
      return invalidArgs(`Unknown option: ${parsed.name}`, hasJson);
    }
    if (!globalResult.ok) {
      return invalidArgs(globalResult.error, hasJson);
    }
    i = globalResult.nextIndex;
  }

  return {
    ok: true,
    json: globalState.json,
    connection: {
      ...(globalState.sessionFile === undefined
        ? {}
        : { sessionFile: globalState.sessionFile }),
      ...(globalState.port === undefined ? {} : { port: globalState.port }),
    },
  };
}

function parseQueryArgs(
  tokens: readonly string[],
  hasJson: boolean,
  seen: Set<string>,
  globalState: { json: boolean; sessionFile?: string; port?: number },
): ParseCliArgsResult {
  let explicitMode: CliQuery['mode'] | undefined;
  let id: string | undefined;
  let aroundMs: number | undefined;
  let before: number | undefined;
  let after: number | undefined;
  let searchText: string | undefined;
  let field: SubtitleSearchField | undefined;
  let startMs: number | undefined;
  let endMs: number | undefined;
  let limit: number | undefined;
  let offset: number | undefined;

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    if (!token.startsWith('-')) {
      return invalidArgs(`Unexpected argument for query: ${token}`, hasJson);
    }
    const parsed = splitFlagToken(token);
    const globalResult = parseGlobalFlag(tokens, i, parsed, seen, globalState);
    if (globalResult.matched) {
      if (!globalResult.ok) return invalidArgs(globalResult.error, hasJson);
      i = globalResult.nextIndex;
      continue;
    }

    if (!QUERY_VALUE_FLAGS.has(parsed.name)) {
      return invalidArgs(`Unknown option for query: ${parsed.name}`, hasJson);
    }

    if (seen.has(parsed.name)) {
      return invalidArgs(`Duplicate flag: ${parsed.name}.`, hasJson);
    }
    seen.add(parsed.name);

    const val = readFlagValue(tokens, i, parsed);
    if (!val.ok) return invalidArgs(val.error, hasJson);
    i = val.nextIndex;

    switch (parsed.name) {
      case '--mode': {
        if (
          val.value !== 'window' &&
          val.value !== 'search' &&
          val.value !== 'range' &&
          val.value !== 'saved-search' &&
          val.value !== 'saved-get'
        ) {
          return invalidArgs(
            "--mode must be 'window', 'search', 'range', 'saved-search', or 'saved-get'.",
            hasJson,
          );
        }
        explicitMode = val.value;
        break;
      }
      case '--id': {
        if (!isExcerptId(val.value)) return invalidArgs('Invalid local excerpt ID.', hasJson);
        id = val.value;
        break;
      }
      case '--around-ms': {
        const num = parseFiniteNumber(val.value);
        if (num === undefined || num < 0) {
          return invalidArgs(
            '--around-ms must be a non-negative finite number.',
            hasJson,
          );
        }
        aroundMs = num;
        break;
      }
      case '--before': {
        const num = parseStrictInt(val.value, 0, MAX_WINDOW_RADIUS);
        if (num === undefined) {
          return invalidArgs(
            `--before must be an integer between 0 and ${MAX_WINDOW_RADIUS}.`,
            hasJson,
          );
        }
        before = num;
        break;
      }
      case '--after': {
        const num = parseStrictInt(val.value, 0, MAX_WINDOW_RADIUS);
        if (num === undefined) {
          return invalidArgs(
            `--after must be an integer between 0 and ${MAX_WINDOW_RADIUS}.`,
            hasJson,
          );
        }
        after = num;
        break;
      }
      case '--search': {
        if (sanitizeUntrustedText(val.value, MAX_SUBTITLE_TEXT_LENGTH).length === 0) {
          return invalidArgs('--search must be a non-empty string.', hasJson);
        }
        searchText = val.value;
        break;
      }
      case '--field': {
        if (
          val.value !== 'top' &&
          val.value !== 'bottom' &&
          val.value !== 'both'
        ) {
          return invalidArgs(
            "--field must be 'top', 'bottom', or 'both'.",
            hasJson,
          );
        }
        field = val.value;
        break;
      }
      case '--start-ms': {
        const num = parseFiniteNumber(val.value);
        if (num === undefined || num < 0) {
          return invalidArgs(
            '--start-ms must be a non-negative finite number.',
            hasJson,
          );
        }
        startMs = num;
        break;
      }
      case '--end-ms': {
        const num = parseFiniteNumber(val.value);
        if (num === undefined || num < 0) {
          return invalidArgs(
            '--end-ms must be a non-negative finite number.',
            hasJson,
          );
        }
        endMs = num;
        break;
      }
      case '--limit': {
        const num = parseStrictInt(val.value, 1, MAX_QUERY_LIMIT);
        if (num === undefined) {
          return invalidArgs(
            `--limit must be an integer between 1 and ${MAX_QUERY_LIMIT}.`,
            hasJson,
          );
        }
        limit = num;
        break;
      }
      case '--offset': {
        const num = parseStrictInt(val.value, 0, Number.MAX_SAFE_INTEGER);
        if (num === undefined) {
          return invalidArgs('--offset must be a non-negative integer.', hasJson);
        }
        offset = num;
        break;
      }
      default:
        return invalidArgs(`Unknown option for query: ${parsed.name}`, hasJson);
    }
  }

  const hasWindowFlags =
    aroundMs !== undefined || before !== undefined || after !== undefined;
  const hasSearchFlags = searchText !== undefined || field !== undefined;
  const hasRangeFlags = startMs !== undefined || endMs !== undefined;

  let mode: CliQuery['mode'];
  if (explicitMode !== undefined) {
    mode = explicitMode;
  } else if (searchText !== undefined && hasRangeFlags) {
    return invalidArgs(
      'Cannot combine --search with --start-ms/--end-ms.',
      hasJson,
    );
  } else if (searchText !== undefined) {
    mode = 'search';
  } else if (hasRangeFlags) {
    mode = 'range';
  } else {
    mode = 'window';
  }

  if (id !== undefined && mode !== 'saved-get') {
    return invalidArgs('--id requires saved-get mode.', hasJson);
  }
  let query: CliQuery;
  if (mode === 'saved-search' || mode === 'saved-get') {
    if (hasWindowFlags || hasRangeFlags || field !== undefined) {
      return invalidArgs('Saved queries do not accept live subtitle flags.', hasJson);
    }
    const page = {
      ...(limit === undefined ? {} : { limit }),
      ...(offset === undefined ? {} : { offset }),
    };
    if (mode === 'saved-get') {
      if (!id || hasSearchFlags) return invalidArgs('saved-get requires only --id and pagination.', hasJson);
      query = { mode, id, ...page };
    } else {
      query = { mode, ...(searchText === undefined ? {} : { text: searchText }), ...page };
    }
  } else if (mode === 'window') {
    if (hasSearchFlags || hasRangeFlags) {
      return invalidArgs(
        'window mode does not accept --search, --field, --start-ms, or --end-ms.',
        hasJson,
      );
    }
    query = {
      mode: 'window',
      ...(aroundMs === undefined ? {} : { aroundMs }),
      ...(before === undefined ? {} : { before }),
      ...(after === undefined ? {} : { after }),
      ...(limit === undefined ? {} : { limit }),
      ...(offset === undefined ? {} : { offset }),
    };
  } else if (mode === 'search') {
    if (hasWindowFlags || hasRangeFlags) {
      return invalidArgs(
        'search mode does not accept window or range flags.',
        hasJson,
      );
    }
    if (searchText === undefined) {
      return invalidArgs('search mode requires --search <text>.', hasJson);
    }
    query = {
      mode: 'search',
      text: searchText,
      ...(field === undefined ? {} : { field }),
      ...(limit === undefined ? {} : { limit }),
      ...(offset === undefined ? {} : { offset }),
    };
  } else {
    if (hasWindowFlags || hasSearchFlags) {
      return invalidArgs(
        'range mode does not accept window or search flags.',
        hasJson,
      );
    }
    if (startMs === undefined || endMs === undefined) {
      return invalidArgs(
        'range mode requires both --start-ms and --end-ms.',
        hasJson,
      );
    }
    if (startMs > endMs) {
      return invalidArgs('--start-ms must be <= --end-ms.', hasJson);
    }
    query = {
      mode: 'range',
      startMs,
      endMs,
      ...(limit === undefined ? {} : { limit }),
      ...(offset === undefined ? {} : { offset }),
    };
  }

  return {
    ok: true,
    command: {
      kind: 'query',
      json: globalState.json,
      query,
      ...(globalState.sessionFile === undefined
        ? {}
        : { sessionFile: globalState.sessionFile }),
      ...(globalState.port === undefined ? {} : { port: globalState.port }),
    },
  };
}

function parseActArgs(
  tokens: readonly string[],
  hasJson: boolean,
  seen: Set<string>,
  globalState: { json: boolean; sessionFile?: string; port?: number },
): ParseCliArgsResult {
  if (tokens.length === 0) {
    return invalidArgs(
      `act requires an action name (${AGENT_ACTION_NAMES.join(', ')}).`,
      hasJson,
    );
  }

  const rawAction = tokens[0]!;
  if (!isAgentActionName(rawAction)) {
    return invalidArgs(
      `Unknown action: ${rawAction}. Expected one of: ${AGENT_ACTION_NAMES.join(', ')}.`,
      hasJson,
    );
  }

  const allowedSpecificFlags = ACTION_ALLOWED_FLAGS[rawAction];
  let deltaMs: number | undefined;
  let timeMs: number | undefined;
  let tabId: number | null | undefined;
  let targetTabId: number | undefined;
  let dockEnabled: boolean | undefined;
  let displayMode: SubtitleDisplayMode | undefined;
  let locked: boolean | undefined;
  let expectedEpisodeKey: string | undefined;
  let expectedContentGeneration: number | undefined;
  let expectedSelectionGeneration: number | undefined;
  let dryRun: boolean | undefined;

  for (let i = 1; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    if (!token.startsWith('-')) {
      return invalidArgs(`Unexpected argument for act: ${token}`, hasJson);
    }
    const parsed = splitFlagToken(token);
    const globalResult = parseGlobalFlag(tokens, i, parsed, seen, globalState);
    if (globalResult.matched) {
      if (!globalResult.ok) return invalidArgs(globalResult.error, hasJson);
      i = globalResult.nextIndex;
      continue;
    }

    if (parsed.name === '--dry-run') {
      if (seen.has('--dry-run')) {
        return invalidArgs('Duplicate flag: --dry-run.', hasJson);
      }
      seen.add('--dry-run');
      if (parsed.inlineValue === undefined) {
        dryRun = true;
      } else {
        const boolVal = parseStrictBoolean(parsed.inlineValue);
        if (boolVal === undefined) {
          return invalidArgs(
            '--dry-run must be true or false when given a value.',
            hasJson,
          );
        }
        dryRun = boolVal;
      }
      continue;
    }

    if (!ACT_VALUE_FLAGS.has(parsed.name)) {
      return invalidArgs(`Unknown option for act: ${parsed.name}`, hasJson);
    }

    if (seen.has(parsed.name)) {
      return invalidArgs(`Duplicate flag: ${parsed.name}.`, hasJson);
    }
    seen.add(parsed.name);

    if (
      ACTION_SPECIFIC_FLAGS.has(parsed.name) &&
      !allowedSpecificFlags.has(parsed.name)
    ) {
      return invalidArgs(
        `${parsed.name} is not valid for action ${rawAction}.`,
        hasJson,
      );
    }

    const val = readFlagValue(tokens, i, parsed);
    if (!val.ok) return invalidArgs(val.error, hasJson);
    i = val.nextIndex;

    switch (parsed.name) {
      case '--delta-ms': {
        const num = parseFiniteNumber(val.value);
        if (num === undefined) {
          return invalidArgs('--delta-ms must be a finite number.', hasJson);
        }
        deltaMs = num;
        break;
      }
      case '--time-ms': {
        const num = parseFiniteNumber(val.value);
        if (num === undefined || num < 0) {
          return invalidArgs(
            '--time-ms must be a finite non-negative number.',
            hasJson,
          );
        }
        timeMs = num;
        break;
      }
      case '--tab-id': {
        if (val.value === 'none') {
          tabId = null;
        } else {
          const num = parseStrictInt(val.value, 0, Number.MAX_SAFE_INTEGER);
          if (num === undefined) {
            return invalidArgs(
              '--tab-id must be a non-negative integer or none.',
              hasJson,
            );
          }
          tabId = num;
        }
        break;
      }
      case '--target-tab-id': {
        const num = parseStrictInt(val.value, 0, Number.MAX_SAFE_INTEGER);
        if (num === undefined) {
          return invalidArgs(
            '--target-tab-id must be a non-negative integer.',
            hasJson,
          );
        }
        targetTabId = num;
        break;
      }
      case '--dock-enabled': {
        const boolVal = parseStrictBoolean(val.value);
        if (boolVal === undefined) {
          return invalidArgs('--dock-enabled must be true or false.', hasJson);
        }
        dockEnabled = boolVal;
        break;
      }
      case '--mode': {
        if (!isSubtitleDisplayMode(val.value)) {
          return invalidArgs(
            "--mode must be 'bilingual', 'top-only', or 'bottom-only'.",
            hasJson,
          );
        }
        displayMode = val.value;
        break;
      }
      case '--locked': {
        const boolVal = parseStrictBoolean(val.value);
        if (boolVal === undefined) {
          return invalidArgs('--locked must be true or false.', hasJson);
        }
        locked = boolVal;
        break;
      }
      case '--expected-episode-key': {
        if (val.value.trim().length === 0) {
          return invalidArgs(
            '--expected-episode-key must be a non-empty string.',
            hasJson,
          );
        }
        expectedEpisodeKey = val.value;
        break;
      }
      case '--expected-selection-generation':
      case '--expected-content-generation': {
        const num = parseStrictInt(val.value, 0, Number.MAX_SAFE_INTEGER);
        if (num === undefined) {
          return invalidArgs(
            parsed.name + ' must be a non-negative integer.',
            hasJson,
          );
        }
        if (parsed.name === '--expected-content-generation') expectedContentGeneration = num;
        else expectedSelectionGeneration = num;
        break;
      }
      default:
        return invalidArgs(`Unknown option for act: ${parsed.name}`, hasJson);
    }
  }

  const rawInput: RawAgentActionInput = {
    action: rawAction,
    ...(deltaMs === undefined ? {} : { deltaMs }),
    ...(timeMs === undefined ? {} : { timeMs }),
    ...(tabId === undefined ? {} : { tabId }),
    ...(targetTabId === undefined ? {} : { targetTabId }),
    ...(dockEnabled === undefined ? {} : { dockEnabled }),
    ...(displayMode === undefined ? {} : { displayMode }),
    ...(locked === undefined ? {} : { locked }),
    ...(expectedEpisodeKey === undefined ? {} : { expectedEpisodeKey }),
    ...(expectedContentGeneration === undefined
      ? {}
      : { expectedContentGeneration }),
    ...(expectedSelectionGeneration === undefined ? {} : { expectedSelectionGeneration }),
    ...(dryRun === undefined ? {} : { dryRun }),
  };

  const actionResult = parseAgentActionInput(rawInput);
  if (!actionResult.ok) {
    return invalidArgs(actionResult.error, hasJson);
  }

  return {
    ok: true,
    command: {
      kind: 'act',
      json: globalState.json,
      action: actionResult.action,
      ...(globalState.sessionFile === undefined
        ? {}
        : { sessionFile: globalState.sessionFile }),
      ...(globalState.port === undefined ? {} : { port: globalState.port }),
    },
  };
}

function emitEnvelope<T>(
  envelope: CliEnvelope<T>,
  json: boolean,
  writeStdout: (chunk: string) => void,
  writeStderr: (chunk: string) => void,
  formatHuman?: (data: T) => string,
): number {
  if (json) {
    writeStdout(`${JSON.stringify(envelope)}\n`);
    return mapErrorCodeToExitCode(envelope.code);
  }

  if (envelope.ok && envelope.data !== null) {
    const rendered = formatHuman
      ? formatHuman(envelope.data)
      : JSON.stringify(envelope.data);
    writeStdout(`${rendered}\n`);
    return CLI_EXIT_CODES.OK;
  }

  writeStderr(`[${envelope.code}] ${envelope.error ?? 'Request failed.'}\n`);
  return mapErrorCodeToExitCode(envelope.code);
}

function formatStatusText(data: CliStatusData): string {
  const lines = [
    `Hub: 127.0.0.1:${data.hub.port} (role=${data.hub.role}, pid=${data.hub.pid ?? 'unknown'}, tabs=${data.hub.trackedTabs})`,
  ];
  if (data.activeTab !== null) {
    const playback =
      data.playback === null
        ? 'no tick'
        : `${Math.round(data.playback.timeMs)}ms (${data.playback.paused ? 'paused' : 'playing'})`;
    lines.push(
      `Active tab: #${data.activeTab.tabId} [${data.activeTab.siteId}] ${data.activeTab.title} (${data.activeTab.lineCount} lines, ${playback})`,
    );
  } else {
    lines.push('Active tab: none');
  }
  lines.push(
    `Overlay: visible=${data.overlay.visible ?? 'unknown'}, mode=${data.overlay.displayMode ?? 'unknown'}, dock=${data.overlay.dockStatus ?? 'unknown'}, locked=${data.overlay.locked ?? 'unknown'}`,
  );
  return lines.join('\n');
}

function formatSnapshotText(data: AgentSnapshot): string {
  const lines = [
    `Hub: 127.0.0.1:${data.hub.port} (role=${data.hub.role}, tabs=${data.hub.trackedTabs})`,
  ];
  if (data.activeTab !== null) {
    const playback =
      data.playback === null
        ? 'no tick'
        : `${Math.round(data.playback.timeMs)}ms (${data.playback.paused ? 'paused' : 'playing'}, pip=${data.playback.pip.active})`;
    lines.push(
      `Active tab: #${data.activeTab.tabId} [${data.activeTab.siteId}] ${data.activeTab.title} (${data.activeTab.lineCount} lines, ${playback})`,
    );
  } else {
    lines.push('Active tab: none');
  }
  if (data.activeCueWindow?.current) {
    const cue = data.activeCueWindow.current;
    lines.push(`Cue #${cue.index} (${cue.startMs}-${cue.endMs}ms): ${cue.topText} | ${cue.bottomText}`);
  }
  lines.push(`Actions: ${data.availableActions.join(', ')}`);
  return lines.join('\n');
}

function formatQueryText(data: SubtitleQueryData): string {
  const lines = [
    `Query (${data.mode}): ${data.items.length}/${data.matchedCount} matched (total=${data.totalLines}, offset=${data.offset}, limit=${data.limit})`,
  ];
  for (const cue of data.items) {
    lines.push(
      `[${cue.index}] ${cue.startMs}-${cue.endMs}ms: ${cue.topText} | ${cue.bottomText}`,
    );
  }
  return lines.join('\n');
}

function formatSavedText(data: SavedQueryData): string {
  const lines = [`Saved excerpts (${data.mode}, offset=${data.offset}, matched=${data.matchedCount})`];
  const format = (cue: { startMs: number; endMs: number; topText: string; bottomText: string }) =>
    `${cue.startMs}-${cue.endMs}ms: ${cue.topText} | ${cue.bottomText}`;
  if (data.mode === 'saved-search') {
    for (const item of data.items) lines.push(`${item.id} [${item.siteId}] ${item.title} ${format(item.preview)}`);
  } else {
    lines.push(`${data.id} [${data.siteId}] ${data.title} (${data.topLang}, ${data.bottomLang})`);
    lines.push(...data.items.map(format));
  }
  return lines.join('\n');
}

function formatActText(data: Record<string, unknown>): string {
  const action = String(data.action ?? 'unknown');
  if (data.dryRun === true) {
    return `${action}: allowed (dry-run)`;
  }
  const details: string[] = [];
  if (typeof data.appliedTimeMs === 'number') {
    details.push(`timeMs=${data.appliedTimeMs}`);
  }
  if (typeof data.paused === 'boolean') {
    details.push(`paused=${data.paused}`);
  }
  if (isRecord(data.control)) {
    details.push(JSON.stringify(data.control));
  }
  return details.length > 0 ? `${action}: ok (${details.join(', ')})` : `${action}: ok`;
}

function mapUnexpectedError(err: unknown): CliEnvelope<null> {
  if (err instanceof CompanionClientError) {
    return {
      ok: false,
      code: err.code,
      data: null,
      error: sanitizeErrorMessage(err.message),
    };
  }
  return {
    ok: false,
    code: 'HUB_UNREACHABLE',
    data: null,
    error: 'Companion Hub request failed.',
  };
}

function sanitizeErrorMessage(message: string): string {
  const redacted = message
    .replace(/wss?:\/\/[^\s'"`,}]+/giu, '[redacted-url]')
    .replace(
      /["']?\b(?:sessionToken|apiKey|wsUrl|token)\b["']?\s*[:=]\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s&,;'"}\]]+)/giu,
      '[redacted]',
    );
  return sanitizeUntrustedText(redacted, MAX_TITLE_LENGTH);
}

function invalidArgs(
  error: string,
  json: boolean,
): {
  readonly ok: false;
  readonly code: 'INVALID_ARGS';
  readonly error: string;
  readonly json: boolean;
} {
  return { ok: false, code: 'INVALID_ARGS', error, json };
}

function parseFiniteNumber(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/u.test(trimmed)) {
    return undefined;
  }
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : undefined;
}

function parseStrictInt(raw: string, min: number, max: number): number | undefined {
  const trimmed = raw.trim();
  if (!/^[+-]?\d+$/u.test(trimmed)) {
    return undefined;
  }
  const num = Number(trimmed);
  if (!Number.isSafeInteger(num) || num < min || num > max) {
    return undefined;
  }
  return num;
}

function parseStrictBoolean(raw: string): boolean | undefined {
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  return undefined;
}

function isAgentActionName(value: string): value is AgentActionName {
  return (AGENT_ACTION_NAMES as readonly string[]).includes(value);
}

function isSubtitleDisplayMode(value: string): value is SubtitleDisplayMode {
  return (AGENT_SUBTITLE_DISPLAY_MODES as readonly string[]).includes(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isDirectExecution(): boolean {
  return (
    typeof require === 'function' &&
    typeof module !== 'undefined' &&
    require.main === module
  );
}

if (isDirectExecution()) {
  void runCli(process.argv.slice(2)).then((exitCode) => {
    process.exitCode = exitCode;
  });
}
