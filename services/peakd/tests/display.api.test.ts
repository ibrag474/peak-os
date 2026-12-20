import { afterEach, describe, expect, it, vi } from 'vitest';
import { API, APP_HEADER, DISPLAY_API, SETTINGS_APP, displayState } from '@peak-os/contracts';
import { createApp } from '../src/app.ts';
import { parseBacklights, parseOutputs } from '../src/modules/display/display.linux.ts';
import { createDisplayService } from '../src/modules/display/display.service.ts';
import { MockWifiProvider } from '../src/modules/wifi/providers/mock.provider.ts';
import { createMockDisplayProvider } from './display.fixture.ts';

const host = '127.0.0.1:3800';
const origin = 'http://' + host;
const writeHeaders = { host, origin, [APP_HEADER]: SETTINGS_APP };
const initial = '1920x1080@60.000Hz';
const change = { outputId: 'eDP-1', modeId: '1600x900@60.000Hz' };

let app: ReturnType<typeof createApp> | undefined;
afterEach(async () => {
  vi.useRealTimers();
  await app?.close();
  app = undefined;
});

async function start(display = createMockDisplayProvider()) {
  const server = createApp({
    provider: new MockWifiProvider({ backgroundMs: 0 }),
    origins: [origin],
    livePassword: 'test-password',
    display,
  });
  app = server;
  const session = await server.inject({
    method: 'POST',
    url: API + '/session',
    headers: {
      ...writeHeaders,
      authorization: 'Basic ' + Buffer.from('peak:test-password').toString('base64'),
    },
  });
  expect(session.statusCode).toBe(200);
  const cookie = String(session.headers['set-cookie']).split(';')[0]!;
  return { server, headers: { ...writeHeaders, cookie } };
}

describe('Display API', () => {
  it('updates brightness with an authenticated, valid same-origin request', async () => {
    const { server, headers } = await start();
    const url = DISPLAY_API + '/brightness';
    const method = 'PUT' as const;
    const payload = { deviceId: 'mock_backlight', brightnessPercent: 35 };
    expect((await server.inject({ url, method, headers: writeHeaders, payload })).statusCode).toBe(
      401,
    );
    expect(
      (
        await server.inject({
          url,
          method,
          headers: { ...headers, origin: 'https://other.invalid' },
          payload,
        })
      ).statusCode,
    ).toBe(403);
    for (const bad of [
      { ...payload, brightnessPercent: 0 },
      { ...payload, brightnessPercent: 101 },
      { ...payload, deviceId: '*' },
    ]) {
      expect((await server.inject({ url, method, headers, payload: bad })).statusCode).toBe(400);
    }
    const result = await server.inject({ url, method, headers, payload });
    expect(result.statusCode).toBe(200);
    expect(displayState.parse(result.json()).backlights?.[0]?.brightnessPercent).toBe(35);
  });

  it('keeps resolution available when brightness cannot be read', async () => {
    const provider = createMockDisplayProvider();
    provider.backlights = async () => {
      throw new Error('device unavailable');
    };
    const { server, headers } = await start(provider);
    const result = await server.inject({ url: DISPLAY_API + '/state', headers });
    expect(displayState.parse(result.json())).toMatchObject({
      backlights: null,
      outputs: [{ id: 'eDP-1', currentModeId: initial }],
    });
  });

  it('checks supported modes, allows one preview, and reverts or keeps the exact trial', async () => {
    const { server, headers } = await start();
    const url = DISPLAY_API + '/resolution';
    const options = { method: 'POST' as const, headers };
    const unknownMode = await server.inject({
      ...options,
      url,
      payload: { ...change, modeId: '800x600' },
    });
    expect(unknownMode.statusCode).toBe(409);
    expect(unknownMode.json().error.code).toBe('MODE_UNAVAILABLE');

    const preview = await server.inject({ ...options, url, payload: change });
    const first = displayState.parse(preview.json());
    expect(first.outputs?.[0]?.currentModeId).toBe(change.modeId);
    expect(first.trial).not.toBeNull();
    expect((await server.inject({ ...options, url, payload: change })).statusCode).toBe(409);

    const revert = await server.inject({
      ...options,
      url: `${url}/${first.trial?.id}/revert`,
      payload: {},
    });
    expect(displayState.parse(revert.json())).toMatchObject({
      trial: null,
      outputs: [{ currentModeId: initial }],
    });

    const second = displayState.parse(
      (await server.inject({ ...options, url, payload: change })).json(),
    );
    const stale = await server.inject({
      ...options,
      url: `${url}/${first.trial?.id}/keep`,
      payload: {},
    });
    expect(stale.json().error.code).toBe('MODE_TRIAL_ENDED');
    const keep = await server.inject({
      ...options,
      url: `${url}/${second.trial?.id}/keep`,
      payload: {},
    });
    expect(displayState.parse(keep.json())).toMatchObject({
      trial: null,
      outputs: [{ currentModeId: change.modeId }],
    });
  });
});

describe('Display service', () => {
  it('restores the original mode after 15 seconds without a browser request', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance'] });
    const provider = createMockDisplayProvider();
    const service = createDisplayService(provider, vi.fn());

    await service.startPreview(change);
    const preview = await service.state();
    expect(preview.trial).not.toBeNull();
    await vi.advanceTimersByTimeAsync(14_999);
    expect((await provider.outputs())[0]?.currentModeId).toBe(change.modeId);
    await vi.advanceTimersByTimeAsync(1);
    expect(await service.state()).toMatchObject({
      trial: null,
      outputs: [{ currentModeId: initial }],
    });
    await expect(service.finishPreview(preview.trial!.id, true)).rejects.toMatchObject({
      code: 'MODE_TRIAL_ENDED',
    });
  });

  it('restores the original mode when an apply reports failure after changing the output', async () => {
    const provider = createMockDisplayProvider();
    const setMode = provider.setMode;
    provider.setMode = async (request) => {
      await setMode(request);
      if (request.modeId === change.modeId) throw new Error('command failed');
    };
    const service = createDisplayService(provider, vi.fn());
    await expect(service.startPreview(change)).rejects.toMatchObject({
      code: 'MODE_CHANGE_FAILED',
    });
    expect(await service.state()).toMatchObject({
      trial: null,
      outputs: [{ currentModeId: initial }],
    });
  });
});

describe('Debian display CLI output', () => {
  it('parses active outputs, current and preferred modes, and fractional refresh rates', () => {
    const result = parseOutputs(
      [
        'eDP-1 "Internal screen"',
        '  Enabled: yes',
        '  Modes:',
        '    1920x1080 px, 59.950001 Hz (preferred, current)',
        '    1600x900 px, 60.000000 Hz',
        '    1280x720 px',
        '  Position: 0,0',
        'HDMI-A-1 "External screen"',
        '  Enabled: no',
        '  Modes:',
        '    1920x1080 px, 60.000000 Hz (preferred)',
      ].join('\n'),
    );
    expect(result).toEqual([
      {
        id: 'eDP-1',
        description: 'Internal screen',
        currentModeId: '1920x1080@59.950Hz',
        modes: [
          {
            id: '1920x1080@59.950Hz',
            width: 1920,
            height: 1080,
            refreshMilliHz: 59950,
            preferred: true,
          },
          {
            id: '1600x900@60.000Hz',
            width: 1600,
            height: 900,
            refreshMilliHz: 60000,
            preferred: false,
          },
          { id: '1280x720', width: 1280, height: 720, refreshMilliHz: 0, preferred: false },
        ],
      },
    ]);
  });

  it('only accepts valid backlight rows and ignores LED devices', () => {
    expect(
      parseBacklights(
        [
          'intel_backlight,backlight,931,50%,1862',
          'amdgpu_bl1,backlight,0,0%,255',
          'input3::capslock,leds,1,100%,1',
          'usb,backlight,1,100%,0',
          'bad*,backlight,1,100%,1',
        ].join('\n'),
      ),
    ).toEqual([
      { id: 'intel_backlight', level: 931, maximum: 1862 },
      { id: 'amdgpu_bl1', level: 0, maximum: 255 },
    ]);
  });
});
