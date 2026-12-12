import { fileURLToPath } from 'node:url';
import staticFiles from '@fastify/static';
import type { FastifyInstance } from 'fastify';

const root = new URL('../../../', import.meta.url);

export function registerStaticAssets(app: FastifyInstance, serveSettings: boolean): void {
  if (serveSettings) {
    app.register(staticFiles, {
      root: fileURLToPath(new URL('apps/settings/dist/', root)),
      index: 'index.html',
      dotfiles: 'deny',
    });
  }
  app.register(staticFiles, {
    root: fileURLToPath(new URL('docs/', root)),
    prefix: '/docs/',
    index: 'index.html',
    redirect: true,
    decorateReply: !serveSettings,
    dotfiles: 'deny',
  });
}
