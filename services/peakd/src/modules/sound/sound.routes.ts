import { SOUND_API, emptyRequest, muteRequest, volumeRequest } from '@peak-os/contracts';
import type { FastifyInstance } from 'fastify';
import type { installLocalSession } from '../../auth/local-session.ts';
import { input } from '../../validation.ts';
import { createSoundProvider } from './sound.provider.ts';

export function registerSoundRoutes(
  app: FastifyInstance,
  requirePermission: ReturnType<typeof installLocalSession>,
) {
  const sound = createSoundProvider((message) => app.log.warn(message));
  const read = requirePermission('sound:read');
  const write = requirePermission('sound:write');

  app.get(SOUND_API + '/state', async (request) => {
    await read(request);
    input(emptyRequest, request.query);
    return sound.read();
  });

  app.put(SOUND_API + '/volume', async (request) => {
    await write(request);
    input(emptyRequest, request.query);
    return sound.writeVolume(input(volumeRequest, request.body).volumePercent);
  });

  app.put(SOUND_API + '/mute', async (request) => {
    await write(request);
    input(emptyRequest, request.query);
    return sound.writeMute(input(muteRequest, request.body).muted);
  });
}
