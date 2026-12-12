import {
  WIFI_API,
  connectRequest,
  connectivityRequest,
  emptyRequest,
  operationParams,
  profileParams,
  profileRequest,
  radioRequest,
  rememberRequest,
} from '@peak-os/contracts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { installLocalSession } from '../../auth/local-session.ts';
import { createEventStreams } from '../../events/sse.ts';
import { input } from '../../validation.ts';
import type { WifiService } from './wifi.service.ts';

export function registerWifiRoutes(
  app: FastifyInstance,
  wifi: WifiService,
  requirePermission: ReturnType<typeof installLocalSession>,
) {
  const events = createEventStreams();
  const read = requirePermission('wifi:read');
  const scan = requirePermission('wifi:scan');
  const check = requirePermission('wifi:check');
  const write = requirePermission('wifi:manage');
  const join = requirePermission('wifi:connect');
  const profiles = requirePermission('wifi:profiles');
  const { provider, canManageProfiles } = wifi.state();
  const savesOnJoin = provider === 'network-manager' && canManageProfiles;
  app.addHook('preClose', async () => events.close());

  function validateEmpty(request: FastifyRequest) {
    input(emptyRequest, request.query);
    input(emptyRequest, request.body ?? {});
  }

  app.get(WIFI_API + '/state', async (request) => {
    await read(request);
    validateEmpty(request);
    return wifi.state();
  });
  app.get(WIFI_API + '/events', async (request, reply) => {
    const expires = await read(request);
    validateEmpty(request);
    events.open(reply, (send) => wifi.subscribe((event) => send('wifi-state', event)), expires);
  });
  app.post(WIFI_API + '/scan', async (request, reply) => {
    await scan(request);
    validateEmpty(request);
    return reply.code(202).send(wifi.scan());
  });
  app.post(WIFI_API + '/connectivity', async (request, reply) => {
    await check(request);
    input(emptyRequest, request.query);
    const command = input(connectivityRequest, request.body);
    return reply.code(202).send(wifi.checkConnectivity(command));
  });
  app.put(WIFI_API + '/radio', async (request) => {
    await write(request);
    input(emptyRequest, request.query);
    return wifi.setEnabled(input(radioRequest, request.body).enabled);
  });
  app.post(WIFI_API + '/connect', async (request, reply) => {
    await join(request);
    input(emptyRequest, request.query);
    const connection = input(connectRequest, request.body);
    if (savesOnJoin && !connection.profileId) {
      await profiles(request);
    }
    return reply.code(202).send(wifi.connect(connection));
  });
  app.delete(WIFI_API + '/operations/:id', async (request) => {
    await join(request);
    validateEmpty(request);
    return wifi.cancel(input(operationParams, request.params).id);
  });
  app.post(WIFI_API + '/disconnect', async (request) => {
    await join(request);
    validateEmpty(request);
    return wifi.disconnect();
  });
  app.post(WIFI_API + '/profiles', async (request) => {
    await profiles(request);
    input(emptyRequest, request.query);
    return wifi.remember(input(rememberRequest, request.body).networkId);
  });
  app.patch(WIFI_API + '/profiles/:uuid', async (request) => {
    await profiles(request);
    input(emptyRequest, request.query);
    return wifi.updateProfile(
      input(profileParams, request.params).uuid,
      input(profileRequest, request.body),
    );
  });
  app.delete(WIFI_API + '/profiles/:uuid', async (request) => {
    await profiles(request);
    validateEmpty(request);
    return wifi.forget(input(profileParams, request.params).uuid);
  });
}
