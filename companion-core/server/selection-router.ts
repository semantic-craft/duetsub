import { randomInt, randomUUID } from 'node:crypto';
import { WebSocket, type RawData } from 'ws';
import { z } from 'zod';
import type { DesktopHost } from '../../src/companion/protocol';
import type { SelectionPaneMessage, SelectionReply, SelectionRequest } from '../selection-protocol';
import type { PaneBootstrapPayload } from './session-file';

const COMMAND_MS = 3_000;
const CLIENT_MS = COMMAND_MS + 1_000;
const PROMPT_MS = 60_000;

const indices = z.array(z.int().nonnegative()).max(50)
  .refine(values => new Set(values).size === values.length);
const challenge = z.string().regex(/^\d{6}$/);
const requestFrame = z.object({
  type: z.literal('selection-request'),
  host: z.enum(['codex', 'antigravity']),
  request: z.object({
    binding: z.uuid(),
    proof: z.uuid().optional(),
    fresh: z.boolean().optional(),
    op: z.enum(['read', 'append', 'replace', 'remove', 'preview']),
    indices: indices.optional(),
    version: z.int().nonnegative().optional(),
  }),
});
const reply = z.object({
  code: z.string().regex(/^[A-Z][A-Z0-9_]{0,39}$/),
  indices: indices.optional(),
  version: z.int().nonnegative().optional(),
  lineCount: z.int().nonnegative().optional(),
});
const paneFrame = z.discriminatedUnion('type', [
  z.object({ type: z.literal('selection-suspend') }),
  z.object({ type: z.literal('selection-ready'), proof: z.uuid().optional() }),
  z.object({ type: z.literal('selection-confirm'), challenge }),
  z.object({ type: z.literal('selection-cancel'), challenge }),
  z.object({ type: z.literal('selection-result'), requestId: z.uuid(), result: reply }),
]);
const hubReply = reply.extend({ challenge: challenge.optional() });

interface Pane {
  socket: WebSocket;
  host: DesktopHost;
  proof?: string;
  binding?: string;
  pending?: { client: WebSocket; requestId: string; timer: NodeJS.Timeout };
}

interface Prompt {
  binding: string;
  challenge: string;
  candidates: Set<Pane>;
  timer: NodeJS.Timeout;
}

function parse(data: RawData): unknown {
  try { return JSON.parse(data.toString()); } catch { return undefined; }
}

function send(socket: WebSocket, message: SelectionPaneMessage | SelectionReply) {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}

// A dedicated one-request connection never receives the hub's subtitle broadcasts.
export class SelectionRouter {
  private readonly panes = new Map<WebSocket, Pane>();
  private readonly prompts = new Map<DesktopHost, Prompt>();

  constructor(private readonly timeoutMs: number) {}

  accept(client: WebSocket) {
    const idle = setTimeout(() => client.terminate(), CLIENT_MS);
    client.on('error', () => undefined);
    client.once('close', () => {
      clearTimeout(idle);
      for (const pane of this.panes.values()) {
        if (pane.pending?.client === client) this.finish(pane, { code: 'EXPIRED' });
      }
    });
    client.once('message', data => {
      const frame = requestFrame.safeParse(parse(data));
      if (!frame.success) return send(client, { code: 'INVALID_ARGS' });
      this.route(client, frame.data.host, frame.data.request);
    });
  }

  fromPane(socket: WebSocket, host: DesktopHost, raw: unknown) {
    const frame = paneFrame.safeParse(raw);
    if (!frame.success) return;
    const message = frame.data;
    if (message.type === 'selection-suspend') return this.disconnect(socket);
    const pane = this.panes.get(socket);
    if (message.type === 'selection-ready') {
      if (pane) pane.proof = message.proof;
      else this.panes.set(socket, { socket, host, proof: message.proof });
      return;
    }
    if (!pane) return;
    if (message.type === 'selection-result') {
      if (pane.pending?.requestId === message.requestId) this.finish(pane, message.result);
      return;
    }
    const prompt = this.prompts.get(host);
    if (!prompt?.candidates.has(pane) || prompt.challenge !== message.challenge) return;
    this.clearPrompt(host);
    if (message.type === 'selection-confirm') this.bind(pane, prompt.binding);
  }

  private route(client: WebSocket, host: DesktopHost, request: SelectionRequest) {
    const { binding, proof, fresh, ...command } = request;
    if (fresh && command.op !== 'read') return send(client, { code: 'INVALID_ARGS' });
    const candidates = [...this.panes.values()].filter(pane =>
      pane.host === host && pane.socket.readyState === WebSocket.OPEN);
    let target = candidates.find(pane => pane.binding === binding);
    if (!target) {
      const prompt = this.prompts.get(host);
      if (prompt?.binding === binding) return send(client, { code: 'PENDING', challenge: prompt.challenge });
      if (!fresh) return send(client, { code: 'EXPIRED' });
      if (!candidates.length) return send(client, { code: 'UNAVAILABLE' });
      const matches = candidates.filter(pane => proof && pane.proof === proof);
      if (matches.length !== 1) {
        if (prompt) return send(client, { code: 'BUSY' });
        const challenge = String(randomInt(100000, 1000000));
        const timer = setTimeout(() => this.clearPrompt(host), PROMPT_MS);
        timer.unref();
        this.prompts.set(host, { binding, challenge, timer, candidates: new Set(candidates) });
        for (const pane of candidates) send(pane.socket, { type: 'selection-prompt', challenge });
        return send(client, { code: 'PENDING', challenge });
      }
      target = matches[0];
      this.bind(target, binding);
    }
    if (target.pending) return send(client, { code: 'BUSY' });
    const requestId = randomUUID();
    const timer = setTimeout(() => this.finish(target, { code: 'TIMEOUT' }), Math.min(COMMAND_MS, this.timeoutMs));
    target.pending = { client, requestId, timer };
    send(target.socket, { type: 'selection-command', requestId, request: command });
  }

  private finish(pane: Pane, result: SelectionReply) {
    if (!pane.pending) return;
    const { client, timer } = pane.pending;
    pane.pending = undefined;
    clearTimeout(timer);
    send(client, result);
  }

  private bind(pane: Pane, binding: string) {
    this.withdraw(pane);
    this.finish(pane, { code: 'EXPIRED' });
    pane.binding = binding;
    pane.proof = undefined;
  }

  private withdraw(pane: Pane) {
    const prompt = this.prompts.get(pane.host);
    if (!prompt?.candidates.delete(pane)) return;
    send(pane.socket, { type: 'selection-prompt', challenge: null });
    if (!prompt.candidates.size) this.clearPrompt(pane.host);
  }

  private clearPrompt(host: DesktopHost) {
    const prompt = this.prompts.get(host);
    if (!prompt) return;
    clearTimeout(prompt.timer);
    this.prompts.delete(host);
    for (const pane of prompt.candidates) {
      send(pane.socket, { type: 'selection-prompt', challenge: null });
    }
  }

  disconnect(socket: WebSocket) {
    const pane = this.panes.get(socket);
    if (!pane) return;
    this.panes.delete(socket);
    this.withdraw(pane);
    this.finish(pane, { code: 'EXPIRED' });
  }

  stop() {
    for (const socket of this.panes.keys()) this.disconnect(socket);
  }
}

export function requestSelection(
  payload: PaneBootstrapPayload, host: DesktopHost, request: SelectionRequest,
): Promise<SelectionReply> {
  const { port, sessionToken } = payload;
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    return Promise.resolve({ code: 'UNAVAILABLE' });
  }
  return new Promise(resolve => {
    const url = `ws://127.0.0.1:${port}/ws?role=selection&token=${encodeURIComponent(sessionToken)}`;
    const client = new WebSocket(url, { maxPayload: 4096 });
    let settled = false;
    const timer = setTimeout(() => finish({ code: 'TIMEOUT' }), CLIENT_MS);
    function finish(result: SelectionReply) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
      client.terminate();
    }
    client.on('error', () => finish({ code: 'UNAVAILABLE' }));
    client.once('close', () => finish({ code: 'UNAVAILABLE' }));
    client.once('open', () => client.send(JSON.stringify({ type: 'selection-request', host, request })));
    client.once('message', data => {
      const result = hubReply.safeParse(parse(data));
      finish(result.success ? result.data : { code: 'UNAVAILABLE' });
    });
  });
}
