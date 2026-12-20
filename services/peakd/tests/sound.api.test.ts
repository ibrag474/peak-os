import { afterEach, describe, expect, it } from 'vitest';
import {
  API,
  APP_HEADER,
  SETTINGS_APP,
  SOUND_API,
  muteRequest,
  volumeRequest,
} from '@peak-os/contracts';
import { createApp } from '../src/app.ts';
import { parseVolume } from '../src/modules/sound/sound.provider.ts';
import { MockWifiProvider } from '../src/modules/wifi/providers/mock.provider.ts';

const host = '127.0.0.1:3800';
const origin = 'http://' + host;
const writeHeaders = { host, origin, [APP_HEADER]: SETTINGS_APP };
let app: ReturnType<typeof createApp> | undefined;

function start(livePassword?: string) {
  app = createApp({
    provider: new MockWifiProvider({ backgroundMs: 0 }),
    origins: [origin],
    livePassword,
  });
  return app;
}

afterEach(async () => {
  await app?.close();
  app = undefined;
});

describe('Sound API', () => {
  it('requires an authenticated local session even when Wi-Fi uses its demo provider', async () => {
    const server = start();
    expect((await server.inject({ url: SOUND_API + '/state', headers: { host } })).statusCode).toBe(
      401,
    );
    const session = await server.inject({
      method: 'POST',
      url: API + '/session',
      headers: writeHeaders,
    });
    const cookie = String(session.headers['set-cookie']).split(';')[0]!;
    expect(
      (await server.inject({ url: SOUND_API + '/state', headers: { host, cookie } })).statusCode,
    ).toBe(403);
    expect(
      (
        await server.inject({
          method: 'PUT',
          url: SOUND_API + '/volume',
          headers: { ...writeHeaders, cookie },
          payload: { volumePercent: 35 },
        })
      ).statusCode,
    ).toBe(403);
  });

  it('validates sign-in and rejects malformed or cross-origin requests before touching audio', async () => {
    const server = start('test-password');
    const authorization = 'Basic ' + Buffer.from('peak:test-password').toString('base64');
    const verify = { method: 'HEAD' as const, url: API + '/session' };
    const challenge = await server.inject({ ...verify, headers: { host } });
    expect(challenge.statusCode).toBe(401);
    expect(challenge.headers['www-authenticate']).toMatch(/^Basic /);
    expect((await server.inject({ ...verify, headers: { host, authorization } })).statusCode).toBe(
      204,
    );
    const session = await server.inject({
      method: 'POST',
      url: API + '/session',
      headers: { ...writeHeaders, authorization },
    });
    expect(session.statusCode).toBe(200);
    const cookie = String(session.headers['set-cookie']).split(';')[0]!;
    const headers = { ...writeHeaders, cookie };
    const method = 'PUT' as const;
    const url = SOUND_API + '/volume';
    const payload = { volumePercent: 35 };
    expect(
      (
        await server.inject({
          method,
          url,
          headers: { ...headers, origin: 'https://other.invalid' },
          payload,
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await server.inject({
          method,
          url,
          headers: { ...headers, [APP_HEADER]: 'other' },
          payload,
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (await server.inject({ method, url: url + '?output=other', headers, payload })).statusCode,
    ).toBe(400);
    expect(
      (await server.inject({ url: SOUND_API + '/state?output=other', headers: { host, cookie } }))
        .statusCode,
    ).toBe(400);
    for (const bad of [
      { volumePercent: -1 },
      { volumePercent: 101 },
      { volumePercent: 1.5 },
      { volumePercent: '35' },
      { ...payload, muted: true },
    ]) {
      expect((await server.inject({ method, url, headers, payload: bad })).statusCode).toBe(400);
    }
    expect(volumeRequest.parse({ volumePercent: 0 }).volumePercent).toBe(0);
    expect(volumeRequest.parse({ volumePercent: 100 }).volumePercent).toBe(100);
  });

  it('parses the level and mute flag reported by wpctl', () => {
    expect(parseVolume('Volume: 0.00\n')).toEqual({ volumePercent: 0, muted: false });
    expect(parseVolume('Volume: 0.29 [MUTED]\n')).toEqual({ volumePercent: 29, muted: true });
    expect(parseVolume('Volume: 1.30\n')).toEqual({ volumePercent: 130, muted: false });
    expect(parseVolume('Volume: -0.02')).toBeUndefined();
    expect(parseVolume('Volume: NaN')).toBeUndefined();
    expect(parseVolume('Volume: 0,35')).toBeUndefined();
    expect(parseVolume('Could not connect to PipeWire')).toBeUndefined();
  });

  it('requires an authenticated same-origin write with an explicit mute boolean', async () => {
    const server = start('test-password');
    const method = 'PUT' as const;
    const url = SOUND_API + '/mute';
    expect(
      (await server.inject({ method, url, headers: writeHeaders, payload: { muted: true } }))
        .statusCode,
    ).toBe(401);

    const authorization = 'Basic ' + Buffer.from('peak:test-password').toString('base64');
    const session = await server.inject({
      method: 'POST',
      url: API + '/session',
      headers: { ...writeHeaders, authorization },
    });
    expect(session.statusCode).toBe(200);
    const cookie = String(session.headers['set-cookie']).split(';')[0]!;
    const headers = { ...writeHeaders, cookie };
    expect(
      (
        await server.inject({
          method,
          url,
          headers: { ...headers, origin: 'https://other.invalid' },
          payload: { muted: false },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await server.inject({
          method,
          url,
          headers: { ...headers, [APP_HEADER]: 'other' },
          payload: { muted: false },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await server.inject({
          method,
          url: url + '?output=other',
          headers,
          payload: { muted: false },
        })
      ).statusCode,
    ).toBe(400);
    for (const payload of [
      {},
      { muted: 1 },
      { muted: 'toggle' },
      { muted: false, volumePercent: 35 },
    ]) {
      expect((await server.inject({ method, url, headers, payload })).statusCode).toBe(400);
    }
    expect(muteRequest.parse({ muted: true }).muted).toBe(true);
    expect(muteRequest.parse({ muted: false }).muted).toBe(false);
  });
});
