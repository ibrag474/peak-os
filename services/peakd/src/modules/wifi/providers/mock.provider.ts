import { randomUUID } from 'node:crypto';
import type {
  ActiveOperation,
  CompletedOperation,
  ConnectRequest,
  ConnectivityRequest,
  Network,
  OperationResponse,
  Profile,
  ProfileRequest,
  WifiState,
} from '@peak-os/contracts';
import { ApiError } from '../../../errors.ts';
import { sortNetworks } from '../wifi.networks.ts';
import type { WifiProvider } from '../wifi.provider.ts';
import {
  createFixture,
  demoNetworkIds,
  type MockNetwork,
  type Scenario,
} from './mock.scenarios.ts';

interface MockOptions {
  scenario?: Scenario;
  scanMs?: number;
  connectMs?: number;
  checkMs?: number;
  timeoutMs?: number;
  backgroundMs?: number;
}

const successful = { status: 'success' } as const;

class MockWifiProvider implements WifiProvider {
  readonly kind = 'mock';
  private state: WifiState;
  private readonly catalog: MockNetwork[];
  private readonly options: Required<MockOptions>;
  private readonly listeners = new Set<(state: WifiState) => void>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private background?: ReturnType<typeof setInterval>;
  private ticks = 0;
  private scans = 0;
  private checks = 0;

  constructor(options: MockOptions = {}) {
    this.options = {
      scenario: 'demo',
      scanMs: 850,
      connectMs: 1250,
      checkMs: 700,
      timeoutMs: 4200,
      backgroundMs: 14000,
      ...options,
    };
    const fixture = createFixture(this.options.scenario);
    this.catalog = fixture.networks;
    this.state = {
      instanceId: randomUUID(),
      revision: 0,
      provider: this.kind,
      canManage: true,
      canManageProfiles: true,
      canRememberConnection: false,
      canConnect: true,
      canDisconnect: true,
      canScan: true,
      canCheckConnectivity: false,
      providerAvailable: true,
      adapter: fixture.adapter,
      enabled: fixture.enabled,
      connection: null,
      profiles: [],
      networks: [],
      scan: { status: 'idle', lastCompletedAt: null },
      operations: [],
      recentOperations: [],
    };
    for (const id of fixture.saved) this.save(this.find(id), id !== demoNetworkIds.library);
    if (this.state.enabled) this.state.networks = this.visibleNetworks();
    if (fixture.connected) this.join(this.find(fixture.connected), true);
    if (this.options.backgroundMs > 0) {
      this.background = setInterval(() => this.updateEnvironment(), this.options.backgroundMs);
      this.background.unref();
    }
  }

  getState(): WifiState {
    return structuredClone({ ...this.state, canCheckConnectivity: !!this.state.connection });
  }

  subscribe(listener: (state: WifiState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private publish(): WifiState {
    this.state.revision += 1;
    const snapshot = this.getState();
    for (const listener of this.listeners) listener(snapshot);
    return snapshot;
  }

  private find(id: string): MockNetwork {
    const network = this.catalog.find((entry) => entry.id === id);
    if (!network) throw new ApiError('NETWORK_NOT_FOUND', 404);
    return network;
  }

  private requireAdapter(): void {
    if (this.state.adapter === 'missing') throw new ApiError('ADAPTER_UNAVAILABLE', 409);
    if (this.state.adapter === 'blocked') throw new ApiError('HARDWARE_BLOCKED', 409);
  }

  private requireEnabled(): void {
    this.requireAdapter();
    if (!this.state.enabled) throw new ApiError('RADIO_DISABLED', 409);
  }

  private visibleNetworks(): Network[] {
    const rotate = (this.ticks + Math.floor(this.scans / 2)) % 2 === 1;
    return sortNetworks(
      this.catalog
        .filter(({ id }) => id !== demoNetworkIds.rotating || rotate)
        .map(({ id, ssid, security, signal }, index) => ({
          id,
          ssid,
          security,
          signal: signal + (((this.ticks + index) % 3) - (index % 3)),
        })),
    );
  }

  private updateEnvironment(): void {
    if (!this.state.enabled || this.state.operations.length) return;
    this.ticks += 1;
    this.state.networks = this.visibleNetworks();
    const connection = this.state.connection;
    if (connection) {
      const updated = this.state.networks.find(({ id }) => id === connection.network.id);
      if (updated) connection.network = updated;
      const defaultConnectivity = this.find(connection.network.id).connectivity ?? 'internet';
      // A simulated portal session lasts for the current association.
      if (defaultConnectivity !== 'captive') {
        connection.connectivity =
          this.options.scenario === 'demo' &&
          this.ticks % 7 === 6 &&
          defaultConnectivity === 'internet'
            ? 'limited'
            : defaultConnectivity;
      }
    }
    this.publish();
  }

  private save(network: Network, autoConnect: boolean): Profile {
    const existing = this.state.profiles.find(({ networkId }) => networkId === network.id);
    if (existing) {
      existing.autoConnect = autoConnect;
      return existing;
    }
    const profile = {
      uuid: randomUUID(),
      networkId: network.id,
      ssid: network.ssid,
      security: network.security,
      autoConnect,
    };
    this.state.profiles.push(profile);
    return profile;
  }

  private join(network: MockNetwork, autoConnect: boolean): void {
    const profile = this.save(network, autoConnect);
    this.state.connection = {
      network: this.state.networks.find(({ id }) => id === network.id) ?? {
        id: network.id,
        ssid: network.ssid,
        security: network.security,
        signal: network.signal,
      },
      profileId: profile.uuid,
      ipAddress: '192.168.42.23',
      macAddress: '02:50:45:41:4b:01',
      connectivity: network.connectivity ?? 'internet',
    };
  }

  private profile(uuid: string): Profile {
    const profile = this.state.profiles.find((entry) => entry.uuid === uuid);
    if (!profile) throw new ApiError('PROFILE_NOT_FOUND', 404);
    return profile;
  }

  private begin(
    fields: Omit<ActiveOperation, 'id'>,
    ms: number,
    finish: () => CompletedOperation['result'],
  ): OperationResponse {
    const operation = { id: randomUUID(), ...fields };
    this.state.operations.push(operation);
    this.timers.set(
      operation.id,
      setTimeout(() => {
        this.complete(operation, finish());
        this.publish();
      }, ms),
    );
    this.publish();
    return { operationId: operation.id };
  }

  private complete(operation: ActiveOperation, result: CompletedOperation['result']): void {
    clearTimeout(this.timers.get(operation.id));
    this.timers.delete(operation.id);
    this.state.operations = this.state.operations.filter(({ id }) => id !== operation.id);
    this.state.recentOperations = [{ ...operation, result }, ...this.state.recentOperations].slice(
      0,
      12,
    );
    if (operation.kind === 'scan') this.state.scan.status = 'idle';
  }

  setEnabled(enabled: boolean): WifiState {
    this.requireAdapter();
    if (enabled === this.state.enabled) return this.getState();
    this.state.enabled = enabled;
    if (!enabled) {
      for (const operation of this.state.operations)
        this.complete(operation, { status: 'cancelled' });
      this.state.networks = [];
      this.state.connection = null;
      this.state.scan.lastCompletedAt = null;
      return this.publish();
    }

    this.scan();
    const visible = new Set(this.visibleNetworks().map(({ id }) => id));
    const saved = this.state.profiles.find(
      ({ autoConnect, networkId }) => autoConnect && visible.has(networkId),
    );
    if (saved) this.startConnection(this.find(saved.networkId), saved.autoConnect);
    return this.getState();
  }

  checkConnectivity({ networkId, simulateSignIn }: ConnectivityRequest): OperationResponse {
    this.requireEnabled();
    if (this.state.operations.length) throw new ApiError('CONFLICT', 409);
    const connection = this.state.connection;
    if (connection?.network.id !== networkId) throw new ApiError('CONNECTION_CHANGED', 409);
    if (simulateSignIn && connection.connectivity !== 'captive')
      throw new ApiError('INVALID_REQUEST', 400);
    return this.begin({ kind: 'connectivity', networkId }, this.options.checkMs, () => {
      if (this.state.connection !== connection)
        return { status: 'failed', code: 'CONNECTION_CHANGED' };
      if (this.options.scenario === 'check-failure' && this.checks++ === 0)
        return { status: 'failed', code: 'CHECK_FAILED' };
      if (simulateSignIn) connection.connectivity = 'internet';
      return successful;
    });
  }

  scan(): OperationResponse {
    this.requireEnabled();
    if (this.state.operations.some(({ kind }) => kind !== 'connect'))
      throw new ApiError('CONFLICT', 409);
    this.state.scan.status = 'scanning';
    return this.begin({ kind: 'scan' }, this.options.scanMs, () => {
      this.scans += 1;
      this.state.networks = this.visibleNetworks();
      this.state.scan.lastCompletedAt = new Date().toISOString();
      return successful;
    });
  }

  connect(request: ConnectRequest): OperationResponse {
    if (
      request.profileId &&
      !this.state.profiles.some(
        ({ uuid, networkId }) => uuid === request.profileId && networkId === request.networkId,
      )
    )
      throw new ApiError('PROFILE_NOT_FOUND', 404);
    this.requireEnabled();
    if (this.state.operations.some(({ kind }) => kind !== 'scan'))
      throw new ApiError('CONFLICT', 409);
    const network = this.find(request.networkId);
    if (!this.state.networks.some(({ id }) => id === network.id))
      throw new ApiError('NETWORK_NOT_FOUND', 404);
    if (network.security === 'enterprise' || network.security === 'unsupported')
      throw new ApiError('UNSUPPORTED_SECURITY', 422);
    const saved = this.state.profiles.find(({ networkId }) => networkId === network.id);
    const valid =
      network.security === 'open' ||
      (request.password === undefined ? Boolean(saved) : request.password === network.password);
    return this.startConnection(network, request.autoConnect ?? saved?.autoConnect ?? true, valid);
  }

  private startConnection(
    network: MockNetwork,
    autoConnect: boolean,
    valid = true,
  ): OperationResponse {
    const failure = valid ? network.failure : 'INCORRECT_PASSWORD';
    const delay =
      failure === 'CONNECTION_TIMEOUT' ? this.options.timeoutMs : this.options.connectMs;
    return this.begin({ kind: 'connect', networkId: network.id }, delay, () => {
      if (failure) return { status: 'failed', code: failure };
      this.join(network, autoConnect);
      return successful;
    });
  }

  cancel(id: string): WifiState {
    const operation = this.state.operations.find((entry) => entry.id === id);
    if (!operation || operation.kind !== 'connect') throw new ApiError('OPERATION_NOT_FOUND', 404);
    this.complete(operation, { status: 'cancelled' });
    return this.publish();
  }

  disconnect(): WifiState {
    if (this.state.operations.some(({ kind }) => kind !== 'scan'))
      throw new ApiError('CONFLICT', 409);
    if (!this.state.connection) return this.getState();
    this.state.connection = null;
    return this.publish();
  }

  forget(uuid: string): WifiState {
    const { networkId } = this.profile(uuid);
    const pending = this.state.operations.find((operation) => operation.networkId === networkId);
    if (pending) throw new ApiError('CONFLICT', 409);
    this.state.profiles = this.state.profiles.filter((entry) => entry.uuid !== uuid);
    if (this.state.connection?.profileId === uuid) {
      this.state.connection = null;
    }
    return this.publish();
  }

  updateProfile(uuid: string, { autoConnect }: ProfileRequest): WifiState {
    const profile = this.profile(uuid);
    if (this.state.operations.some((operation) => operation.networkId === profile.networkId)) {
      throw new ApiError('CONFLICT', 409);
    }
    if (profile.autoConnect === autoConnect) return this.getState();
    profile.autoConnect = autoConnect;
    return this.publish();
  }

  close(): void {
    clearInterval(this.background);
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.listeners.clear();
  }
}

export { MockWifiProvider };
