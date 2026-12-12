import type { FastifyReply } from 'fastify';
import type { ServerResponse } from 'node:http';

export function createEventStreams() {
  const clients = new Set<() => void>();

  function open(
    reply: FastifyReply,
    subscribe: (send: (event: string, value: unknown) => void) => () => void,
    expires: number,
  ) {
    reply.hijack();
    const response: ServerResponse = reply.raw;
    for (const [name, value] of Object.entries(reply.getHeaders())) {
      if (value !== undefined) response.setHeader(name, value);
    }
    response.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-store, no-transform',
      Connection: 'keep-alive',
    });
    response.write('retry: 1500\n\n');
    const dispose = subscribe((event, value) => {
      if (response.writableEnded || response.destroyed) return;
      if (response.writableLength > 16_384) return close();
      response.write(`event: ${event}\ndata: ${JSON.stringify(value)}\n\n`);
    });
    const heartbeat = setInterval(() => {
      if (response.writableLength > 16_384 || Date.now() >= expires) return close();
      response.write(': heartbeat\n\n');
    }, 10000);
    function close() {
      if (!clients.delete(close)) return;
      clearInterval(heartbeat);
      dispose();
      if (!response.destroyed) response.end();
    }
    clients.add(close);
    response.once('close', close);
    response.on('error', close);
  }
  return {
    open,
    close() {
      for (const disconnect of clients) disconnect();
    },
  };
}
