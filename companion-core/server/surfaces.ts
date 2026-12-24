import { errors } from '../library-errors';
import { label, localize } from './locale';
import { randomUUID } from 'node:crypto';
import {
  registerAppResource,
  registerAppTool,
  RESOURCE_MIME_TYPE,
} from '@modelcontextprotocol/ext-apps/server';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { issueDesktopBootstrap } from './docking';
import {
  cite,
  readCitation,
  clearExcerpts,
  deleteExcerpt,
  querySaved,
  readExcerpt,
  previewExcerpt,
  saveExcerpt,
} from './excerpts';
import { resolveReplay } from './replay';
import type { CommandAckMessage, CompanionCommandAction } from '../../src/companion/protocol';
import type { LocalCommandTarget } from './hub';
import type { AgentRuntimeState, HubOverlayControlPayload } from './agent-domain';
export interface AgentBackend {
  getState(): Promise<AgentRuntimeState> | AgentRuntimeState;
  dispatchCommand(
    action: CompanionCommandAction,
    target?: LocalCommandTarget,
  ): Promise<CommandAckMessage>;
  dispatchOverlayControl(control: HubOverlayControlPayload): Promise<void> | void;
}

import type { PaneBootstrapPayload } from './hub';

export type DesktopHost = 'codex' | 'antigravity';
export interface HostIntegration {
  host: DesktopHost;
  entry: (surface: 'thread' | 'global') => Record<string, unknown>;
  resource?: (card: boolean) => Record<string, unknown>;
  register?: (server: McpServer, backend: AgentBackend) => void;
}
export const PANE_RESOURCE_URI = 'ui://duetsub-companion/pane.html';
const ids = z.array(z.string().min(1).max(1024)).min(1).max(50);
const recordId = z.string().uuid();
const action = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('list'),
    text: z.string().max(500).optional(),
    offset: z.number().int().nonnegative().optional(),
  }),
  z.object({ op: z.literal('get'), id: recordId, lines: ids.optional() }),
  z.object({
    op: z.enum(['save', 'preview']),
    lines: ids,
    tabId: z.number().int(),
    episodeKey: z.string(),
    content: z.number().int(),
    selection: z.number().int(),
  }),
  z.object({ op: z.literal('delete'), id: recordId, confirmed: z.literal(true) }),
  z.object({ op: z.literal('clear'), confirmed: z.literal(true) }),
  z.object({ op: z.literal('replay'), id: recordId, lines: ids.optional() }),
]);
export function supportsView(server: McpServer) {
  const caps = server.server.getClientCapabilities();
  const key = 'io.modelcontextprotocol/ui';
  return Boolean(caps?.extensions?.[key] || caps?.experimental?.[key]);
}
function failureFor(t: ReturnType<typeof localize>) {
  return (message: keyof typeof errors) => ({
    isError: true,
    content: [{ type: 'text' as const, text: t(message, errors[message][0], errors[message][1]) }],
    _meta: { duetsubError: message },
  });
}
function privateResult(value: unknown) {
  return { content: [{ type: 'text' as const, text: 'DuetSub' }], _meta: { duetsub: value } };
}

export function mountDesktop(
  server: McpServer,
  adapter: HostIntegration,
  backend: AgentBackend,
  loadHtml: (file?: string) => Promise<string>,
  bootstrap: () => Promise<PaneBootstrapPayload> | PaneBootstrapPayload,
  port: number,
) {
  // One private channel per surface and plugin process. A replay card cannot edit the library.
  const keys = new Map<string, string>();
  const domain = 'ws://127.0.0.1:' + port;
  const visibility = ['app'] as const;
  const ui = {
    prefersBorder: false,
    csp: { connectDomains: [domain, 'http://127.0.0.1:' + port] },
  };
  function resource(file: string, label: string, kind: 'thread' | 'global' | 'card') {
    const uri = kind === 'thread' ? PANE_RESOURCE_URI : 'ui://duetsub-companion/' + kind + '.html';
    const meta = {
      ui: kind === 'card' ? { prefersBorder: true } : ui,
      ...adapter.resource?.(kind === 'card'),
    };
    const key = randomUUID();
    keys.set(key, kind);
    registerAppResource(
      server,
      label,
      uri,
      { mimeType: RESOURCE_MIME_TYPE, _meta: meta },
      async () => {
        const markup = await loadHtml(file);
        const html = markup.replace(
          '<html ',
          '<html data-surface="' +
            kind +
            '" data-view="' +
            (supportsView(server) ? key : '') +
            '" ',
        );
        return { contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: html, _meta: meta }] };
      },
    );
    return uri;
  }
  for (const kind of ['thread', 'global'] as const) {
    const name = kind === 'thread' ? 'open_duetsub_pane' : 'duetsub_workspace';
    const title = kind === 'thread' ? 'DuetSub' : label('DuetSub · 观影', 'DuetSub · 視聴', 'DuetSub · 시청');
    const resourceUri = resource('pane.html', title, kind);
    registerAppTool(
      server,
      name,
      {
        title,
        description: 'Open DuetSub bilingual subtitles, playback controls and saved excerpts.',
        inputSchema: {},
        annotations: { readOnlyHint: true },
        _meta: {
          ui: { resourceUri, ...(kind === 'global' ? { visibility: [...visibility] } : {}) },
          ...adapter.entry(kind),
        },
      },
      async (_, { _meta }) => {
        const t = localize(_meta);
        try {
          const { tabList } = await bootstrap();
          return {
            content: [{ type: 'text', text: 'DuetSub · ' + tabList.tabs.length + t(' 个播放标签页', ' 件の再生タブ', '개 재생 탭') }],
            structuredContent: {
              port,
              tabCount: tabList.tabs.length,
              activeTabId: tabList.activeTabId,
            },
          };
        } catch {
          return { content: [{ type: 'text', text: t('实时连接不可用，仍可查阅本机摘录。', '接続できません。この端末の抜粋は引き続き読めます。', '실시간 연결을 사용할 수 없습니다. 이 기기에 저장한 발췌문은 볼 수 있습니다.') }] };
        }
      },
    );
  }
  registerAppTool(
    server,
    'duetsub_bootstrap',
    {
      title: 'Connect DuetSub view',
      inputSchema: { view: z.string().optional() },
      _meta: { ui: { visibility: [...visibility] } },
    },
    async ({ view }, { _meta }) => {
      const t = localize(_meta);
      const fail = failureFor(t);
      if (!supportsView(server) || !view || !keys.has(view) || keys.get(view) === 'card')
        return fail('Desktop view required');
      try {
        const payload = issueDesktopBootstrap(await bootstrap(), adapter.host);
        // The socket delivers the current state. Keep full transcripts out of tool results.
        return privateResult({ ...payload, activeSnapshot: null, activeTick: null });
      } catch {
        return fail('无法连接本机播放服务');
      }
    },
  );
  registerAppTool(
    server,
    'duetsub_library',
    {
      title: label('DuetSub 本机摘录', 'DuetSub この端末の抜粋', 'DuetSub 이 기기의 발췌문'),
      inputSchema: { view: z.string(), request: action },
      _meta: { ui: { visibility: [...visibility] } },
    },
    async ({ view, request: r }, { _meta }) => {
      const t = localize(_meta);
      const fail = failureFor(t);
      if (
        !supportsView(server) ||
        !keys.has(view) ||
        (keys.get(view) === 'card' && r.op !== 'replay')
      )
        return fail('Desktop view required');
      try {
        switch (r.op) {
          case 'list': {
            const result = await querySaved({
              mode: 'saved-search',
              text: r.text?.trim() || undefined,
              offset: r.offset,
              limit: 20,
            });
            return result.ok ? privateResult(result.data) : fail('读取失败');
          }
          case 'get': {
            const record = r.lines ? await readCitation(r.id, r.lines) : await readExcerpt(r.id);
            return record ? privateResult(record) : fail('本机没有这条摘录');
          }
          case 'delete':
            return privateResult({ removed: await deleteExcerpt(r.id) });
          case 'clear':
            return privateResult({ removed: await clearExcerpts(r.confirmed) });
          case 'preview':
          case 'save': {
            const snap = (await backend.getState()).activeSnapshot;
            if (
              !snap ||
              snap.tabId !== r.tabId ||
              snap.episodeKey !== r.episodeKey ||
              snap.generation.contentGeneration !== r.content ||
              snap.generation.selectionGeneration !== r.selection
            )
              return fail('字幕已切换，请重新选择');
            return privateResult(
              r.op === 'preview'
                ? previewExcerpt(snap, r.lines)
                : cite(await saveExcerpt(snap, r.lines)),
            );
          }
          case 'replay': {
            const snap = (await backend.getState()).activeSnapshot;
            if (keys.get(view) === 'card' && !r.lines) return fail('引用不完整');
            const cited = r.lines ? await readCitation(r.id, r.lines) : undefined;
            if (cited === null) return fail('引用已失效');
            const command = await resolveReplay(
              r.id,
              snap,
              cited?.lines.map((line) => line.id),
            );
            if (!command) return fail('请先打开原剧集并切回相同字幕。无法确认时不会跳播。');
            const { action, timeMs, ...guard } = command;
            const ack = await backend.dispatchCommand({ action, timeMs }, guard);
            return ack.ok ? privateResult({ played: true }) : fail('播放位置已变化，请重试');
          }
        }
      } catch {
        return fail(
          '操作未完成。请选择 1–50 句且小于整集，不超过 64 KiB，避免网址等私密内容，并检查本机权限。',
        );
      }
    },
  );
  if (adapter.host === 'codex') {
    const uri = resource('card.html', label('DuetSub · 回看', 'DuetSub · 再生', 'DuetSub · 다시 보기'), 'card');
    registerAppTool(
      server,
      'duetsub_card',
      {
        title: label('回看台词', 'セリフを再生', '대사 다시 보기'),
        description:
          'Show an inline replay card for a saved ID. Use the ordered opaque line values present in this message only.',
        inputSchema: { id: recordId, lines: ids },
        annotations: { readOnlyHint: true },
        _meta: { ui: { resourceUri: uri } },
      },
      async ({ id, lines }, { _meta }) => {
        const t = localize(_meta);
        const fail = failureFor(t);
        try {
          const item = await readCitation(id, lines);
          if (!item) return fail('找不到引用的本机摘录');
          return {
            content: [{ type: 'text', text: 'DuetSub · ' + item.lines.length + t(' 句', ' 行', '줄') }],
            _meta: { duetsub: item },
          };
        } catch {
          return fail('摘录不可用');
        }
      },
    );
  }
  adapter.register?.(server, backend);
}
