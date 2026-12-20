import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, isAbsolute } from 'node:path';
import { TERMINAL_MAX_FRAME, TERMINAL_MAX_STREAMS } from '@peak-os/contracts';
import { WebSocketServer } from 'ws';
import { scopedPty } from './terminal.pty.ts';
import { startTerminalSession } from './terminal.session.ts';

const { PEAK_TERMINAL_SOCKET: socketPath, PEAK_TERMINAL_SCOPE: scopePrefix } = process.env;
const uid = process.getuid?.();
if (
  process.platform !== 'linux' ||
  !uid ||
  !socketPath ||
  !isAbsolute(socketPath) ||
  !scopePrefix ||
  !/^peak-terminal-[\da-f]{16}$/.test(scopePrefix)
) {
  throw new Error('Terminal backend requires a local Peak desktop session.');
}
const runtime = await stat(dirname(socketPath));
if (!runtime.isDirectory() || runtime.uid !== uid || (runtime.mode & 0o077) !== 0) {
  throw new Error('Terminal backend requires a private runtime directory.');
}
await access('/usr/bin/systemd-run', constants.X_OK);
const server = createServer((_request, reply) => reply.writeHead(404).end());
const websocket = new WebSocketServer({
  noServer: true,
  maxPayload: TERMINAL_MAX_FRAME,
  perMessageDeflate: false,
});
const sessions = new Set<Promise<void>>();
let stopping = false;

server.on('upgrade', (request, socket, head) => {
  socket.on('error', () => socket.destroy());
  if (
    stopping ||
    request.method !== 'GET' ||
    request.url !== '/stream' ||
    sessions.size >= TERMINAL_MAX_STREAMS
  ) {
    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    return;
  }
  websocket.handleUpgrade(request, socket, head, (client) => {
    const session = startTerminalSession(client, (size, signal) =>
      scopedPty(size, scopePrefix, signal),
    );
    sessions.add(session);
    void session.finally(() => sessions.delete(session));
  });
});

async function stop() {
  if (stopping) return;
  stopping = true;
  server.close();
  for (const connection of websocket.clients) connection.terminate();
  await Promise.all(sessions);
  websocket.close();
  if (process.connected) process.disconnect?.();
}

process.once('SIGINT', () => void stop());
process.once('SIGTERM', () => void stop());
process.once('disconnect', () => void stop());
const previousMask = process.umask(0o177);
server.listen(socketPath, () => {
  process.umask(previousMask);
  process.send?.('ready');
});
