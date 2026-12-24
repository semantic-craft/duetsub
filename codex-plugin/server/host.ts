import { label } from '../../companion-core/server/locale';
import {
  OpenAIUiToolMetadataSchema,
  OpenAIUiResourceMetadataSchema,
  OpenAISettingsCapabilitySchema,
  OpenAIMentionsCapabilitySchema,
} from '@openai/mcp-extensions';
import type { HostIntegration } from '../../companion-core/server/surfaces';
import { registerCard } from './card';
import { registerSettings } from './settings';
import { registerMentions } from './mentions';
export const codex: HostIntegration = {
  host: 'codex',
  entry: (type) => ({ 'openai/ui': OpenAIUiToolMetadataSchema.parse({ entrypoints: [{ type }] }) }),
  resource: (card) => {
    const mode = card ? 'inline' : 'fullscreen';
    return {
      'openai/ui': OpenAIUiResourceMetadataSchema.parse({
        availableDisplayModes: [mode],
        preferredDisplayMode: mode,
        ...(card ? {} : { permissions: { loopbackNetwork: {} } }),
      }),
    };
  },
  register(server, backend, resource) {
    const caps = {
      'openai/mentions': OpenAIMentionsCapabilitySchema.parse({
        searchTool: 'search_mentions',
        searchHint: label('搜索当前双语台词', '現在の2言語字幕を検索', '현재 이중 언어 자막 검색'),
      }),
      'openai/settings': OpenAISettingsCapabilitySchema.parse({
        readTool: 'settings.read',
        updateTool: 'settings.update',
      }),
    };
    server.server.registerCapabilities({ extensions: caps, experimental: caps });
    registerCard(server, resource);
    registerSettings(server);
    registerMentions(server, backend);
  },
};
