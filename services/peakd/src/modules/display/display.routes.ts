import {
  DISPLAY_API,
  brightnessRequest,
  displayModeRequest,
  displayTrialParams,
  emptyRequest,
} from '@peak-os/contracts';
import type { FastifyInstance } from 'fastify';
import type { installLocalSession } from '../../auth/local-session.ts';
import { input } from '../../validation.ts';
import type { DisplayProvider } from './display.provider.ts';
import { createDisplayService } from './display.service.ts';

export function registerDisplayRoutes(
  app: FastifyInstance,
  requirePermission: ReturnType<typeof installLocalSession>,
  provider: DisplayProvider,
) {
  const display = createDisplayService(provider, (message) => app.log.warn(message));
  const read = requirePermission('display:read');
  const write = requirePermission('display:write');

  app.get(DISPLAY_API + '/state', async (request) => {
    await read(request);
    input(emptyRequest, request.query);
    return display.state();
  });

  app.put(DISPLAY_API + '/brightness', async (request) => {
    await write(request);
    input(emptyRequest, request.query);
    await display.setBrightness(input(brightnessRequest, request.body));
    return display.state();
  });

  app.post(DISPLAY_API + '/resolution', async (request) => {
    await write(request);
    input(emptyRequest, request.query);
    await display.startPreview(input(displayModeRequest, request.body));
    return display.state();
  });

  for (const [action, keep] of [
    ['keep', true],
    ['revert', false],
  ] as const) {
    app.post(DISPLAY_API + '/resolution/:id/' + action, async (request) => {
      await write(request);
      input(emptyRequest, request.query);
      input(emptyRequest, request.body);
      await display.finishPreview(input(displayTrialParams, request.params).id, keep);
      return display.state();
    });
  }

  app.addHook('onClose', display.close);
}
