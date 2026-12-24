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
const schema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    topLanguage: {
      type: 'string',
      title: '首行语言',
      description: '例如 en 或 zh，留空沿用原顺序。只调整已有字幕。',
    },
    bottomLanguage: {
      type: 'string',
      title: '次行语言',
      description: '例如 zh-Hans，不会自动翻译。',
    },
    mode: { type: 'string', title: '显示字幕', enum: ['bilingual', 'top-only', 'bottom-only'] },
    dockEnabled: {
      type: 'boolean',
      title: '允许在面板内停靠视频',
      description: '打开后仍需手动停靠。',
    },
  },
};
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
    async () => ({
      content: [],
      structuredContent: OpenAISettingsReadResultSchema.parse({ schema, values: read() }),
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
