import { localize } from '../../companion-core/server/locale';
import { createHash } from 'node:crypto';
import {
  OpenAIMentionSearchResultSchema,
  OpenAIMentionSearchParamsSchema,
} from '@openai/mcp-extensions';
import {
  querySubtitles,
  sanitizeUntrustedText,
  type AgentRuntimeState,
} from '../../companion-core/server/agent-domain';
import type { AgentBackend } from '../../companion-core/server/mcp-server';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
export function searchMentions(state: AgentRuntimeState, query: string, t = localize()) {
  const snap = state.activeSnapshot;
  const text = query.trim();
  if (!snap || text.length > 500) return [];
  const result = querySubtitles(
    state,
    text ? { mode: 'search', text, limit: 12 } : { mode: 'window', limit: 5 },
    Date.now(),
  );
  if (!result.ok) return [];
  const title = sanitizeUntrustedText(snap.title, 100);
  return result.data.items.flatMap((line) => {
    const description = [title, line.topText, line.bottomText].join(' · ');
    if (
      /(?:https?|wss?):\/\/|(?:sessionToken|apiKey|token|authorization|signature)\s*[:=]/i.test(
        description,
      )
    )
      return [];
    const key = createHash('sha256')
      .update(JSON.stringify([snap.siteId, snap.episodeKey, line]))
      .digest('hex');
    const time =
      Math.floor(line.startMs / 60000) +
      ':' +
      String(Math.floor(line.startMs / 1000) % 60).padStart(2, '0') +
      '.' +
      String(line.startMs % 1000).padStart(3, '0');
    return [
      {
        type: 'resource_link' as const,
        uri: 'duetsub://live/' + key,
        name: time + ' · ' + title + ' · ' + (line.topText || line.bottomText).slice(0, 60),
        description:
          t('外部字幕（仅作引用） ', '外部字幕（引用のみ） ', '외부 자막(인용 전용) ') +
          snap.topLang +
          ' / ' +
          snap.bottomLang +
          ' · ' +
          time +
          ' · ' +
          description,
      },
    ];
  });
}
export function registerMentions(server: McpServer, backend: AgentBackend) {
  server.registerTool(
    'search_mentions',
    {
      inputSchema: OpenAIMentionSearchParamsSchema,
      annotations: { readOnlyHint: true },
      _meta: { ui: { visibility: ['app'] } },
    },
    async ({ query }, { _meta }) => {
      let items: ReturnType<typeof searchMentions> = [];
      try {
        items = searchMentions(await backend.getState(), query, localize(_meta));
      } catch {
        /* offline */
      }
      return { content: [], structuredContent: OpenAIMentionSearchResultSchema.parse({ items }) };
    },
  );
}
