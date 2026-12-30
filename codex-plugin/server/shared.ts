import { lstatSync, unlinkSync } from 'node:fs';
import { createServer } from 'node:net';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

// The launcher hands off its listening socket on fd 3. Protocol negotiation,
// resource keys and tool visibility belong to one stream, never to the process.
export function shareCodex(factory: () => McpServer, stop: () => Promise<void>) {
  const id = process.argv[3];
  if (!/^[a-f0-9]{24}$/.test(id)) throw Error('Missing local socket ID');
  const path = '/tmp/duetsub-' + process.getuid!() + '/' + id + '.sock';
  const bound = lstatSync(path);
  if (!bound.isSocket() || bound.uid !== process.getuid!()) throw Error('Unexpected local socket');
  function release() {
    process.off('exit', release);
    const current = lstatSync(path, { throwIfNoEntry: false });
    if (current?.ino === bound.ino && current.dev === bound.dev) unlinkSync(path);
  }
  process.once('exit', release);
  const ms = Number(process.env.DUETSUB_SHARED_IDLE_MS);
  const idleMs = Number.isSafeInteger(ms) && ms > 0 && ms <= 2_147_483_647 ? ms : 15_000;
  let sessions = 0;
  let timer: NodeJS.Timeout;
  function idle() {
    clearTimeout(timer);
    if (sessions === 0)
      timer = setTimeout(() => {
        if (sessions === 0) {
          release();
          listener.close(() => {
            void stop();
          });
        }
      }, idleMs);
  }
  const listener = createServer((socket) => {
    sessions++;
    clearTimeout(timer);
    const server = factory();
    const transport = new StdioServerTransport(socket, socket);
    transport.onclose = () => socket.destroy();
    socket.once('close', () => {
      void server.close().catch(() => {});
      sessions--;
      idle();
    });
    void server.connect(transport).catch(() => socket.destroy());
  });
  listener.once('error', () => {
    void stop();
  });
  listener.listen({ fd: 3 }, idle);
}
