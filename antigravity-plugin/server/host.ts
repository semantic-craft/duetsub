import type { HostIntegration } from '../../companion-core/server/surfaces';
export const antigravity: HostIntegration = {
  host: 'antigravity',
  entry: (kind) => ({
    'com.google.antigravity/ui': {
      entrypoints: [
        kind === 'thread'
          ? { type: 'aux_pane', title: 'DuetSub' }
          : { type: 'global', title: 'DuetSub · 观影' },
      ],
    },
  }),
};
