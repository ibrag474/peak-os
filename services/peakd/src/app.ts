import Fastify from 'fastify';
import { errorMessages, type ErrorCode } from '@peak-os/contracts';
import { installLocalSession } from './auth/local-session.ts';
import { ApiError } from './errors.ts';
import type { WifiProvider } from './modules/wifi/wifi.provider.ts';
import { registerWifiRoutes } from './modules/wifi/wifi.routes.ts';
import { createWifiService } from './modules/wifi/wifi.service.ts';
import { registerStaticAssets } from './static.ts';

export function createApp(options: {
  provider: WifiProvider;
  origins: readonly string[];
  assets?: 'docs' | 'all';
}) {
  // Requests and their bodies are never logged. Unexpected faults get a request ID only.
  const app = Fastify({
    logger: true,
    disableRequestLogging: true,
    bodyLimit: 4096,
    requestTimeout: 10000,
    trustProxy: false,
    exposeHeadRoutes: false,
  });
  const permission = installLocalSession(app, options.origins);
  registerWifiRoutes(app, createWifiService(options.provider), permission);
  if (options.assets) registerStaticAssets(app, options.assets === 'all');
  app.addHook('onClose', async () => options.provider.close());

  app.setErrorHandler((error, request, reply) => {
    const clientError = typeof error.statusCode === 'number' && error.statusCode < 500;
    const code: ErrorCode =
      error instanceof ApiError ? error.code : clientError ? 'INVALID_REQUEST' : 'INTERNAL_ERROR';
    if (code === 'INTERNAL_ERROR') app.log.error({ requestId: request.id }, 'Request failed');
    return reply
      .code(code === 'INTERNAL_ERROR' ? 500 : (error.statusCode ?? 400))
      .send({ error: { code, message: errorMessages[code] } });
  });
  app.setNotFoundHandler((_request, reply) =>
    reply.code(404).send({
      error: { code: 'NOT_FOUND', message: errorMessages.NOT_FOUND },
    }),
  );
  return app;
}
