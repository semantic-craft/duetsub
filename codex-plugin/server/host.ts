import {
  OpenAIUiToolMetadataSchema,
  OpenAIUiResourceMetadataSchema,
  OpenAISettingsCapabilitySchema,
  OpenAIMentionsCapabilitySchema,
} from '@openai/mcp-extensions';
import type { HostIntegration } from '../../companion-core/server/surfaces';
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
  register(server, backend) {
    const caps = {
      'openai/mentions': OpenAIMentionsCapabilitySchema.parse({
        searchTool: 'search_mentions',
        searchHint: '搜索当前双语台词',
      }),
      'openai/settings': OpenAISettingsCapabilitySchema.parse({
        readTool: 'settings.read',
        updateTool: 'settings.update',
      }),
    };
    server.server.registerCapabilities({ extensions: caps, experimental: caps });
    registerSettings(server);
    registerMentions(server, backend);
  },
};
