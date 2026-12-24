import { localize } from '../../companion-core/server/locale';
import {
  OpenAISettingsReadResultSchema,
  OpenAISettingsUpdateArgumentsSchema,
  OpenAISettingsUpdateResultSchema,
} from '@openai/mcp-extensions';
import { z } from 'zod';
import { readFileSync, writeFileSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

const language = z.string().regex(/^[a-zA-Z0-9-]{0,32}$/);
const settings = z.strictObject({
  topLanguage: language,
  bottomLanguage: language,
  mode: z.enum(['bilingual', 'top-only', 'bottom-only']),
  dockEnabled: z.boolean(),
});
const defaults = { topLanguage: '', bottomLanguage: '', mode: 'bilingual', dockEnabled: true };
const schema = (t: ReturnType<typeof localize>) => ({
  type: 'object',
  additionalProperties: false,
  properties: {
    topLanguage: {
      type: 'string',
      title: t('首行语言', '上段の言語', '위쪽 자막 언어'),
      description: t('例如 en 或 zh，留空沿用原顺序。只调整已有字幕。', '例 en、ja。空欄で元の順序を維持します。既存の字幕だけを並べ替えます。', '예시 en, ko. 비워 두면 원래 순서를 유지합니다. 기존 자막만 정렬합니다.'),
    },
    bottomLanguage: {
      type: 'string',
      title: t('次行语言', '下段の言語', '아래쪽 자막 언어'),
      description: t('例如 zh-Hans，不会自动翻译。', '例 ja。自動翻訳は行いません。', '예시 ko. 자동으로 번역하지 않습니다.'),
    },
    mode: { type: 'string', title: t('显示字幕', '字幕の表示', '자막 표시'), enum: ['bilingual', 'top-only', 'bottom-only'] },
    dockEnabled: {
      type: 'boolean',
      title: t('允许在面板内停靠视频', 'パネルへの動画の固定を許可', '패널에 동영상 고정 허용'),
      description: t('打开后仍需手动停靠。', '有効にした後、手動で固定してください。', '켠 뒤 직접 고정해 주세요.'),
    },
  },
});
export function registerSettings(
  server: McpServer,
  path = join(homedir(), '.duetsub', 'codex-preferences.json'),
) {
  function read() {
    try {
      return settings.parse(JSON.parse(readFileSync(path, 'utf8')));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return settings.parse(defaults);
      throw e;
    }
  }
  const meta = { ui: { visibility: ['app'] } };
  server.registerTool(
    'settings.read',
    { inputSchema: {}, _meta: meta, annotations: { readOnlyHint: true } },
    async (_, { _meta }) => ({
      content: [],
      structuredContent: OpenAISettingsReadResultSchema.parse({ schema: schema(localize(_meta)), values: read() }),
    }),
  );
  server.registerTool(
    'settings.update',
    { inputSchema: OpenAISettingsUpdateArgumentsSchema, _meta: meta },
    async ({ set }) => {
      const values = settings.parse({ ...read(), ...settings.partial().parse(set) });
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      const tmp = path + '.' + randomUUID();
      try {
        writeFileSync(tmp, JSON.stringify(values), { flag: 'wx', mode: 0o600 });
        renameSync(tmp, path);
      } finally {
        rmSync(tmp, { force: true });
      }
      return { content: [], structuredContent: OpenAISettingsUpdateResultSchema.parse({ values }) };
    },
  );
}
