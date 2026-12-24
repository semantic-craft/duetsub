import { registerAppTool } from '@modelcontextprotocol/ext-apps/server';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { readCitation } from '../../companion-core/server/excerpts';
import { label, localize } from '../../companion-core/server/locale';
import { citationInput, failureFor, type RegisterResource } from '../../companion-core/server/surfaces';

export function registerCard(server: McpServer, resource: RegisterResource) {
  const resourceUri = resource(
    'card.html',
    label('DuetSub · 回看', 'DuetSub · 再生', 'DuetSub · 다시 보기'),
    'card',
  );
  registerAppTool(
    server,
    'duetsub_card',
    {
      title: label('回看台词', 'セリフを再生', '대사 다시 보기'),
      description:
        'Show an inline replay card for a saved ID. Use the ordered opaque line values present in this message only.',
      inputSchema: citationInput,
      annotations: { readOnlyHint: true },
      _meta: { ui: { resourceUri } },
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
