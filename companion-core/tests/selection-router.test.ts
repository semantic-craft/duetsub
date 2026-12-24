import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { expect, it, onTestFinished, vi } from 'vitest';
import { WebSocket } from 'ws';
import type { DesktopHost } from '../../src/companion/protocol';
import type { SelectionRequest } from '../selection-protocol';
import { issueDesktopBootstrap } from '../server/docking';
import { CompanionHub } from '../server/hub';
import { requestSelection } from '../server/selection-router';

const firstRead = (proof?: string): SelectionRequest => ({
  binding: randomUUID(), proof, fresh: true, op: 'read',
});

async function setup(commandTimeoutMs?: number) {
  const hub = new CompanionHub({ port: 0, heartbeatIntervalMs: 0, commandTimeoutMs });
  const { wsBaseUrl } = await hub.start();
  const payload = hub.getBootstrapPayload();
  onTestFinished(async () => {
    vi.useRealTimers();
    await hub.stop();
  });
  const call = (request: SelectionRequest, host: DesktopHost = 'codex') =>
    requestSelection(payload, host, request);

  async function connect(host?: DesktopHost, proof?: string) {
    const { sessionToken } = host ? issueDesktopBootstrap(payload, host) : payload;
    const socket = new WebSocket(payload.wsUrl + '&token=' + sessionToken);
    const frames: Record<string, unknown>[] = [];
    socket.on('message', data => frames.push(JSON.parse(data.toString())));
    await once(socket, 'open');
    const send = (frame: object) => socket.send(JSON.stringify(frame));
    const next = async (type: string) => {
      await vi.waitFor(() => expect(frames.some(frame => frame.type === type)).toBe(true),
        { interval: 5, timeout: 700 });
      return frames.splice(frames.findIndex(frame => frame.type === type), 1)[0];
    };
    const flush = async () => {
      send({ type: 'ping', version: 1, sentAtEpochMs: 1 });
      await next('pong');
    };
    send({ type: 'selection-ready', proof });
    await flush();
    const close = () => {
      const closed = once(socket, 'close');
      socket.close();
      return closed;
    };
    return { send, next, flush, close, frames };
  }
  return { connect, call, wsBaseUrl, payload };
}

it('reserves one-shot requests for originless local clients with the hub token', async () => {
  const { wsBaseUrl, payload, connect, call } = await setup();
  const url = wsBaseUrl + '?role=selection&token=';
  await Promise.all([
    new WebSocket(url + payload.sessionToken, { origin: 'null' }),
    new WebSocket(url + issueDesktopBootstrap(payload, 'codex').sessionToken),
    new WebSocket(url + 'wrong'),
  ].map(socket => expect(once(socket, 'open')).rejects.toThrow('403')));
  const request = firstRead(randomUUID());
  const ordinary = await connect(undefined, request.proof);
  const other = await connect('antigravity', request.proof);
  expect(await call(request)).toEqual({ code: 'UNAVAILABLE' });
  const pane = await connect('codex', request.proof);
  for (const sender of [ordinary, other, pane]) {
    sender.send({ type: 'selection-request', host: 'codex', request });
    await sender.flush();
  }
  await pane.flush();
  expect(pane.frames.map(frame => frame.type)).toEqual(['tab-list']);
  expect(await call({ ...request, fresh: false })).toEqual({ code: 'EXPIRED' });
});

it('reads back only from the unique matching host socket and strips private data in both directions', async () => {
  const { connect, call } = await setup();
  const request = firstRead(randomUUID());
  const pane = await connect('codex', request.proof);
  const wrong = await connect('codex');
  const other = await connect('antigravity', request.proof);
  const first = call(request);
  const command = await pane.next('selection-command');
  expect(command).toEqual({ type: 'selection-command', requestId: expect.any(String), request: { op: 'read' } });
  const result = { type: 'selection-result', requestId: command.requestId };
  for (const sender of [wrong, other]) {
    sender.send({ ...result, result: { code: 'WRONG' } });
    await sender.flush();
    expect(sender.frames.map(frame => frame.type)).toEqual(['tab-list']);
  }
  const state = { code: 'OK', indices: [0, 4], version: 3, lineCount: 8 };
  pane.send({ ...result, result: { ...state, challenge: '123456', text: 'private' } });
  expect(await first).toEqual(state);

  pane.send({ type: 'selection-ready', proof: randomUUID() });
  await pane.flush();
  const op = { op: 'append' as const, indices: [6], version: 3 };
  const append = call({ binding: request.binding, ...op });
  const next = await pane.next('selection-command');
  expect(next.request).toEqual(op);
  pane.send({ type: 'selection-result', requestId: next.requestId, result: { code: 'OK' } });
  expect(await append).toEqual({ code: 'OK' });
  expect(await call({ binding: request.binding, op: 'read' }, 'antigravity')).toEqual({ code: 'EXPIRED' });
});

it('asks every same-host candidate on ambiguous proof, ignores wrong codes and binds only once', async () => {
  const { connect, call } = await setup();
  const request = firstRead(randomUUID());
  const a = await connect('codex', request.proof);
  const b = await connect('codex', request.proof);
  const other = await connect('antigravity');
  const read = { binding: request.binding, op: 'read' } as const;
  const pending = await call(request);
  expect(pending).toEqual({ code: 'PENDING', challenge: expect.stringMatching(/^\d{6}$/) });
  for (const pane of [a, b]) {
    expect(await pane.next('selection-prompt')).toMatchObject({ challenge: pending.challenge });
  }
  expect(await call(firstRead())).toEqual({ code: 'BUSY' });
  const confirm = { type: 'selection-confirm', challenge: pending.challenge };
  other.send(confirm);
  await other.flush();
  expect(other.frames.map(frame => frame.type)).toEqual(['tab-list']);
  a.send({ ...confirm, challenge: '000000' });
  await a.flush();
  expect(await call(read)).toEqual(pending);
  b.send(confirm);
  for (const pane of [a, b]) {
    expect(await pane.next('selection-prompt')).toMatchObject({ challenge: null });
  }
  a.send(confirm);
  await a.flush();
  const result = call(read);
  const { requestId } = await b.next('selection-command');
  b.send({ type: 'selection-result', requestId, result: { code: 'OK' } });
  expect(await result).toEqual({ code: 'OK' });
  await b.close();
  await connect('codex', request.proof);
  expect(await call(read)).toEqual({ code: 'EXPIRED' });
});

it('expires rejected, timed out and disconnected confirmations without routing to a new socket', async () => {
  const { connect, call } = await setup();
  const pane = await connect('codex');
  const cancelled = firstRead();
  const { challenge } = await call(cancelled);
  await pane.next('selection-prompt');
  pane.send({ type: 'selection-cancel', challenge });
  expect(await pane.next('selection-prompt')).toMatchObject({ challenge: null });
  expect(await call({ ...cancelled, fresh: false })).toEqual({ code: 'EXPIRED' });

  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const timed = firstRead();
  expect(await call(timed)).toMatchObject({ code: 'PENDING' });
  await pane.next('selection-prompt');
  vi.advanceTimersByTime(60_001);
  expect(await pane.next('selection-prompt')).toMatchObject({ challenge: null });
  expect(await call({ ...timed, fresh: false })).toEqual({ code: 'EXPIRED' });
  vi.useRealTimers();

  const abandoned = firstRead();
  const pending = await call(abandoned);
  await pane.close();
  const next = await connect('codex');
  next.send({ type: 'selection-confirm', challenge: pending.challenge });
  await next.flush();
  expect(await call({ ...abandoned, fresh: false })).toEqual({ code: 'EXPIRED' });
});

it('invalidates pending work when another open or explicit confirmation rebinds the same pane', async () => {
  const { connect, call } = await setup();
  const a = firstRead(randomUUID());
  const pane = await connect('codex', a.proof);
  const first = call(a);
  const old = await pane.next('selection-command');
  const b = firstRead(randomUUID());
  pane.send({ type: 'selection-ready', proof: b.proof });
  await pane.flush();
  const second = call(b);
  const current = await pane.next('selection-command');
  expect(await first).toEqual({ code: 'EXPIRED' });
  pane.send({ type: 'selection-result', requestId: old.requestId, result: { code: 'STALE' } });
  pane.send({ type: 'selection-result', requestId: current.requestId, result: { code: 'OK' } });
  expect(await second).toEqual({ code: 'OK' });
  expect(await call({ ...a, fresh: false })).toEqual({ code: 'EXPIRED' });
  const c = firstRead();
  const { challenge } = await call(c);
  pane.send({ type: 'selection-confirm', challenge });
  await pane.flush();
  expect(await call({ ...b, fresh: false })).toEqual({ code: 'EXPIRED' });
  const third = call({ ...c, fresh: false });
  await pane.next('selection-command');
  await pane.close();
  expect(await third).toEqual({ code: 'EXPIRED' });
});

it('bounds request data and time, and discards delayed replies from the same pane', async () => {
  const { connect, call } = await setup(150);
  const request = firstRead(randomUUID());
  const pane = await connect('codex', request.proof);
  for (const indices of [[-1], [1, 1], [0.5], Array.from({ length: 51 }, (_, i) => i)]) {
    expect(await call({ ...request, indices })).toEqual({ code: 'INVALID_ARGS' });
  }
  expect(await call({ ...request, op: 'append', indices: [1] })).toEqual({ code: 'INVALID_ARGS' });
  const first = call(request);
  const old = await pane.next('selection-command');
  expect(await first).toEqual({ code: 'TIMEOUT' });
  const read = call({ ...request, fresh: false });
  const current = await pane.next('selection-command');
  pane.send({ type: 'selection-result', requestId: old.requestId, result: { code: 'STALE' } });
  pane.send({ type: 'selection-result', requestId: current.requestId, result: { code: 'OK' } });
  expect(await read).toEqual({ code: 'OK' });
});

it('withdraws old prompts when a new proof binds a pane and rejects late confirmations', async () => {
  const { connect, call } = await setup();
  const pane = await connect('codex');
  const old = firstRead();
  const { challenge } = await call(old);
  await pane.next('selection-prompt');
  const fresh = firstRead(randomUUID());
  pane.send({ type: 'selection-ready', proof: fresh.proof });
  await pane.flush();
  const current = call(fresh);
  expect(await pane.next('selection-prompt')).toMatchObject({ challenge: null });
  const { requestId } = await pane.next('selection-command');
  pane.send({ type: 'selection-confirm', challenge });
  pane.send({ type: 'selection-result', requestId, result: { code: 'OK' } });
  expect(await current).toEqual({ code: 'OK' });
  expect(await call({ ...old, fresh: false })).toEqual({ code: 'EXPIRED' });
});
