import { fileURLToPath } from 'node:url';
import { isAbsolute } from 'node:path';
import staticFiles from '@fastify/static';
import { TERMINAL_API, TERMINAL_MAX_FRAME, TERMINAL_MAX_STREAMS } from '@peak-os/contracts';
import Fastify from 'fastify';
import { WebSocketServer } from 'ws';
import { terminalAuthorization } from './terminal.auth.ts';
import { relayTerminal } from './terminal.stream.ts';

const assets = fileURLToPath(new URL('../../../../../apps/terminal/dist/', import.meta.url));

export function createTerminalGateway(options: {
  origin: string;
  key: string;
  socketPath: string;
  isActive: () => Promise<boolean>;
  serveAssets?: boolean;
}) {
  if (!isAbsolute(options.socketPath) || /[:?]/.test(options.socketPath)) {
    throw new Error('Invalid Terminal backend socket path.');
  }
  const app = Fastify({ bodyLimit: 1024, requestTimeout: 5000, exposeHeadRoutes: false });
  const auth = terminalAuthorization(options.origin, options.key, options.isActive);
  const websocket = new WebSocketServer({
    noServer: true,
    maxPayload: TERMINAL_MAX_FRAME,
    perMessageDeflate: false,
  });
  let pending = 0;

  app.addHook('onRequest', async (request, reply) => {
    reply.headers({
      'Cache-Control': 'no-store',
      'Content-Security-Policy': `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; connect-src 'self' ${options.origin.replace(/^http/, 'ws')}; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`,
      'X-Frame-Options': 'DENY',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    });
    if (request.headers.host !== auth.host) return reply.code(403).send();
    if (request.url.startsWith(TERMINAL_API)) {
      if (!auth.sameOrigin(request.headers) || !(await auth.active())) {
        return reply.code(403).send();
      }
    }
  });

  app.post(TERMINAL_API + '/challenge', async (_request, reply) => {
    const challenge = auth.issueChallenge();
    return challenge ?? reply.code(429).send();
  });
  app.post(TERMINAL_API + '/session', async (request, reply) => {
    const cookie = auth.redeem(request.body, request.headers);
    if (!cookie) return reply.code(401).send();
    return reply.header('Set-Cookie', cookie).code(204).send();
  });
  if (options.serveAssets !== false) {
    app.register(staticFiles, { root: assets, prefix: '/terminal/', dotfiles: 'deny' });
  }

  app.server.on('upgrade', (request, socket, head) => {
    function reject(status: string) {
      socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`, () =>
        socket.destroy(),
      );
    }
    const socketError = () => socket.destroy();
    socket.on('error', socketError);
    if (request.method !== 'GET' || request.url !== TERMINAL_API + '/stream') {
      reject('404 Not Found');
      return;
    }
    if (!auth.sameOrigin(request.headers) || !auth.accepts(request.headers)) {
      reject('403 Forbidden');
      return;
    }
    if (websocket.clients.size + pending >= TERMINAL_MAX_STREAMS) {
      reject('429 Too Many Requests');
      return;
    }
    pending++;
    socket.pause();
    void auth.active().then((active) => {
      pending--;
      if (socket.destroyed) return;
      if (!active || !auth.accepts(request.headers)) {
        reject('403 Forbidden');
        return;
      }
      try {
        websocket.handleUpgrade(request, socket, head, (client) => {
          socket.removeListener('error', socketError);
          relayTerminal(
            client,
            options.socketPath,
            async () => auth.accepts(request.headers) && (await auth.active()),
          );
          socket.resume();
        });
      } catch {
        socket.destroy();
      }
    });
  });

  app.addHook('preClose', async () => {
    for (const client of websocket.clients) client.terminate();
    await new Promise<void>((resolve) => websocket.close(() => resolve()));
  });
  return app;
}
