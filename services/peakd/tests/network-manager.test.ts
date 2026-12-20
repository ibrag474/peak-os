import { afterEach, describe, expect, it, vi } from 'vitest';
import { API, APP_HEADER, SETTINGS_APP, WIFI_API, wifiState } from '@peak-os/contracts';
import { createApp } from '../src/app.ts';
import { ApiError } from '../src/errors.ts';
import type { Activate } from '../src/modules/wifi/providers/network-manager/activation.ts';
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
    activePath: root + '/ActiveConnection/1',
    activeUuid: '500bb232-e892-4a56-a770-bdddc1899d93',
    checks: true,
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
    setRadio: vi.fn<NetworkManagerBus['setRadio']>(async (enabled) => {
      values.radio = enabled;
      if (!enabled) values.connected = '/';
    }),
    manager: vi.fn(async () => ({
      ConnectivityCheckAvailable: field('b', true),
      ConnectivityCheckEnabled: field('b', values.checks),
      WirelessEnabled: field('b', values.radio),
      WirelessHardwareEnabled: field('b', values.hardware),
      RadioFlags: field('u', values.wlan ? 1 : 0),
    })),
    devices: vi.fn(async () => values.devices),
    device: vi.fn(async (path) =>
      path === wifiDevice
        ? {
            DeviceType: field('u', 2),
            State: field('u', values.connected === '/' ? 30 : 100),
            ActiveConnection: field('o', values.activePath),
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
    active: vi.fn(async () => ({ Uuid: field('s', values.activeUuid) })),
    checkConnectivity: vi.fn<NetworkManagerBus['checkConnectivity']>(async () => {}),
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

describe('NetworkManager radio control', () => {
  it('switches real-mode Wi-Fi off and back on through the authenticated API', async () => {
    const { bus } = fixtures();
    provider = await NetworkManagerProvider.start(bus, { radio: true });
    const origin = 'http://127.0.0.1:3800';
    const headers = { host: '127.0.0.1:3800', origin, [APP_HEADER]: SETTINGS_APP };
    const livePassword = 'fictional-terminal-password';
    const authorization = 'Basic ' + Buffer.from('peak:' + livePassword).toString('base64');
    const app = createApp({ provider, origins: [origin], livePassword });
    const url = WIFI_API + '/radio';
    const payload = { enabled: false };
    try {
      expect((await app.inject({ method: 'PUT', url, headers, payload })).statusCode).toBe(401);
      expect(bus.setRadio).not.toHaveBeenCalled();
      const login = await app.inject({
        method: 'POST',
        url: API + '/session',
        headers: { ...headers, authorization },
      });
      const session = { ...headers, cookie: String(login.headers['set-cookie']).split(';')[0]! };
      const off = await app.inject({ method: 'PUT', url, headers: session, payload });
      expect(off.statusCode).toBe(200);
      expect(wifiState.parse(off.json())).toMatchObject({
        enabled: false,
        adapter: 'available',
        canManage: true,
        canScan: false,
        connection: null,
        networks: [],
      });
      const on = await app.inject({
        method: 'PUT',
        url,
        headers: session,
        payload: { enabled: true },
      });
      expect(on.statusCode).toBe(200);
      expect(wifiState.parse(on.json())).toMatchObject({ enabled: true, canScan: true });
      expect(bus.setRadio.mock.calls.map(([enabled]) => enabled)).toEqual([false, true]);
    } finally {
      await app.close();
    }
  });

  it('reports denied and unconfirmed writes and prevents overlapping changes', async () => {
    const { bus } = fixtures();
    provider = await NetworkManagerProvider.start(bus, { radio: true });
    bus.setRadio.mockRejectedValueOnce(new BusError('denied')).mockResolvedValueOnce(undefined);
    await expect(provider.setEnabled(false)).rejects.toMatchObject({ code: 'RADIO_DENIED' });
    await expect(provider.setEnabled(false)).rejects.toMatchObject({ code: 'RADIO_FAILED' });
    expect(provider.getState().enabled).toBe(true);

    const disabling = provider.setEnabled(false);
    await expect(provider.setEnabled(true)).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(disabling).resolves.toMatchObject({ enabled: false });
  });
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

describe('NetworkManager internet checks', () => {
  it('only confirms a check from fresh Wi-Fi data, independently of other interfaces', async () => {
    vi.useFakeTimers();
    const { bus, values } = fixtures();
    values.ipv4 = 2;
    values.ipv6 = 3;
    const pending = deferred<void>();
    bus.checkConnectivity.mockReturnValueOnce(pending.promise);
    provider = await NetworkManagerProvider.start(bus, scanOptions);
    const networkId = provider.getState().connection!.network.id;
    expect(provider.getState().connection?.connectivity).toBe('captive');
    expect(bus.checkConnectivity).not.toHaveBeenCalled();
    const { operationId } = provider.checkConnectivity({ networkId });
    expect(() => provider?.scan()).toThrow(expect.objectContaining({ code: 'CONFLICT' }));
    expect(() => provider?.checkConnectivity({ networkId })).toThrow(
      expect.objectContaining({ code: 'CONFLICT' }),
    );
    await vi.advanceTimersByTimeAsync(230);
    expect(provider.getState().operations).toEqual([
      { id: operationId, kind: 'connectivity', networkId },
    ]);
    pending.resolve();
    await vi.advanceTimersByTimeAsync(5);
    expect(provider.getState()).toMatchObject({
      connection: { connectivity: 'captive' },
      recentOperations: [{ id: operationId, result: { status: 'success' } }],
    });
    values.ipv4 = 3;
    provider.checkConnectivity({ networkId });
    await vi.advanceTimersByTimeAsync(5);
    expect(provider.getState().connection?.connectivity).toBe('limited');
    values.ipv6 = 4;
    provider.checkConnectivity({ networkId });
    await vi.advanceTimersByTimeAsync(5);
    expect(provider.getState().connection?.connectivity).toBe('internet');
    expect(bus.scan).not.toHaveBeenCalled();
  });

  it('respects disabled checks and refuses stale targets and simulated sign-in', async () => {
    vi.useFakeTimers();
    const { bus, values } = fixtures();
    values.checks = false;
    values.ipv4 = 4;
    provider = await NetworkManagerProvider.start(bus, scanOptions);
    const networkId = provider.getState().connection!.network.id;
    expect(provider.getState()).toMatchObject({
      canCheckConnectivity: false,
      connection: { connectivity: 'unknown' },
    });
    expect(() => provider?.checkConnectivity({ networkId })).toThrow(
      expect.objectContaining({ code: 'CHECK_DISABLED' }),
    );
    values.checks = true;
    await vi.advanceTimersByTimeAsync(200);
    expect(() => provider?.checkConnectivity({ networkId: 'stale' })).toThrow(
      expect.objectContaining({ code: 'CONNECTION_CHANGED' }),
    );
    expect(() => provider?.checkConnectivity({ networkId, simulateSignIn: true })).toThrow(
      expect.objectContaining({ code: 'INVALID_REQUEST' }),
    );
    expect(bus.checkConnectivity).not.toHaveBeenCalled();
    provider.checkConnectivity({ networkId });
    values.connected = apPath(3);
    await vi.advanceTimersByTimeAsync(5);
    expect(provider.getState().recentOperations[0]?.result).toEqual({
      status: 'failed',
      code: 'CONNECTION_CHANGED',
    });
  });

  it('recovers after a denial, timeout and late response without losing the association', async () => {
    vi.useFakeTimers();
    const { bus, values } = fixtures();
    values.ipv4 = 2;
    provider = await NetworkManagerProvider.start(bus, { ...scanOptions, checkTimeoutMs: 100 });
    const networkId = provider.getState().connection!.network.id;
    bus.checkConnectivity.mockRejectedValueOnce(new BusError('denied'));
    provider.checkConnectivity({ networkId });
    await vi.advanceTimersByTimeAsync(5);
    expect(provider.getState().recentOperations[0]?.result).toEqual({
      status: 'failed',
      code: 'CHECK_DENIED',
    });
    const pending = deferred<void>();
    bus.checkConnectivity.mockReturnValueOnce(pending.promise);
    provider.checkConnectivity({ networkId });
    await vi.advanceTimersByTimeAsync(105);
    expect(bus.checkConnectivity.mock.calls[1]?.[0].aborted).toBe(true);
    expect(provider.getState().recentOperations[0]?.result).toEqual({
      status: 'failed',
      code: 'CHECK_TIMEOUT',
    });
    expect(provider.getState().connection?.network.id).toBe(networkId);
    values.ipv4 = 4;
    provider.checkConnectivity({ networkId });
    pending.resolve();
    await vi.advanceTimersByTimeAsync(5);
    expect(provider.getState().connection?.connectivity).toBe('internet');
    expect(provider.getState().recentOperations.map(({ result }) => result.status)).toEqual([
      'success',
      'failed',
      'failed',
    ]);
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
    const api = provider;
    const mutations = [
      () => api.setEnabled(false),
      () => api.connect({ networkId: 'stale' }),
      () => api.cancel('unowned'),
      () => api.disconnect(),
    ];
    for (const mutate of mutations) {
      expect(mutate).toThrow(expect.objectContaining({ code: 'READ_ONLY' }));
    }
    await expect(api.forget('unknown')).rejects.toMatchObject({ code: 'READ_ONLY' });
    await expect(api.updateProfile('unknown', { autoConnect: true })).rejects.toMatchObject({
      code: 'READ_ONLY',
    });
    expect(bus.scan).not.toHaveBeenCalled();
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((success, failure) => {
    resolve = success;
    reject = failure;
  });
  return { promise, resolve, reject };
}

function connectionFixture() {
  const { bus, values } = fixtures();
  const connected = deferred<string>();
  const closed = deferred<void>();
  const stop = vi.fn(() => closed.resolve());
  const activate = vi.fn<Activate>(() => ({
    connected: connected.promise,
    closed: closed.promise,
    stop,
  }));
  const options = { ...scanOptions, activate, connectTimeoutMs: 300 };
  return { bus, values, options, activate, connected, closed, stop };
}

describe('temporary NetworkManager connections', () => {
  it('joins a secured AP and allows disconnect only for the activation Peak OS owns', async () => {
    vi.useFakeTimers();
    const { bus, values, options, activate, connected, stop } = connectionFixture();
    provider = await NetworkManagerProvider.start(bus, options);
    const api = provider;
    expect(api.getState()).toMatchObject({
      canConnect: true,
      canDisconnect: false,
      canManage: false,
    });
    expect(() => api.disconnect()).toThrow(expect.objectContaining({ code: 'READ_ONLY' }));
    const point = api.getState().networks.find(({ security }) => security === 'wpa2-personal')!;
    const password = 'fictional test passphrase';
    const { operationId } = api.connect({ networkId: point.id, password });
    expect(activate).toHaveBeenCalledWith(
      operationId,
      wifiDevice,
      {
        path: apPath(3),
        ssid: Array.from(Buffer.from(point.ssid)),
        network: point,
        flags: [1, 0, 0x100],
      },
      password,
    );
    expect(() => api.scan()).toThrow(expect.objectContaining({ code: 'CONFLICT' }));
    const ownPath = root + '/ActiveConnection/2';
    connected.resolve(ownPath);
    values.connected = apPath(3);
    await vi.advanceTimersByTimeAsync(70);
    expect(api.getState().operations).toEqual([
      { id: operationId, kind: 'connect', networkId: point.id },
    ]);
    values.activePath = ownPath;
    await vi.advanceTimersByTimeAsync(50);
    const state = wifiState.parse(api.getState());
    expect(state).toMatchObject({
      canDisconnect: true,
      profiles: [],
      connection: { network: point, profileId: null },
      recentOperations: [{ id: operationId, result: { status: 'success' } }],
    });
    expect(JSON.stringify(state)).not.toContain(password);
    expect(JSON.stringify(state)).not.toContain(root);
    expect(stop).not.toHaveBeenCalled();
    api.disconnect();
    expect(stop).toHaveBeenCalledOnce();
    expect(api.getState().canDisconnect).toBe(false);
    values.connected = '/';
    await vi.advanceTimersByTimeAsync(5);
    expect(api.getState().connection).toBeNull();
  });

  it('rejects invalid credentials, stale ids, unsupported security and persistence before activation', async () => {
    const { bus, options, activate } = connectionFixture();
    provider = await NetworkManagerProvider.start(bus, options);
    const api = provider;
    const state = api.getState();
    const personal = state.networks.find(({ security }) => security === 'wpa2-personal')!;
    const unsupported = state.networks.find(({ security }) => security === 'unsupported')!;
    expect(() => api.connect({ networkId: 'stale' })).toThrow(
      expect.objectContaining({ code: 'NETWORK_NOT_FOUND' }),
    );
    expect(() => api.connect({ networkId: unsupported.id })).toThrow(
      expect.objectContaining({ code: 'UNSUPPORTED_SECURITY' }),
    );
    expect(() => api.connect({ networkId: personal.id, password: 'bad' })).toThrow(
      expect.objectContaining({ code: 'INVALID_WIFI_PASSWORD' }),
    );
    expect(() =>
      api.connect({ networkId: personal.id, password: 'a'.repeat(64), autoConnect: true }),
    ).toThrow(expect.objectContaining({ code: 'READ_ONLY' }));
    expect(activate).not.toHaveBeenCalled();
  });

  it.each(['AUTHENTICATION_FAILED', 'CONNECTION_DENIED', 'NETWORK_NOT_FOUND'] as const)(
    'reports %s and tears down the rejected attempt',
    async (code) => {
      vi.useFakeTimers();
      const { bus, options, connected, stop } = connectionFixture();
      provider = await NetworkManagerProvider.start(bus, options);
      const point = provider
        .getState()
        .networks.find(({ security }) => security === 'wpa3-personal')!;
      const { operationId } = provider.connect({
        networkId: point.id,
        password: 'fictional password',
      });
      connected.reject(new ApiError(code, 409));
      await vi.advanceTimersByTimeAsync(5);
      expect(provider.getState().recentOperations[0]).toMatchObject({
        id: operationId,
        result: { status: 'failed', code },
      });
      expect(stop).toHaveBeenCalledOnce();
    },
  );

  it.each(['cancel', 'timeout', 'close'] as const)(
    'cleans up an open network attempt on %s and ignores late signals',
    async (mode) => {
      vi.useFakeTimers();
      const { bus, values, options, activate, connected, stop } = connectionFixture();
      values.connected = '/';
      provider = await NetworkManagerProvider.start(bus, options);
      const api = provider;
      const point = api.getState().networks.find(({ security }) => security === 'open')!;
      const { operationId } = api.connect({ networkId: point.id });
      expect(activate).toHaveBeenCalledWith(
        operationId,
        wifiDevice,
        expect.objectContaining({ path: apPath(2) }),
        undefined,
      );
      if (mode === 'cancel') {
        expect(() => api.cancel('other')).toThrow(
          expect.objectContaining({ code: 'OPERATION_NOT_FOUND' }),
        );
        api.cancel(operationId);
      } else if (mode === 'close') {
        api.close();
      } else {
        await vi.advanceTimersByTimeAsync(301);
      }
      connected.resolve(values.activePath);
      await vi.advanceTimersByTimeAsync(70);
      expect(stop).toHaveBeenCalledOnce();
      expect(api.getState().canDisconnect).toBe(false);
      if (mode !== 'close') {
        expect(api.getState().recentOperations[0]?.result).toEqual(
          mode === 'cancel'
            ? { status: 'cancelled' }
            : { status: 'failed', code: 'CONNECTION_TIMEOUT' },
        );
      }
    },
  );
});

describe('live local session', () => {
  it('requires the terminal credential and permits scans and checks without configuration access', async () => {
    const { bus } = fixtures();
    provider = await NetworkManagerProvider.start(bus, scanOptions);
    const origin = 'http://127.0.0.1:3800';
    const headers = { host: '127.0.0.1:3800', origin, [APP_HEADER]: SETTINGS_APP };
    const livePassword = 'fictional-test-credential';
    const authorization = 'Basic ' + Buffer.from('peak:' + livePassword).toString('base64');
    expect(() => createApp({ provider: provider!, origins: [origin] })).toThrow(
      /authenticated local session/,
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
      const networkId = provider.getState().connection!.network.id;
      const check = {
        method: 'POST' as const,
        url: WIFI_API + '/connectivity',
        payload: { networkId },
      };
      expect((await app.inject({ ...check, headers })).statusCode).toBe(401);
      expect(
        (await app.inject({ ...check, headers: { ...session, origin: 'https://other.invalid' } }))
          .statusCode,
      ).toBe(403);
      expect(bus.checkConnectivity).not.toHaveBeenCalled();
      expect((await app.inject({ ...check, headers: session })).statusCode).toBe(202);
      await vi.waitFor(() => expect(provider?.getState().operations).toHaveLength(0));
      expect(bus.checkConnectivity).toHaveBeenCalledOnce();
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

describe('connection permissions', () => {
  it('permits only authenticated same-origin join and cancel, with radio and saved profiles denied', async () => {
    const { bus, options, activate, stop } = connectionFixture();
    provider = await NetworkManagerProvider.start(bus, options);
    const origin = 'http://127.0.0.1:3800';
    const headers = { host: '127.0.0.1:3800', origin, [APP_HEADER]: SETTINGS_APP };
    const livePassword = 'fictional-test-credential';
    const authorization = 'Basic ' + Buffer.from('peak:' + livePassword).toString('base64');
    const app = createApp({ provider, origins: [origin], livePassword });
    const network = provider
      .getState()
      .networks.find(({ security }) => security === 'wpa2-personal')!;
    const password = 'fictional Wi-Fi passphrase';
    const payload = { networkId: network.id, password };
    try {
      const url = WIFI_API + '/connect';
      expect(
        (await app.inject({ method: 'POST', url, headers: { ...headers, authorization }, payload }))
          .statusCode,
      ).toBe(401);
      const paired = await app.inject({
        method: 'POST',
        url: API + '/session',
        headers: { ...headers, authorization },
      });
      const cookie = String(paired.headers['set-cookie']).split(';')[0]!;
      const session = { ...headers, cookie };
      expect(
        (
          await app.inject({
            method: 'POST',
            url,
            headers: { ...session, origin: 'https://other.invalid' },
            payload,
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await app.inject({
            method: 'POST',
            url,
            headers: { ...session, [APP_HEADER]: 'other-app' },
            payload,
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await app.inject({
            method: 'PUT',
            url: WIFI_API + '/radio',
            headers: session,
            payload: { enabled: false },
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await app.inject({
            method: 'DELETE',
            url: WIFI_API + '/profiles/71533637-2474-4984-8e10-f71acd78e765',
            headers: session,
          })
        ).statusCode,
      ).toBe(403);
      expect(activate).not.toHaveBeenCalled();
      const result = await app.inject({ method: 'POST', url, headers: session, payload });
      expect(result.statusCode).toBe(202);
      expect(activate).toHaveBeenCalledOnce();
      expect(result.body).not.toContain(password);
      const cancelled = await app.inject({
        method: 'DELETE',
        url: WIFI_API + '/operations/' + result.json().operationId,
        headers: session,
      });
      expect(cancelled.statusCode).toBe(200);
      expect(cancelled.body).not.toContain(password);
      expect(stop).toHaveBeenCalledOnce();
    } finally {
      await app.close();
    }
  });
});

const privateProfileId = 'c2dcdb18-54e5-436b-9352-19f748422083';

function profileFixture() {
  const fixture = connectionFixture();
  const saved = {
    uuid: privateProfileId,
    ssid: Array.from(Buffer.from('Mint Guest')),
    security: 'wpa2-personal' as const,
    autoConnect: false,
  };
  let records = [saved];
  const profiles = {
    list: vi.fn(async () => records),
    remember: vi.fn(async ({ uuid }: { uuid: string }) => {
      records = [...records, { ...saved, uuid, security: 'wpa2-personal' }];
      return null;
    }),
    update: vi.fn(async (uuid: string, autoConnect: boolean) => {
      records = records.map((entry) => (entry.uuid === uuid ? { ...entry, autoConnect } : entry));
      return null;
    }),
    forget: vi.fn(async (uuid: string) => {
      records = records.filter((entry) => entry.uuid !== uuid);
      return null;
    }),
    disconnect: vi.fn(async () => {
      fixture.values.connected = '/';
      return null;
    }),
  };
  return { ...fixture, profiles, options: { ...fixture.options, profiles }, saved };
}

describe('saved NetworkManager profiles', () => {
  it('reads and edits a private profile with the radio disabled and preserves its UUID on restart', async () => {
    const { bus, options, profiles, values } = profileFixture();
    values.radio = false;
    provider = await NetworkManagerProvider.start(bus, options);
    expect(provider.getState()).toMatchObject({
      enabled: false,
      canManage: false,
      canManageProfiles: true,
      canRememberConnection: false,
      profiles: [{ uuid: privateProfileId, autoConnect: false }],
    });
    const updated = await provider.updateProfile(privateProfileId, { autoConnect: true });
    expect(updated.profiles[0]?.autoConnect).toBe(true);
    expect(profiles.update).toHaveBeenCalledWith(privateProfileId, true, expect.any(AbortSignal));
    provider.close();
    provider = await NetworkManagerProvider.start(bus, options);
    expect(provider.getState().profiles[0]).toMatchObject({
      uuid: privateProfileId,
      autoConnect: true,
    });
    await expect(provider.forget('500bb232-e892-4a56-a770-bdddc1899d93')).rejects.toMatchObject({
      code: 'PROFILE_NOT_FOUND',
    });
    expect(profiles.forget).not.toHaveBeenCalled();
    expect((await provider.forget(privateProfileId)).profiles).toEqual([]);
  });

  it('forgets the active profile and stays disconnected after discovery and restart', async () => {
    vi.useFakeTimers();
    const { bus, options, profiles, values } = profileFixture();
    values.activeUuid = privateProfileId;
    values.connected = apPath(3);
    provider = await NetworkManagerProvider.start(bus, options);
    const networkId = provider.getState().connection!.network.id;

    await provider.forget(privateProfileId);
    await vi.advanceTimersByTimeAsync(scanOptions.idleMs);
    expect(provider.getState()).toMatchObject({ connection: null, profiles: [] });
    expect(profiles.disconnect).toHaveBeenCalledWith(
      { active: values.activePath, device: wifiDevice, uuid: privateProfileId },
      expect.any(AbortSignal),
    );
    expect(profiles.disconnect).toHaveBeenCalledBefore(profiles.forget);
    expect(() => provider!.connect({ networkId })).toThrow(
      expect.objectContaining({ code: 'INVALID_WIFI_PASSWORD' }),
    );
    provider.close();
    provider = await NetworkManagerProvider.start(bus, options);
    expect(provider.getState()).toMatchObject({ connection: null, profiles: [] });
  });

  it('reports a failed deletion when the profile still exists after the write', async () => {
    const { bus, options, profiles, values } = profileFixture();
    values.activeUuid = privateProfileId;
    values.connected = apPath(3);
    profiles.forget.mockResolvedValueOnce(null);
    provider = await NetworkManagerProvider.start(bus, options);
    await expect(provider.forget(privateProfileId)).rejects.toMatchObject({
      code: 'PROFILE_FAILED',
    });
    expect(provider.getState()).toMatchObject({
      connection: null,
      profiles: [{ uuid: privateProfileId }],
    });
  });

  it('never disconnects an unrelated activation on the same network', async () => {
    const { bus, options, profiles, values } = profileFixture();
    values.connected = apPath(3);
    provider = await NetworkManagerProvider.start(bus, options);
    const before = provider.getState().connection;
    expect(before?.network.id).toBe(provider.getState().profiles[0]?.networkId);
    const after = await provider.forget(privateProfileId);
    expect(profiles.disconnect).not.toHaveBeenCalled();
    expect(after.connection).toEqual(before);
    expect(after.profiles).toEqual([]);
  });

  it('ignores a stale profile poll racing a preference change', async () => {
    vi.useFakeTimers();
    const { bus, options, profiles, saved } = profileFixture();
    provider = await NetworkManagerProvider.start(bus, options);
    const stale = deferred<(typeof saved)[]>();
    profiles.list.mockImplementationOnce(() => stale.promise);
    await vi.advanceTimersByTimeAsync(scanOptions.idleMs);
    await provider.updateProfile(privateProfileId, { autoConnect: true });
    stale.resolve([saved]);
    const changes = vi.fn();
    provider.subscribe(changes);
    await vi.advanceTimersByTimeAsync(10);
    expect(provider.getState().profiles[0]?.autoConnect).toBe(true);
    expect(changes).not.toHaveBeenCalled();
  });

  it('reconnects by exact profile UUID and disconnects without asking NetworkManager to delete it', async () => {
    vi.useFakeTimers();
    const { bus, values, options, activate, profiles, connected, stop } = profileFixture();
    provider = await NetworkManagerProvider.start(bus, options);
    const api = provider;
    const saved = api.getState().profiles[0]!;
    expect(() =>
      api.connect({
        networkId: saved.networkId,
        profileId: saved.uuid,
        password: 'fictional-passphrase',
      }),
    ).toThrow(expect.objectContaining({ code: 'INVALID_REQUEST' }));
    const { operationId } = api.connect({ networkId: saved.networkId, profileId: saved.uuid });
    expect(activate).toHaveBeenCalledWith(
      operationId,
      wifiDevice,
      expect.objectContaining({ path: apPath(3) }),
      undefined,
      saved.uuid,
    );
    values.activeUuid = saved.uuid;
    values.connected = apPath(3);
    values.activePath = root + '/ActiveConnection/99';
    connected.resolve(values.activePath);
    await vi.advanceTimersByTimeAsync(10);
    expect(api.getState().connection?.profileId).toBe(saved.uuid);
    expect(api.getState().recentOperations[0]?.result.status).toBe('success');
    expect(stop).toHaveBeenCalledWith(true);
    expect(api.getState().canRememberConnection).toBe(false);
    await api.disconnect();
    expect(profiles.disconnect).toHaveBeenCalledWith(
      { active: values.activePath, device: wifiDevice, uuid: saved.uuid },
      expect.any(AbortSignal),
    );
    expect(profiles.forget).not.toHaveBeenCalled();
    expect(api.getState().profiles).toEqual([saved]);
  });

  it('automatically saves the confirmed connection once and leaves auto-connect off', async () => {
    vi.useFakeTimers();
    const { bus, options, values, profiles, connected } = profileFixture();
    await profiles.forget(privateProfileId);
    provider = await NetworkManagerProvider.start(bus, options);
    const api = provider;
    const point = api.getState().networks.find(({ security }) => security === 'wpa2-personal')!;
    const save = deferred<null>();
    const persist = profiles.remember.getMockImplementation()!;
    profiles.remember.mockImplementationOnce((target) => save.promise.then(() => persist(target)));
    const { operationId } = api.connect({ networkId: point.id, password: 'fictional-passphrase' });
    expect(profiles.remember).not.toHaveBeenCalled();

    values.connected = apPath(3);
    values.activePath = root + '/ActiveConnection/99';
    connected.resolve(values.activePath);
    await vi.advanceTimersByTimeAsync(10);
    expect(profiles.remember).not.toHaveBeenCalled();

    values.activeUuid = operationId;
    await vi.advanceTimersByTimeAsync(60);
    expect(api.getState().operations).toEqual([
      { id: operationId, kind: 'connect', networkId: point.id, phase: 'saving' },
    ]);
    expect(api.getState().profiles).toEqual([]);
    expect(api.getState().recentOperations).toEqual([]);
    expect(() => api.cancel(operationId)).toThrow(expect.objectContaining({ code: 'CONFLICT' }));
    expect(profiles.remember).toHaveBeenCalledExactlyOnceWith(
      { uuid: operationId, device: wifiDevice, active: values.activePath },
      expect.any(AbortSignal),
    );

    save.resolve(null);
    await vi.advanceTimersByTimeAsync(10);
    const state = wifiState.parse(api.getState());
    expect(state).toMatchObject({
      canRememberConnection: false,
      connection: { profileId: operationId },
      profiles: [{ uuid: operationId, networkId: point.id, autoConnect: false }],
      recentOperations: [{ id: operationId, result: { status: 'success' } }],
    });
    expect(await api.remember(point.id)).toEqual(state);
    expect(profiles.remember).toHaveBeenCalledOnce();
    expect(JSON.stringify(state)).not.toContain('fictional-passphrase');
    expect(JSON.stringify(state)).not.toContain(root);
  });

  it.each(['cancelled', 'wrong password'] as const)(
    'leaves credentials unsaved when the join is %s',
    async (outcome) => {
      vi.useFakeTimers();
      const { bus, options, profiles, connected } = profileFixture();
      await profiles.forget(privateProfileId);
      provider = await NetworkManagerProvider.start(bus, options);
      const point = provider
        .getState()
        .networks.find(({ security }) => security === 'wpa2-personal')!;
      const { operationId } = provider.connect({
        networkId: point.id,
        password: 'fictional-passphrase',
      });
      if (outcome === 'cancelled') provider.cancel(operationId);
      else connected.reject(new ApiError('AUTHENTICATION_FAILED', 409));
      await vi.advanceTimersByTimeAsync(10);
      expect(profiles.remember).not.toHaveBeenCalled();
      expect(provider.getState().profiles).toEqual([]);
    },
  );

  it('keeps the active connection and surfaces a warning when NetworkManager rejects the save', async () => {
    vi.useFakeTimers();
    const { bus, options, values, profiles, connected, stop } = profileFixture();
    await profiles.forget(privateProfileId);
    profiles.remember.mockRejectedValueOnce(new ApiError('PROFILE_DENIED', 403));
    values.connected = '/';
    provider = await NetworkManagerProvider.start(bus, options);
    const point = provider.getState().networks.find(({ security }) => security === 'open')!;
    const { operationId } = provider.connect({ networkId: point.id });
    values.connected = apPath(2);
    values.activeUuid = operationId;
    connected.resolve(values.activePath);
    await vi.advanceTimersByTimeAsync(10);
    expect(wifiState.parse(provider.getState())).toMatchObject({
      connection: { network: point, profileId: null },
      recentOperations: [
        { id: operationId, result: { status: 'success', warning: 'PROFILE_SAVE_FAILED' } },
      ],
      profiles: [],
    });
    expect(profiles.remember).toHaveBeenCalledOnce();
    expect(provider.getState().canRememberConnection).toBe(true);
    await expect(provider.remember(point.id)).resolves.toMatchObject({
      canRememberConnection: false,
      connection: { network: point, profileId: operationId },
      profiles: [{ uuid: operationId, networkId: point.id }],
    });
    expect(profiles.remember).toHaveBeenCalledTimes(2);
    expect(stop).not.toHaveBeenCalled();
  });

  it('requires a scoped authenticated same-origin session for persistent changes', async () => {
    const { bus, options, profiles, values } = profileFixture();
    values.activeUuid = privateProfileId;
    values.connected = apPath(3);
    provider = await NetworkManagerProvider.start(bus, options);
    const origin = 'http://127.0.0.1:3800';
    const headers = { host: '127.0.0.1:3800', origin, [APP_HEADER]: SETTINGS_APP };
    const livePassword = 'fictional-terminal-password';
    const authorization = 'Basic ' + Buffer.from('peak:' + livePassword).toString('base64');
    const app = createApp({ provider, origins: [origin], livePassword });
    try {
      const url = WIFI_API + '/profiles/' + privateProfileId;
      const payload = { autoConnect: true };
      expect((await app.inject({ method: 'PATCH', url, headers, payload })).statusCode).toBe(401);
      const authenticated = await app.inject({
        method: 'POST',
        url: API + '/session',
        headers: { ...headers, authorization },
      });
      const cookie = String(authenticated.headers['set-cookie']).split(';')[0]!;
      const session = { ...headers, cookie };
      expect(
        (
          await app.inject({
            method: 'PATCH',
            url,
            headers: { ...session, origin: 'https://other.invalid' },
            payload,
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await app.inject({
            method: 'PATCH',
            url,
            headers: session,
            payload: { autoConnect: 'true' },
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (
          await app.inject({
            method: 'PUT',
            url: WIFI_API + '/radio',
            headers: session,
            payload: { enabled: false },
          })
        ).statusCode,
      ).toBe(403);
      expect(profiles.update).not.toHaveBeenCalled();
      const updated = await app.inject({ method: 'PATCH', url, headers: session, payload });
      expect(wifiState.parse(updated.json()).profiles[0]?.autoConnect).toBe(true);
      const wrongNetwork = await app.inject({
        method: 'POST',
        url: WIFI_API + '/profiles',
        headers: session,
        payload: { networkId: 'stale-network' },
      });
      expect(wrongNetwork.statusCode).toBe(409);
      expect(profiles.remember).not.toHaveBeenCalled();
      profiles.disconnect.mockRejectedValueOnce(new ApiError('PROFILE_DENIED', 403));
      const denied = await app.inject({ method: 'DELETE', url, headers: session });
      expect(denied.statusCode).toBe(403);
      expect(profiles.forget).not.toHaveBeenCalled();
      const forgotten = await app.inject({ method: 'DELETE', url, headers: session });
      expect(forgotten.statusCode).toBe(200);
      expect(wifiState.parse(forgotten.json())).toMatchObject({ connection: null, profiles: [] });
      const refreshed = await app.inject({ url: WIFI_API + '/state', headers: session });
      expect(wifiState.parse(refreshed.json())).toMatchObject({ connection: null, profiles: [] });
    } finally {
      await app.close();
    }
  });
});
