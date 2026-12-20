import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  API,
  APP_HEADER,
  SETTINGS_APP,
  WIFI_API,
  operationResponse,
  wifiState,
} from '@peak-os/contracts';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { createApp } from '../src/app.ts';
import { MockWifiProvider } from '../src/modules/wifi/providers/mock.provider.ts';
import { demoNetworkIds } from '../src/modules/wifi/providers/mock.scenarios.ts';

const host = '127.0.0.1:3800';
const origin = 'http://' + host;
const headers = { host, origin, [APP_HEADER]: SETTINGS_APP };
let app: FastifyInstance;
let provider: MockWifiProvider;
let cookie: string;

beforeEach(async () => {
  provider = new MockWifiProvider({ scanMs: 150, connectMs: 250, backgroundMs: 0 });
  app = createApp({
    provider,
    origins: [origin],
  });
  const session = await app.inject({ method: 'POST', url: API + '/session', headers });
  expect(session.statusCode).toBe(200);
  expect(session.headers['set-cookie']).toMatch(/HttpOnly; SameSite=Strict/);
  cookie = String(session.headers['set-cookie']).split(';')[0]!;
});

afterEach(async () => {
  await app.close();
});

const call = (options: InjectOptions) =>
  app.inject({ ...options, headers: { ...headers, cookie, ...options.headers } });
const state = async () => wifiState.parse((await call({ url: WIFI_API + '/state' })).json());

describe('Wi-Fi API', () => {
  it('exchanges the desktop credential once and requires an active login for Wi-Fi', async () => {
    let active = true;
    const secret = 'a'.repeat(43);
    const desktop = createApp({
      provider: new MockWifiProvider({ backgroundMs: 0 }),
      origins: [origin],
      desktop: { secret, isActive: async () => active },
    });
    try {
      const request = { method: 'POST' as const, url: API + '/session', headers };
      expect((await desktop.inject(request)).statusCode).toBe(401);
      const bootstrap = { ...request, headers: { ...headers, 'x-peak-desktop-session': secret } };
      expect(
        (
          await desktop.inject({
            ...bootstrap,
            headers: { ...bootstrap.headers, origin: 'https://other.invalid' },
          })
        ).statusCode,
      ).toBe(403);
      const result = await desktop.inject(bootstrap);
      expect(result.statusCode).toBe(200);
      expect(result.headers['set-cookie']).toMatch(/HttpOnly; SameSite=Strict$/);
      expect((await desktop.inject(bootstrap)).statusCode).toBe(401);
      const signedIn = { ...headers, cookie: String(result.headers['set-cookie']).split(';')[0]! };
      expect(
        (await desktop.inject({ url: WIFI_API + '/state', headers: signedIn })).statusCode,
      ).toBe(200);
      active = false;
      expect(
        (await desktop.inject({ url: WIFI_API + '/state', headers: signedIn })).statusCode,
      ).toBe(403);
      expect((await desktop.inject({ ...request, headers: signedIn })).statusCode).toBe(403);
    } finally {
      await desktop.close();
    }
  });

  it('guards the session, reads, and writes against unauthorized and cross-origin requests', async () => {
    expect((await app.inject({ url: WIFI_API + '/state', headers: { host } })).statusCode).toBe(
      401,
    );
    expect(
      (await app.inject({ method: 'POST', url: API + '/session', headers: { host } })).statusCode,
    ).toBe(403);
    expect(
      (await call({ url: WIFI_API + '/state', headers: { host: 'different.invalid' } })).statusCode,
    ).toBe(403);
    expect(
      (await call({ url: WIFI_API + '/state', headers: { origin: 'https://different.invalid' } }))
        .statusCode,
    ).toBe(403);
    expect(
      (await call({ url: WIFI_API + '/events', headers: { 'sec-fetch-site': 'cross-site' } }))
        .statusCode,
    ).toBe(403);
    const write = await call({
      method: 'POST',
      url: WIFI_API + '/scan',
      headers: { [APP_HEADER]: 'status' },
    });
    expect(write.statusCode).toBe(403);
    expect(write.headers['access-control-allow-origin']).toBeUndefined();
    expect(write.headers['x-frame-options']).toBe('DENY');
    const invalidated = await call({
      url: WIFI_API + '/state',
      headers: { cookie: 'peak_session=expired' },
    });
    expect(invalidated.json()).toMatchObject({ error: { code: 'UNAUTHORIZED' } });
  });

  it('validates input and keeps parser details and password text out of errors', async () => {
    const requests: InjectOptions[] = [
      { method: 'PUT', url: WIFI_API + '/radio', payload: { enabled: 'true' } },
      {
        method: 'POST',
        url: WIFI_API + '/connect',
        payload: { networkId: 'unknown', password: 'redact-me', extra: 1 },
      },
      { method: 'DELETE', url: WIFI_API + '/profiles/invalid' },
      { method: 'DELETE', url: WIFI_API + '/operations/invalid' },
      { method: 'GET', url: WIFI_API + '/state?password=redact-me' },
      { method: 'POST', url: WIFI_API + '/scan', payload: { extra: 'redact-me' } },
    ];
    for (const options of requests) {
      const response = await call(options);
      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ error: { code: 'INVALID_REQUEST' } });
      expect(response.body).not.toContain('redact-me');
    }
    const missing = await call({
      method: 'POST',
      url: WIFI_API + '/connect',
      payload: { networkId: 'unknown' },
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toMatchObject({ error: { code: 'NETWORK_NOT_FOUND' } });
    expect(
      (
        await call({
          method: 'PATCH',
          url: WIFI_API + '/profiles/' + randomUUID(),
          payload: { autoConnect: false },
        })
      ).statusCode,
    ).toBe(404);
  });

  it('checks only the current network and rejects URLs, credentials and invalid sign-in', async () => {
    const url = WIFI_API + '/connectivity';
    const networkId = demoNetworkIds.home;
    for (const payload of [
      { networkId, url: 'http://untrusted.invalid' },
      { networkId, password: 'redact-me' },
      { networkId, simulateSignIn: true },
      {},
    ]) {
      const response = await call({ method: 'POST', url, payload });
      expect(response.statusCode).toBe(400);
      expect(response.body).not.toContain('redact-me');
    }
    expect((await call({ method: 'POST', url, payload: { networkId: 'stale' } })).statusCode).toBe(
      409,
    );
    const response = await call({ method: 'POST', url, payload: { networkId } });
    expect(response.statusCode).toBe(202);
    const { operationId } = operationResponse.parse(response.json());
    expect((await state()).operations).toContainEqual({
      id: operationId,
      kind: 'connectivity',
      networkId,
    });
  });

  it('starts asynchronous scans and connects, and serializes conflicting connection transitions', async () => {
    const scan = await call({ method: 'POST', url: WIFI_API + '/scan' });
    expect(scan.statusCode).toBe(202);
    const scanId = operationResponse.parse(scan.json()).operationId;
    expect((await call({ method: 'POST', url: WIFI_API + '/scan' })).json()).toMatchObject({
      error: { code: 'CONFLICT' },
    });
    const connected = await call({
      method: 'POST',
      url: WIFI_API + '/connect',
      payload: {
        networkId: demoNetworkIds.secured,
        password: 'common-demo-24',
      },
    });
    expect(connected.statusCode).toBe(202);
    const joinId = operationResponse.parse(connected.json()).operationId;
    expect((await call({ method: 'POST', url: WIFI_API + '/disconnect' })).statusCode).toBe(409);
    await vi.waitFor(async () => {
      const snapshot = await state();
      expect(snapshot.recentOperations.map(({ id }) => id)).toEqual([joinId, scanId]);
      expect(snapshot.connection?.network.id).toBe(demoNetworkIds.secured);
      expect(JSON.stringify(snapshot)).not.toContain('common-demo-24');
    });
  });

  it('updates radio and profile preferences, cancels and disconnects, and forgets saved profiles', async () => {
    const profileId = (await state()).connection!.profileId;
    const profileUrl = WIFI_API + '/profiles/' + profileId;
    const updated = await call({
      method: 'PATCH',
      url: profileUrl,
      payload: { autoConnect: false },
    });
    expect(
      wifiState.parse(updated.json()).profiles.find(({ uuid }) => uuid === profileId)?.autoConnect,
    ).toBe(false);
    const radio = (enabled: boolean) =>
      call({ method: 'PUT', url: WIFI_API + '/radio', payload: { enabled } });
    expect(wifiState.parse((await radio(false)).json()).enabled).toBe(false);
    expect(wifiState.parse((await radio(true)).json()).enabled).toBe(true);
    await vi.waitFor(async () => {
      expect((await state()).operations).toHaveLength(0);
    });

    const attempt = await call({
      method: 'POST',
      url: WIFI_API + '/connect',
      payload: { networkId: demoNetworkIds.open },
    });
    const id = operationResponse.parse(attempt.json()).operationId;
    const cancelled = await call({ method: 'DELETE', url: WIFI_API + '/operations/' + id });
    expect(wifiState.parse(cancelled.json()).recentOperations[0]?.result.status).toBe('cancelled');
    expect(
      wifiState.parse((await call({ method: 'POST', url: WIFI_API + '/disconnect' })).json())
        .connection,
    ).toBeNull();
    expect(
      wifiState
        .parse((await call({ method: 'DELETE', url: profileUrl })).json())
        .profiles.some(({ uuid }) => uuid === profileId),
    ).toBe(false);
  });

  it('delivers an initial event and new revisions without exposing state or credentials', async () => {
    const subscribed = vi.spyOn(provider, 'subscribe');
    const stream = call({ url: WIFI_API + '/events' });
    try {
      await vi.waitFor(() => expect(subscribed).toHaveBeenCalledOnce());
      expect((await call({ method: 'POST', url: WIFI_API + '/scan' })).statusCode).toBe(202);
    } finally {
      await app.close();
    }
    const response = await stream;
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toMatch(/^text\/event-stream/);
    expect(response.headers['x-frame-options']).toBe('DENY');
    expect(response.body).toContain('event: wifi-state');
    expect(response.body).toContain('"revision":0');
    expect(response.body).toContain('"revision":1');
    expect(response.body).not.toMatch(/password|Cedar House|192\.168/);
  });
});
