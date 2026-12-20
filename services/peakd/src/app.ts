import Fastify from 'fastify';
import { errorMessages, type ErrorCode } from '@peak-os/contracts';
import { installLocalSession, type DesktopSession } from './auth/local-session.ts';
import { ApiError } from './errors.ts';
import { createLinuxDisplayProvider } from './modules/display/display.linux.ts';
import type { DisplayProvider } from './modules/display/display.provider.ts';
import { registerDisplayRoutes } from './modules/display/display.routes.ts';
import { registerSoundRoutes } from './modules/sound/sound.routes.ts';
import type { WifiProvider } from './modules/wifi/wifi.provider.ts';
import { registerWifiRoutes } from './modules/wifi/wifi.routes.ts';
import { createWifiService } from './modules/wifi/wifi.service.ts';
import { registerStaticAssets } from './static.ts';

export function createApp(options: {
  provider: WifiProvider;
  origins: readonly string[];
  assets?: 'docs' | 'all';
  livePassword?: string;
  desktop?: DesktopSession;
  display?: DisplayProvider;
}) {
  if (options.provider.kind === 'network-manager' && !options.livePassword && !options.desktop) {
    throw new Error('Live Wi-Fi requires an authenticated local session.');
  }
  // Requests and their bodies are never logged. Unexpected faults get a request ID only.
  const app = Fastify({
    logger: true,
    disableRequestLogging: true,
    bodyLimit: 4096,
    requestTimeout: 10000,
    trustProxy: false,
    exposeHeadRoutes: false,
  });
  const permission = installLocalSession(
    app,
    options.origins,
    options.livePassword,
    options.provider.kind === 'network-manager' ? options.provider.getState() : undefined,
    options.desktop,
  );
  registerWifiRoutes(app, createWifiService(options.provider), permission);
  registerSoundRoutes(app, permission);
  registerDisplayRoutes(
    app,
    permission,
    options.display ??
      createLinuxDisplayProvider({
        runtimeDir: process.env.XDG_RUNTIME_DIR,
        waylandDisplay: options.desktop ? undefined : process.env.WAYLAND_DISPLAY,
        cageSocketFile: options.desktop ? process.env.PEAK_WAYLAND_SOCKET_FILE : undefined,
      }),
  );
  if (options.assets) registerStaticAssets(app, options.assets === 'all');
  app.addHook('onClose', async () => options.provider.close());

  app.setErrorHandler((error, request, reply) => {
    const status =
      error instanceof ApiError
        ? error.statusCode
        : error instanceof Error &&
            'statusCode' in error &&
            typeof error.statusCode === 'number' &&
            error.statusCode >= 400 &&
            error.statusCode < 500
          ? error.statusCode
          : 500;
    const code: ErrorCode =
      error instanceof ApiError
        ? error.code
        : status === 500
          ? 'INTERNAL_ERROR'
          : 'INVALID_REQUEST';
    if (status === 500) app.log.error({ requestId: request.id }, 'Request failed');
    return reply.code(status).send({ error: { code, message: errorMessages[code] } });
  });
  app.setNotFoundHandler((_request, reply) =>
    reply.code(404).send({
      error: { code: 'NOT_FOUND', message: errorMessages.NOT_FOUND },
    }),
  );
  return app;
}
