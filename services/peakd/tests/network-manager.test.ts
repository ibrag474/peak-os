import { afterEach, describe, expect, it, vi } from 'vitest';
import { API, APP_HEADER, SETTINGS_APP, WIFI_API, wifiState } from '@peak-os/contracts';
import { createApp } from '../src/app.ts';
import {
  BusError,
  readReply,
  type NetworkManagerBus,
  type Properties,
} from '../src/modules/wifi/providers/network-manager/busctl.ts';
import { NetworkManagerProvider } from '../src/modules/wifi/providers/network-manager/network-manager.provider.ts';

const root = '/org/freedesktop/NetworkManager';
const wifiDevice = root + '/Devices/2';
const wiredDevice = root + '/Devices/1';
const apPath = (index: number) => root + '/AccessPoint/' + index;
const field = (type: string, data: unknown) => ({ type, data });
const scanOptions = { idleMs: 200, scanPollMs: 50, scanTimeoutMs: 500 };

function fixtures() {
  const values = {
    devices: [wiredDevice, wifiDevice],
    radio: true,
    hardware: true,
    scanAt: 900,
    wlan: true,
    paths: [apPath(1), apPath(2), apPath(3), apPath(4), apPath(5), apPath(6)],
    connected: apPath(1),
    ipv4: 0,
    ipv6: 0,
  };

  function ap(ssid: string, strength: number, rsn = 0, flags = 0): Properties {
    return {
      Ssid: field('ay', Array.from(Buffer.from(ssid))),
      Strength: field('y', strength),
      Flags: field('u', flags),
      WpaFlags: field('u', 0),
      RsnFlags: field('u', rsn),
    };
  }
  const accessPoints = new Map([
    [apPath(1), ap('Mint Guest', 63)],
    [apPath(2), ap('Mint Guest', 85)],
    [apPath(3), ap('Mint Guest', 72, 0x100, 1)],
    [apPath(4), ap('Café \u202e', 58, 0x400, 1)],
    [apPath(5), ap('', 91)],
    [apPath(6), ap('Encrypted Guest', 25, 0x800, 1)],
  ]);
  const bus = {
    manager: vi.fn(async () => ({
      WirelessEnabled: field('b', values.radio),
      WirelessHardwareEnabled: field('b', values.hardware),
      RadioFlags: field('u', values.wlan ? 1 : 0),
    })),
    devices: vi.fn(async () => values.devices),
    device: vi.fn(async (path) =>
      path === wifiDevice
        ? {
            DeviceType: field('u', 2),
            State: field('u', 100),
            Managed: field('b', true),
            Ip4Connectivity: field('u', values.ipv4),
            Ip6Connectivity: field('u', values.ipv6),
            HwAddress: field('s', '02:00:00:00:01:02'),
            Ip4Config: field('o', root + '/IP4Config/4'),
          }
        : ({ DeviceType: field('u', 1) } as Properties),
    ),
    wifi: vi.fn(async () => ({
      ActiveAccessPoint: field('o', values.connected),
      AccessPoints: field('ao', values.paths),
      LastScan: field('x', values.scanAt),
    })),
    accessPoint: vi.fn(async (path) => {
      const match = accessPoints.get(path);
      if (!match) throw new BusError('missing');
      return match;
    }),
    ipConfig: vi.fn(async () => ({
      AddressData: field('aa{sv}', [{ address: field('s', '192.0.2.3') }]),
    })),
    scan: vi.fn(async () => {}),
  } satisfies NetworkManagerBus;
  return { bus, values };
}

let provider: NetworkManagerProvider | undefined;
afterEach(() => {
  provider?.close();
  provider = undefined;
  vi.useRealTimers();
});

describe('NetworkManager discovery', () => {
  it('parses busctl method reply tuples without confusing them with property payloads', () => {
    expect(
      readReply('{"type":"a{sv}","data":[{"Strength":{"type":"y","data":72}}]}', 'a{sv}'),
    ).toEqual({
      Strength: { type: 'y', data: 72 },
    });
    expect(readReply('{"type":"ao","data":[[]]}', 'ao')).toEqual([]);
    expect(() => readReply('{"type":"u","data":72}', 'ao')).toThrow();
  });

  it('groups APs by SSID bytes and security, preserving association and stable opaque IDs', async () => {
    vi.useFakeTimers();
    const { bus, values } = fixtures();
    provider = await NetworkManagerProvider.start(bus, scanOptions);
    const state = wifiState.parse(provider.getState());
    expect(state).toMatchObject({
      provider: 'network-manager',
      canManage: false,
      canScan: true,
      enabled: true,
      profiles: [],
    });
    expect(state.networks.map(({ ssid, security, signal }) => [ssid, security, signal])).toEqual([
      ['Mint Guest', 'open', 85],
      ['Mint Guest', 'wpa2-personal', 72],
      ['Café \ufffd', 'wpa3-personal', 58],
      ['Encrypted Guest', 'unsupported', 25],
    ]);
    expect(state.connection).toMatchObject({
      network: { id: state.networks[0]?.id, signal: 63 },
      profileId: null,
      connectivity: 'unknown',
      macAddress: '02:00:00:00:01:02',
      ipAddress: '192.0.2.3',
    });
    expect(JSON.stringify(state)).not.toContain(root);
    values.paths.reverse();
    await vi.advanceTimersByTimeAsync(200);
    expect(provider.getState().networks).toEqual(state.networks);
    expect(provider.getState().revision).toBe(state.revision);
    values.ipv6 = 4;
    await vi.advanceTimersByTimeAsync(200);
    expect(provider.getState().connection?.connectivity).toBe('internet');
  });

  it('reports absent and hardware-blocked radios without reading access points', async () => {
    const { bus, values } = fixtures();
    values.devices = [];
    values.wlan = false;
    provider = await NetworkManagerProvider.start(bus, scanOptions);
    expect(provider.getState().adapter).toBe('missing');
    expect(() => provider?.scan()).toThrow(
      expect.objectContaining({ code: 'ADAPTER_UNAVAILABLE' }),
    );
    provider.close();
    values.hardware = false;
    values.wlan = true;
    provider = await NetworkManagerProvider.start(bus, scanOptions);
    expect(provider.getState().adapter).toBe('blocked');
    expect(bus.accessPoint).not.toHaveBeenCalled();
  });

  it('fails closed at startup and recovers after a running bus failure', async () => {
    vi.useFakeTimers();
    const { bus } = fixtures();
    bus.manager.mockRejectedValueOnce(new BusError());
    await expect(NetworkManagerProvider.start(bus, scanOptions)).rejects.toMatchObject({
      code: 'PROVIDER_UNAVAILABLE',
    });
    provider = await NetworkManagerProvider.start(bus, scanOptions);
    const notices = vi.fn();
    provider.subscribe(notices);
    bus.manager.mockRejectedValueOnce(new BusError());
    await vi.advanceTimersByTimeAsync(200);
    expect(provider.getState()).toMatchObject({ providerAvailable: false, canScan: false });
    expect(() => provider?.scan()).toThrow(
      expect.objectContaining({ code: 'PROVIDER_UNAVAILABLE' }),
    );
    await vi.advanceTimersByTimeAsync(200);
    expect(provider.getState()).toMatchObject({ providerAvailable: true, canScan: true });
    expect(notices).toHaveBeenCalledTimes(2);
  });
});

describe('NetworkManager scanning', () => {
  it('returns an operation, rejects concurrent requests, and completes after LastScan advances', async () => {
    vi.useFakeTimers();
    const { bus, values } = fixtures();
    provider = await NetworkManagerProvider.start(bus, scanOptions);
    const { operationId } = provider.scan();
    expect(() => provider?.scan()).toThrow(expect.objectContaining({ code: 'CONFLICT' }));
    await vi.advanceTimersByTimeAsync(100);
    expect(provider.getState().operations).toEqual([{ id: operationId, kind: 'scan' }]);
    expect(bus.scan).toHaveBeenCalledWith(wifiDevice, expect.any(AbortSignal));
    values.scanAt++;
    await vi.advanceTimersByTimeAsync(100);
    expect(provider.getState().scan.lastCompletedAt).toBeTruthy();
    expect(provider.getState().recentOperations[0]).toMatchObject({
      id: operationId,
      result: { status: 'success' },
    });
  });

  it('does not count a scan completed before the new request as its result', async () => {
    vi.useFakeTimers();
    const { bus, values } = fixtures();
    provider = await NetworkManagerProvider.start(bus, scanOptions);
    values.scanAt++;
    const { operationId } = provider.scan();
    await vi.advanceTimersByTimeAsync(100);
    expect(provider.getState().operations).toEqual([{ id: operationId, kind: 'scan' }]);
    values.scanAt++;
    await vi.advanceTimersByTimeAsync(100);
    expect(provider.getState().recentOperations[0]?.result.status).toBe('success');
  });

  it('reports scan denial, completion timeout, and devices disappearing mid-scan', async () => {
    vi.useFakeTimers();
    const { bus, values } = fixtures();
    provider = await NetworkManagerProvider.start(bus, scanOptions);
    bus.scan.mockRejectedValueOnce(new BusError('denied'));
    provider.scan();
    await vi.advanceTimersByTimeAsync(10);
    expect(provider.getState().recentOperations[0]?.result).toEqual({
      status: 'failed',
      code: 'SCAN_DENIED',
    });

    provider.scan();
    await vi.advanceTimersByTimeAsync(550);
    expect(provider.getState().recentOperations[0]?.result).toEqual({
      status: 'failed',
      code: 'SCAN_TIMEOUT',
    });

    provider.scan();
    values.radio = false;
    await vi.advanceTimersByTimeAsync(80);
    expect(provider.getState().recentOperations[0]?.result).toEqual({
      status: 'failed',
      code: 'SCAN_FAILED',
    });
    expect(provider.getState().enabled).toBe(false);
  });

  it('rejects all configuration operations at the hardware boundary', async () => {
    const { bus } = fixtures();
    provider = await NetworkManagerProvider.start(bus, scanOptions);
    for (const method of [
      'setEnabled',
      'connect',
      'disconnect',
      'forget',
      'updateProfile',
      'cancel',
    ] as const) {
      expect(() => provider?.[method]()).toThrow(expect.objectContaining({ code: 'READ_ONLY' }));
    }
    expect(bus.scan).not.toHaveBeenCalled();
  });
});

describe('live local session', () => {
  it('requires the terminal credential and issues a browser session with scan permission only', async () => {
    const { bus } = fixtures();
    provider = await NetworkManagerProvider.start(bus, scanOptions);
    const origin = 'http://127.0.0.1:3800';
    const headers = { host: '127.0.0.1:3800', origin, [APP_HEADER]: SETTINGS_APP };
    const livePassword = 'fictional-test-credential';
    const authorization = 'Basic ' + Buffer.from('peak:' + livePassword).toString('base64');
    expect(() => createApp({ provider: provider!, origins: [origin] })).toThrow(
      /local developer credential/,
    );
    const app = createApp({ provider, origins: [origin], livePassword });

    try {
      const root = await app.inject({ url: '/', headers: { host: headers.host } });
      expect(root.statusCode).toBe(401);
      expect(root.headers['www-authenticate']).toMatch(/Basic realm=/);
      const unpaired = await app.inject({ method: 'POST', url: API + '/session', headers });
      expect(unpaired.statusCode).toBe(401);
      const mismatch = await app.inject({
        method: 'POST',
        url: API + '/session',
        headers: { ...headers, origin: 'https://other.invalid', authorization },
      });
      expect(mismatch.statusCode).toBe(403);
      const paired = await app.inject({
        method: 'POST',
        url: API + '/session',
        headers: { ...headers, authorization },
      });
      expect(paired.statusCode).toBe(200);
      const cookie = String(paired.headers['set-cookie']).split(';')[0]!;
      const session = { ...headers, cookie };
      const state = await app.inject({ url: WIFI_API + '/state', headers: session });
      expect(state.statusCode).toBe(200);
      expect(wifiState.parse(state.json()).canManage).toBe(false);
      expect(state.body).not.toContain(livePassword);
      const denied = await app.inject({
        method: 'PUT',
        url: WIFI_API + '/radio',
        headers: session,
        payload: { enabled: false },
      });
      expect(denied.statusCode).toBe(403);
      expect(denied.json()).toMatchObject({ error: { code: 'READ_ONLY' } });
      const scan = await app.inject({ method: 'POST', url: WIFI_API + '/scan', headers: session });
      expect(scan.statusCode).toBe(202);
      expect(bus.scan).toHaveBeenCalledOnce();
    } finally {
      await app.close();
    }
  });
});
