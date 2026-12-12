import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { wifiState } from '@peak-os/contracts';
import { MockWifiProvider } from '../src/modules/wifi/providers/mock.provider.ts';
import { sortNetworks } from '../src/modules/wifi/wifi.networks.ts';
import { demoNetworkIds } from '../src/modules/wifi/providers/mock.scenarios.ts';

const { home, studio, secured, open, captive, limited, rotating } = demoNetworkIds;
const providerOptions = { scanMs: 20, connectMs: 40, timeoutMs: 80, backgroundMs: 0 };
let provider: MockWifiProvider;

beforeEach(() => {
  vi.useFakeTimers();
  provider = new MockWifiProvider(providerOptions);
});
afterEach(() => {
  provider.close();
  vi.useRealTimers();
});

describe('mock radio', () => {
  it('sorts strongest first and uses the ID to break ties', () => {
    const current = provider.getState();
    expect(sortNetworks(current.networks).map(({ id }) => id)).toEqual(
      current.networks.map(({ id }) => id),
    );
    const a = current.networks[0]!;
    expect(
      sortNetworks([
        { ...a, id: 'b' },
        { ...a, id: 'a' },
      ]).map(({ id }) => id),
    ).toEqual(['a', 'b']);
  });

  it('cancels work on disable and scans and reconnects on enable', () => {
    const scan = provider.scan();
    expect(provider.getState().scan.status).toBe('scanning');
    expect(() => provider.scan()).toThrow(expect.objectContaining({ code: 'CONFLICT' }));
    expect(provider.setEnabled(false)).toMatchObject({
      enabled: false,
      connection: null,
      scan: { status: 'idle' },
      recentOperations: [{ id: scan.operationId, result: { status: 'cancelled' } }],
    });
    expect(() => provider.scan()).toThrow(expect.objectContaining({ code: 'RADIO_DISABLED' }));
    expect(provider.setEnabled(true).operations).toHaveLength(2);
    vi.advanceTimersByTime(40);
    expect(provider.getState()).toMatchObject({
      enabled: true,
      connection: { network: { id: home } },
    });
    expect(provider.getState().scan.lastCompletedAt).toBeTruthy();
  });

  it('publishes background signal, discovery, and internet changes without duplicate IDs', () => {
    const evolving = new MockWifiProvider({ ...providerOptions, backgroundMs: 100 });
    try {
      const events = vi.fn();
      const unsubscribe = evolving.subscribe(events);
      vi.advanceTimersByTime(100);
      expect(evolving.getState().networks.some(({ id }) => id === rotating)).toBe(true);
      vi.advanceTimersByTime(100);
      expect(evolving.getState().networks.some(({ id }) => id === rotating)).toBe(false);
      unsubscribe();
      vi.advanceTimersByTime(400);
      expect(events).toHaveBeenCalledTimes(2);
      expect(evolving.getState().connection?.connectivity).toBe('limited');
      vi.advanceTimersByTime(100);
      expect(evolving.getState().connection?.connectivity).toBe('internet');
    } finally {
      evolving.close();
    }
  });
});

describe('mock connections', () => {
  it('simulates sign-in for one association and clears it on a fresh join', () => {
    provider.close();
    provider = new MockWifiProvider({
      ...providerOptions,
      scenario: 'check-failure',
      checkMs: 20,
      backgroundMs: 100,
    });
    const check = { networkId: captive, simulateSignIn: true } as const;
    provider.checkConnectivity(check);
    expect(() => provider.disconnect()).toThrow(expect.objectContaining({ code: 'CONFLICT' }));
    vi.advanceTimersByTime(20);
    expect(provider.getState().recentOperations[0]?.result).toEqual({
      status: 'failed',
      code: 'CHECK_FAILED',
    });
    expect(provider.getState().connection?.connectivity).toBe('captive');
    provider.checkConnectivity({ networkId: captive });
    vi.advanceTimersByTime(20);
    expect(provider.getState().connection?.connectivity).toBe('captive');
    provider.checkConnectivity(check);
    vi.advanceTimersByTime(200);
    expect(provider.getState().connection?.connectivity).toBe('internet');
    provider.disconnect();
    provider.connect({ networkId: captive });
    vi.advanceTimersByTime(40);
    expect(provider.getState().connection?.connectivity).toBe('captive');
    provider.checkConnectivity(check);
    provider.setEnabled(false);
    vi.advanceTimersByTime(50);
    expect(provider.getState()).toMatchObject({ connection: null, canCheckConnectivity: false });
    expect(provider.getState().recentOperations[0]?.result.status).toBe('cancelled');
  });

  it('reports incorrect passwords without disrupting the current network and allows a retry', () => {
    const { operationId } = provider.connect({ networkId: secured, password: 'bad-password' });
    vi.advanceTimersByTime(40);
    expect(provider.getState()).toMatchObject({
      connection: { network: { id: home } },
      recentOperations: [
        { id: operationId, result: { status: 'failed', code: 'INCORRECT_PASSWORD' } },
      ],
    });
    provider.connect({ networkId: secured, password: 'common-demo-24', autoConnect: false });
    vi.advanceTimersByTime(40);
    const snapshot = wifiState.parse(provider.getState());
    expect(snapshot.connection?.network.id).toBe(secured);
    expect(snapshot.profiles.find(({ networkId }) => networkId === secured)?.autoConnect).toBe(
      false,
    );
    expect(JSON.stringify(snapshot)).not.toMatch(/common-demo-24|bad-password|password/);
  });

  it('connects and switches across supported security and connectivity states', () => {
    for (const [networkId, connectivity] of [
      [studio, 'internet'],
      [captive, 'captive'],
      [limited, 'limited'],
    ]) {
      provider.connect({ networkId: networkId! });
      vi.advanceTimersByTime(40);
      expect(provider.getState().connection).toMatchObject({
        network: { id: networkId },
        connectivity,
      });
    }
  });

  it('cancels an active connection and rejects conflicting or unknown operations', () => {
    const { operationId } = provider.connect({ networkId: open });
    expect(() => provider.connect({ networkId: studio })).toThrow(
      expect.objectContaining({ code: 'CONFLICT' }),
    );
    expect(provider.cancel(operationId).operations).toHaveLength(0);
    vi.advanceTimersByTime(80);
    expect(provider.getState().connection?.network.id).toBe(home);
    expect(() => provider.cancel(operationId)).toThrow(
      expect.objectContaining({ code: 'OPERATION_NOT_FOUND' }),
    );
    expect(() => provider.connect({ networkId: 'unknown' })).toThrow(
      expect.objectContaining({ code: 'NETWORK_NOT_FOUND' }),
    );
    expect(() => provider.connect({ networkId: 'net_U9ap' })).toThrow(
      expect.objectContaining({ code: 'UNSUPPORTED_SECURITY' }),
    );
  });

  it('preserves a profile on disconnect and deletes it on forget', () => {
    const profileId = provider.getState().connection?.profileId;
    if (!profileId) throw new Error('Expected the mock connection to have a profile.');
    expect(provider.updateProfile(profileId, { autoConnect: false }).profiles).toContainEqual(
      expect.objectContaining({ uuid: profileId, autoConnect: false }),
    );
    expect(provider.disconnect().connection).toBeNull();
    provider.connect({ networkId: home });
    vi.advanceTimersByTime(40);
    expect(provider.getState().connection?.profileId).toBe(profileId);
    expect(provider.forget(profileId).connection).toBeNull();
    provider.connect({ networkId: home });
    vi.advanceTimersByTime(40);
    expect(provider.getState().recentOperations[0]?.result).toEqual({
      status: 'failed',
      code: 'INCORRECT_PASSWORD',
    });
  });

  it.each([
    ['failure', 'CONNECTION_FAILED'],
    ['timeout', 'CONNECTION_TIMEOUT'],
  ] as const)('reports %s', (scenario, code) => {
    const fixture = new MockWifiProvider({ ...providerOptions, scenario });
    fixture.connect({ networkId: open });
    vi.advanceTimersByTime(80);
    expect(fixture.getState().recentOperations[0]?.result).toEqual({ status: 'failed', code });
    fixture.close();
  });

  it.each([
    ['no-adapter', 'ADAPTER_UNAVAILABLE'],
    ['blocked', 'HARDWARE_BLOCKED'],
  ] as const)('disables unavailable hardware in %s', (scenario, code) => {
    const fixture = new MockWifiProvider({ ...providerOptions, scenario });
    expect(() => fixture.setEnabled(true)).toThrow(expect.objectContaining({ code }));
    expect(fixture.getState().networks).toHaveLength(0);
    fixture.close();
  });
});
