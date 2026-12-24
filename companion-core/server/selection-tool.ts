import { randomUUID } from 'node:crypto';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { PaneBootstrapPayload } from './hub';
import type { DesktopHost } from '../../src/companion/protocol';
import { requestSelection } from './selection-router';
import type { SelectionReply } from '../selection-protocol';

const input = {
  op: z.enum(['read', 'append', 'replace', 'remove', 'preview']),
  ref: z.string().uuid().optional().describe('Reuse the ref returned to this conversation by open_duetsub_pane or read.'),
  version: z.number().int().nonnegative().optional().describe('Latest selection version from read, required except for read.'),
  indices: z.array(z.number().int().nonnegative()).min(1).max(50).optional()
    .describe('Zero-based cue indices from duetsub_query. Only for append, replace and remove.'),
};

// One map per MCP stream. Never accept a routing identifier from the model.
export function mountSelectionTool(
  server: McpServer,
  host: DesktopHost,
  bootstrap: () => Promise<PaneBootstrapPayload> | PaneBootstrapPayload,
) {
  const refs = new Map<string, { binding: string; proof?: string; fresh: boolean; observed?: number }>();
  function issue(proof?: string) {
    const ref = randomUUID();
    if (refs.size >= 128) refs.delete(refs.keys().next().value!);
    refs.set(ref, { binding: randomUUID(), proof, fresh: true });
    return ref;
  }
  server.registerTool('duetsub_selection', {
    title: 'DuetSub · Edit selected lines',
    description: [
      'Control the visible selection in a thread panel. Read first. Reuse only this conversation’s ref.',
      'For an existing panel without a ref, read without ref. On PENDING show the code, wait for the viewer to approve in the target panel, then read with the returned ref.',
      'If no panel is open, call open_duetsub_pane once and use its ref.',
      'Append by default. Replace or remove only on explicit request. Do not overwrite manual changes on conflict.',
      'Preview opens a review only. The viewer confirms attaching to the draft or starting a separate discussion.',
    ].join(' '),
    inputSchema: input,
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: false },
  }, async ({ op, ref, version, indices }) => {
    function reply(data: SelectionReply) {
      const result = { ...data, ref };
      return {
        ...(data.code === 'OK' || data.code === 'PENDING' ? {} : { isError: true }),
        content: [{ type: 'text' as const, text: JSON.stringify(result) }],
        structuredContent: result,
      };
    }
    const edit = op !== 'read' && op !== 'preview';
    if (edit !== !!indices || (op !== 'read' && (version === undefined || !ref)))
      return reply({ code: 'INVALID_ARGS' });
    ref ??= issue();
    const entry = refs.get(ref);
    if (!entry) return reply({ code: 'EXPIRED' });
    if (op !== 'read' && entry.observed !== version) return reply({ code: 'READ_REQUIRED' });
    const fresh = entry.fresh;
    entry.fresh = false;
    try {
      const data = await requestSelection(await bootstrap(), host, {
        binding: entry.binding, fresh, proof: fresh ? entry.proof : undefined,
        op, indices: indices && [...new Set(indices)], version,
      });
      if (data.code === 'OK') entry.observed = data.version;
      if (data.code === 'EXPIRED') refs.delete(ref);
      if (fresh && ['BUSY', 'UNAVAILABLE'].includes(data.code)) entry.fresh = true;
      return reply(data);
    } catch {
      return reply({ code: 'UNAVAILABLE' });
    }
  });
  return () => {
    const proof = randomUUID();
    return { ref: issue(proof), proof };
  };
}
