import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type {
  ActiveOperation,
  CompletedOperation,
  ConnectRequest,
  ConnectivityRequest,
  ErrorCode,
  OperationResponse,
  Network,
  Profile,
  ProfileRequest,
  Security,
  WifiState,
} from '@peak-os/contracts';
import { ApiError } from '../../../../errors.ts';
import type { WifiProvider } from '../../wifi.provider.ts';
import type { Activate, Activation } from './activation.ts';
import { BusError, networkManagerBus, type NetworkManagerBus } from './busctl.ts';
import {
  createDiscovery,
  createNetworkIdentity,
  lastScanOf,
  type AccessPoint,
  type Discovery,
  type ScanTarget,
} from './discovery.ts';
import type { NetworkManagerProfiles, RawProfile } from './profiles.ts';

type Options = {
  radio?: boolean;
  idleMs?: number;
  scanPollMs?: number;
  scanTimeoutMs?: number;
  checkTimeoutMs?: number;
  connectTimeoutMs?: number;
  activate?: Activate;
  profiles?: NetworkManagerProfiles;
};
type Pending = { operation: ActiveOperation; timeout: ReturnType<typeof setTimeout> };
type ScanAttempt = Pending & { kind: 'scan'; target: ScanTarget; accepted: boolean };
type JoinAttempt = Pending & {
  kind: 'connect';
  activation: Activation;
  path?: string;
  profileId?: string;
  saving?: boolean;
};
type CheckAttempt = Pending & {
  kind: 'connectivity';
  accepted: boolean;
  controller: AbortController;
};
type Attempt = ScanAttempt | JoinAttempt | CheckAttempt;
type ActiveProfile = Parameters<NetworkManagerProfiles['remember']>[0];
type OwnedConnection = { path: string; uuid: string; activation: Activation };

function passwordFor(security: Security, password?: string): string | undefined {
  if (security === 'open' && password === undefined) return undefined;
  if (
    security === 'wpa2-personal' &&
    password &&
    (/^[\x20-\x7e]{8,63}$/.test(password) || /^[\da-fA-F]{64}$/.test(password))
  ) {
    return password;
  }
  if (security === 'wpa3-personal' && password && !/[\p{Cc}\p{Cs}]/u.test(password)) {
    return password;
  }
  throw new ApiError('INVALID_WIFI_PASSWORD', 400);
}

export class NetworkManagerProvider implements WifiProvider {
  readonly kind = 'network-manager';
  private state: WifiState;
  private target?: ScanTarget;
  private pending?: Attempt;
  private accessPoints = new Map<string, AccessPoint>();
  private owned?: OwnedConnection;
  private active?: ActiveProfile;
  private mutating = false;
  private mutationRevision = 0;
  private refreshAgain = false;
  private readonly profileStore?: NetworkManagerProfiles;
  private readonly identify = createNetworkIdentity();
  private readonly releasing = new Set<Activation>();
  private timer?: ReturnType<typeof setTimeout>;
  private refreshing = false;
  private readonly subscribers = new Set<(state: WifiState) => void>();
  private readonly controller = new AbortController();
  private readonly discover: ReturnType<typeof createDiscovery>;
  private readonly bus: NetworkManagerBus;
  private readonly options: Required<Omit<Options, 'activate' | 'profiles' | 'radio'>>;
  private readonly activate?: Activate;

  private constructor(bus: NetworkManagerBus, options: Options) {
    this.bus = bus;
    this.options = {
      idleMs: 8000,
      scanPollMs: 1000,
      scanTimeoutMs: 20000,
      checkTimeoutMs: 25000,
      connectTimeoutMs: 45000,
      ...options,
    };
    this.activate = options.activate;
    this.profileStore = options.profiles;
    this.discover = createDiscovery(bus, this.identify, !!this.profileStore);
    this.state = {
      instanceId: randomUUID(),
      revision: 0,
      provider: this.kind,
      canManage: options.radio === true,
      canManageProfiles: !!this.profileStore,
      canRememberConnection: false,
      canConnect: Boolean(this.activate),
      canDisconnect: false,
      canScan: false,
      canCheckConnectivity: false,
      providerAvailable: true,
      adapter: 'missing',
      enabled: false,
      connection: null,
      networks: [],
      profiles: [],
      scan: { status: 'idle', lastCompletedAt: null },
      operations: [],
      recentOperations: [],
    };
  }

  static async start(bus: NetworkManagerBus = networkManagerBus, options: Options = {}) {
    if (options.profiles && !options.activate)
      throw new Error('Saved Wi-Fi profiles require live connection support.');
    const provider = new NetworkManagerProvider(bus, options);
    try {
      await provider.observe(AbortSignal.timeout(10000));
      provider.schedule();
      return provider;
    } catch {
      provider.close();
      throw new ApiError('PROVIDER_UNAVAILABLE', 503);
    }
  }

  getState(): WifiState {
    return structuredClone(this.state);
  }

  subscribe(listener: (state: WifiState) => void): () => void {
    this.subscribers.add(listener);
    return () => this.subscribers.delete(listener);
  }

  private publish(next: WifiState) {
    if (isDeepStrictEqual(this.state, next)) return;
    this.state = { ...next, revision: this.state.revision + 1 };
    const snapshot = this.getState();
    for (const listener of this.subscribers) listener(snapshot);
  }

  private async readSnapshot(signal: AbortSignal) {
    const [discovery, profiles] = await Promise.all([
      this.discover(signal),
      this.profileStore?.list(signal) ?? [],
    ]);
    signal.throwIfAborted();
    return { discovery, profiles };
  }

  private async observe(signal: AbortSignal, observing?: Attempt) {
    if (this.mutating) return;
    const revision = this.mutationRevision;
    const { discovery, profiles } = await this.readSnapshot(signal);
    if (revision === this.mutationRevision && !this.mutating) {
      this.apply(discovery, profiles, observing);
    }
  }

  private apply(discovery: Discovery, rawProfiles: RawProfile[], observing?: Attempt) {
    const target = discovery.target;
    const previous = this.target;
    this.target = target;
    this.accessPoints = discovery.accessPoints ?? new Map();
    const profiles = rawProfiles
      .map(({ uuid, ssid, security, autoConnect }) => {
        const identity = this.identify(ssid, security);
        return { uuid, networkId: identity.id, ssid: identity.ssid, security, autoConnect };
      })
      .sort((a, b) => a.ssid.localeCompare(b.ssid) || a.uuid.localeCompare(b.uuid));
    const { activePath, activeUuid, devicePath } = discovery;
    this.active =
      activePath && activeUuid && devicePath
        ? { uuid: activeUuid, device: devicePath, active: activePath }
        : undefined;
    const activeProfile = profiles.find(({ uuid }) => uuid === activeUuid);
    const joined =
      observing?.kind === 'connect' &&
      this.pending === observing &&
      observing.path &&
      activePath === observing.path &&
      discovery.connection &&
      (observing.profileId
        ? activeProfile?.uuid === observing.profileId
        : discovery.connection.network.id === observing.operation.networkId &&
          (!this.profileStore || activeUuid === observing.operation.id));
    if (joined) {
      if (this.owned) this.release(this.owned.activation);
      if (observing.profileId) {
        this.owned = undefined;
        observing.activation.stop(true);
      } else {
        this.owned = {
          path: activePath,
          uuid: observing.operation.id,
          activation: observing.activation,
        };
      }
    }
    const ownsActivation = Boolean(
      this.owned &&
      activePath === this.owned.path &&
      (!this.profileStore || this.owned.uuid === activeUuid),
    );

    let lastCompletedAt = this.state.scan.lastCompletedAt;
    if (target?.path !== previous?.path) lastCompletedAt = null;
    if (target && previous?.path === target.path && target.lastScan > previous.lastScan) {
      lastCompletedAt = new Date().toISOString();
    }
    const next: WifiState = {
      ...this.state,
      adapter: discovery.adapter,
      enabled: discovery.enabled,
      networks: discovery.networks,
      connection: discovery.connection
        ? { ...discovery.connection, profileId: activeProfile?.uuid ?? null }
        : null,
      profiles,
      canRememberConnection: Boolean(
        this.profileStore &&
        ownsActivation &&
        this.active &&
        !activeProfile &&
        discovery.connection,
      ),
      canScan: Boolean(target),
      canCheckConnectivity: Boolean(discovery.connection && discovery.canCheckConnectivity),
      canDisconnect: Boolean(ownsActivation || activeProfile),
      providerAvailable: true,
      scan: { ...this.state.scan, lastCompletedAt },
    };

    const check = this.pending;
    if (check?.kind === 'connectivity') {
      if (next.connection?.network.id !== check.operation.networkId) {
        this.complete({ status: 'failed', code: 'CONNECTION_CHANGED' }, next);
      } else if (!next.canCheckConnectivity) {
        this.complete({ status: 'failed', code: 'CHECK_DISABLED' }, next);
      } else if (observing === check) {
        this.complete({ status: 'success' }, next);
      } else {
        this.publish(next);
      }
      return;
    }
    if (observing?.kind === 'scan' && this.pending === observing) {
      if (
        !target ||
        target.path !== observing.target.path ||
        target.lastScan < observing.target.lastScan
      ) {
        this.complete({ status: 'failed', code: 'SCAN_FAILED' }, next);
        return;
      }
      if (target.lastScan > observing.target.lastScan) {
        this.complete({ status: 'success' }, next);
        return;
      }
    }
    if (joined) {
      if (next.canRememberConnection && this.profileStore && this.active && next.connection) {
        clearTimeout(observing.timeout);
        observing.saving = true;
        this.publish({
          ...next,
          canRememberConnection: false,
          operations: [{ ...observing.operation, phase: 'saving' }],
        });
        void this.saveAfterJoin(observing, this.profileStore, this.active, next.connection.network);
      } else {
        this.complete({ status: 'success' }, next);
      }
      return;
    }
    this.publish(next);
  }

  private async saveAfterJoin(
    attempt: JoinAttempt,
    store: NetworkManagerProfiles,
    active: ActiveProfile,
    network: Network,
  ) {
    try {
      await store.remember(active, this.controller.signal);
      if (this.pending !== attempt) return;
      this.complete({ status: 'success' }, this.withSavedProfile(active, network));
    } catch {
      if (this.pending !== attempt) return;
      this.complete(
        { status: 'success', warning: 'PROFILE_SAVE_FAILED' },
        {
          ...this.state,
          canRememberConnection: !!this.owned,
        },
      );
    }
    this.schedule(0);
  }

  private withSavedProfile(active: ActiveProfile, network: Network): WifiState {
    const { id: networkId, ssid, security } = network;
    const saved = { uuid: active.uuid, networkId, ssid, security, autoConnect: false };
    const connection = this.state.connection;
    const stillActive = connection && this.owned?.uuid === active.uuid;
    return {
      ...this.state,
      canRememberConnection: false,
      profiles: [...this.state.profiles.filter(({ uuid }) => uuid !== active.uuid), saved],
      connection: stillActive ? { ...connection, profileId: saved.uuid } : connection,
    };
  }

  private schedule(delay = this.pending ? this.options.scanPollMs : this.options.idleMs) {
    clearTimeout(this.timer);
    if (this.controller.signal.aborted || (this.pending?.kind === 'connect' && this.pending.saving))
      return;
    if (this.refreshing) {
      this.refreshAgain ||= delay === 0;
      return;
    }
    this.timer = setTimeout(() => {
      void this.refresh();
    }, delay);
    this.timer.unref();
  }

  private async refresh() {
    this.refreshing = true;
    const revision = this.mutationRevision;
    const observing =
      this.pending && this.pending.kind !== 'connect' && !this.pending.accepted
        ? undefined
        : this.pending;
    try {
      await this.observe(
        AbortSignal.any([this.controller.signal, AbortSignal.timeout(10000)]),
        observing,
      );
    } catch {
      if (this.controller.signal.aborted || revision !== this.mutationRevision) return;
      this.target = undefined;
      const next = {
        ...this.state,
        providerAvailable: false,
        canScan: false,
        canCheckConnectivity: false,
        canDisconnect: false,
        canRememberConnection: false,
      };
      if (this.pending) this.complete({ status: 'failed', code: 'PROVIDER_UNAVAILABLE' }, next);
      else this.publish(next);
    } finally {
      this.refreshing = false;
      const again = this.refreshAgain;
      this.refreshAgain = false;
      this.schedule(again ? 0 : undefined);
    }
  }

  private requireAdapter() {
    if (!this.state.providerAvailable) throw new ApiError('PROVIDER_UNAVAILABLE', 503);
    if (this.state.adapter === 'blocked') throw new ApiError('HARDWARE_BLOCKED', 409);
    if (this.state.adapter === 'missing') throw new ApiError('ADAPTER_UNAVAILABLE', 409);
  }

  private requireReady() {
    this.requireAdapter();
    if (!this.state.enabled) throw new ApiError('RADIO_DISABLED', 409);
    this.requireIdle();
  }

  private requireIdle() {
    if (this.pending || this.releasing.size || this.mutating) {
      throw new ApiError('CONFLICT', 409);
    }
  }

  checkConnectivity({ networkId, simulateSignIn }: ConnectivityRequest): OperationResponse {
    if (simulateSignIn) throw new ApiError('INVALID_REQUEST', 400);
    this.requireReady();
    if (this.state.connection?.network.id !== networkId)
      throw new ApiError('CONNECTION_CHANGED', 409);
    if (!this.state.canCheckConnectivity) throw new ApiError('CHECK_DISABLED', 409);
    const operation = { id: randomUUID(), kind: 'connectivity', networkId } as const;
    const timeout = setTimeout(
      () => this.complete({ status: 'failed', code: 'CHECK_TIMEOUT' }),
      this.options.checkTimeoutMs,
    );
    timeout.unref();
    const attempt: CheckAttempt = {
      kind: 'connectivity',
      operation,
      timeout,
      controller: new AbortController(),
      accepted: false,
    };
    this.pending = attempt;
    this.publish({ ...this.state, operations: [operation] });
    void this.requestCheck(attempt);
    return { operationId: operation.id };
  }

  private async requestCheck(attempt: CheckAttempt) {
    try {
      await this.bus.checkConnectivity(attempt.controller.signal);
      if (this.pending !== attempt) return;
      // Only a discovery started after the method returned can confirm this check.
      attempt.accepted = true;
      this.schedule(0);
    } catch (error) {
      if (this.pending !== attempt) return;
      const reason = error instanceof BusError ? error.reason : undefined;
      const code =
        reason === 'denied'
          ? 'CHECK_DENIED'
          : reason === 'timeout'
            ? 'CHECK_TIMEOUT'
            : 'CHECK_FAILED';
      this.complete({ status: 'failed', code });
      this.schedule(0);
    }
  }

  scan(): OperationResponse {
    this.requireReady();
    if (!this.target) throw new ApiError('SCAN_FAILED', 409);
    const id = randomUUID();
    const timeout = setTimeout(
      () => this.complete({ status: 'failed', code: 'SCAN_TIMEOUT' }),
      this.options.scanTimeoutMs,
    );
    timeout.unref();
    const operation = { id, kind: 'scan' } as const;
    const attempt: ScanAttempt = {
      kind: 'scan',
      operation,
      target: this.target,
      timeout,
      accepted: false,
    };
    this.pending = attempt;
    this.publish({
      ...this.state,
      scan: { ...this.state.scan, status: 'scanning' },
      operations: [operation],
    });
    void this.requestScan(attempt);
    return { operationId: id };
  }

  private async requestScan(attempt: ScanAttempt) {
    try {
      const { signal } = this.controller;
      const path = attempt.target.path;
      const baseline = lastScanOf(await this.bus.wifi(path, signal));
      if (this.pending !== attempt) return;
      if (baseline === undefined) throw new BusError();
      attempt.target = { path, lastScan: baseline };
      await this.bus.scan(path, signal);
      if (this.pending !== attempt) return;
      attempt.accepted = true;
      this.schedule(0);
    } catch (error) {
      if (this.pending !== attempt) return;
      const reason = error instanceof BusError ? error.reason : undefined;
      const code: ErrorCode =
        reason === 'denied'
          ? 'SCAN_DENIED'
          : reason === 'timeout'
            ? 'SCAN_TIMEOUT'
            : reason === 'busy'
              ? 'CONFLICT'
              : 'SCAN_FAILED';
      this.complete({ status: 'failed', code });
    }
  }

  private complete(result: CompletedOperation['result'], next = this.state) {
    const attempt = this.pending;
    if (!attempt) return;
    clearTimeout(attempt.timeout);
    this.pending = undefined;
    if (attempt.kind === 'connectivity') attempt.controller.abort();
    if (attempt.kind === 'connect' && result.status !== 'success') this.release(attempt.activation);
    const completed: CompletedOperation = { ...attempt.operation, result };
    this.publish({
      ...next,
      scan: { ...next.scan, status: 'idle' },
      operations: [],
      recentOperations: [completed, ...next.recentOperations].slice(0, 12),
    });
  }

  connect({ networkId, password, autoConnect, profileId }: ConnectRequest): OperationResponse {
    if (!this.activate) throw new ApiError('READ_ONLY', 403);
    this.requireReady();
    if (autoConnect === true) throw new ApiError('READ_ONLY', 403);
    if (profileId) {
      if (!this.profileStore) throw new ApiError('READ_ONLY', 403);
      this.requireProfile(profileId, networkId);
      if (password !== undefined) throw new ApiError('INVALID_REQUEST', 400);
    } else if (
      this.profileStore &&
      this.state.profiles.some((profile) => profile.networkId === networkId)
    ) {
      throw new ApiError('PROFILE_CHANGED', 409);
    }
    const point = this.accessPoints.get(networkId);
    if (!point) throw new ApiError('NETWORK_NOT_FOUND', 404);
    if (point.network.security === 'enterprise' || point.network.security === 'unsupported') {
      throw new ApiError('UNSUPPORTED_SECURITY', 422);
    }
    if (!this.target) throw new ApiError('ADAPTER_UNAVAILABLE', 409);
    if (this.state.connection?.network.id === networkId) throw new ApiError('CONFLICT', 409);
    const secret = profileId ? undefined : passwordFor(point.network.security, password);
    const id = randomUUID();
    const operation = { id, kind: 'connect', networkId } as const;
    const activation = profileId
      ? this.activate(id, this.target.path, point, secret, profileId)
      : this.activate(id, this.target.path, point, secret);
    const timeout = setTimeout(
      () => this.complete({ status: 'failed', code: 'CONNECTION_TIMEOUT' }),
      this.options.connectTimeoutMs,
    );
    timeout.unref();
    const attempt: JoinAttempt = { kind: 'connect', operation, activation, timeout, profileId };
    this.pending = attempt;
    this.publish({ ...this.state, operations: [operation] });
    void activation.connected.then(
      (path) => {
        if (this.pending !== attempt) return;
        attempt.path = path;
        this.schedule(0);
      },
      (error: unknown) => {
        if (this.pending !== attempt) return;
        const code = error instanceof ApiError ? error.code : 'CONNECTION_FAILED';
        this.complete({ status: 'failed', code });
        this.schedule(0);
      },
    );
    void activation.closed.then(() => {
      if (this.controller.signal.aborted) return;
      if (this.pending === attempt && !attempt.saving) {
        this.complete({ status: 'failed', code: 'CONNECTION_FAILED' });
      }
      if (this.owned?.activation === activation) {
        this.owned = undefined;
        this.publish({ ...this.state, canDisconnect: false, canRememberConnection: false });
      }
      this.schedule(0);
    });
    this.schedule(0);
    return { operationId: id };
  }

  private release(activation: Activation) {
    this.releasing.add(activation);
    activation.stop();
    void activation.closed.then(() => this.releasing.delete(activation));
  }

  cancel(id: string): WifiState {
    if (!this.activate) throw new ApiError('READ_ONLY', 403);
    if (this.pending?.kind !== 'connect' || this.pending.operation.id !== id) {
      throw new ApiError('OPERATION_NOT_FOUND', 404);
    }
    if (this.pending.saving) throw new ApiError('CONFLICT', 409);
    this.complete({ status: 'cancelled' });
    this.schedule(0);
    return this.getState();
  }

  disconnect(): WifiState | Promise<WifiState> {
    if (!this.activate) throw new ApiError('READ_ONLY', 403);
    this.requireReady();
    if (!this.state.canDisconnect) throw new ApiError('READ_ONLY', 403);
    if (
      this.owned &&
      (!this.profileStore ||
        (this.active?.active === this.owned.path && this.active.uuid === this.owned.uuid))
    ) {
      this.release(this.owned.activation);
      this.owned = undefined;
      this.publish({ ...this.state, canDisconnect: false, canRememberConnection: false });
      this.schedule(0);
      return this.getState();
    }
    const active = this.active;
    if (!active || this.state.connection?.profileId !== active.uuid) {
      throw new ApiError('PROFILE_CHANGED', 409);
    }
    return this.changeProfiles(async (store, signal) => {
      await store.disconnect(active, signal);
      this.publish({
        ...this.state,
        connection: null,
        canDisconnect: false,
        canCheckConnectivity: false,
      });
    });
  }

  private requireProfile(uuid: string, networkId?: string): Profile {
    const match = this.state.profiles.find((profile) => profile.uuid === uuid);
    if (!match || (networkId && match.networkId !== networkId)) {
      throw new ApiError('PROFILE_NOT_FOUND', 404);
    }
    return match;
  }

  private async changeProfiles(
    change: (store: NetworkManagerProfiles, signal: AbortSignal) => Promise<void>,
  ) {
    const store = this.profileStore;
    if (!store) throw new ApiError('READ_ONLY', 403);
    return this.mutate((signal) => change(store, signal));
  }

  private async mutate(change: (signal: AbortSignal) => Promise<void>) {
    if (!this.state.providerAvailable) throw new ApiError('PROVIDER_UNAVAILABLE', 503);
    this.requireIdle();
    this.mutating = true;
    this.mutationRevision++;
    try {
      await change(this.controller.signal);
      return this.getState();
    } finally {
      this.mutating = false;
      this.schedule(0);
    }
  }

  remember(networkId: string): Promise<WifiState> {
    return this.changeProfiles(async (store, signal) => {
      const { connection, canRememberConnection } = this.state;
      const active = this.active;
      if (!active || !connection || connection.network.id !== networkId) {
        throw new ApiError('PROFILE_CHANGED', 409);
      }
      if (connection.profileId === active.uuid) return;
      if (!canRememberConnection) throw new ApiError('PROFILE_CHANGED', 409);
      await store.remember(active, signal);
      this.publish(this.withSavedProfile(active, connection.network));
    });
  }

  setEnabled(enabled: boolean): Promise<WifiState> {
    if (!this.state.canManage) throw new ApiError('READ_ONLY', 403);
    this.requireAdapter();
    return this.mutate(async (parent) => {
      const signal = AbortSignal.any([parent, AbortSignal.timeout(10000)]);
      try {
        await this.bus.setRadio(enabled, signal);
      } catch (error) {
        if (error instanceof BusError && error.reason === 'denied') {
          throw new ApiError('RADIO_DENIED', 403);
        }
        throw new ApiError('RADIO_FAILED', 503);
      }
      const { discovery, profiles } = await this.readSnapshot(signal).catch(() => {
        throw new ApiError('RADIO_FAILED', 503);
      });
      this.apply(discovery, profiles);
      this.requireAdapter();
      if (this.state.enabled !== enabled) throw new ApiError('RADIO_FAILED', 503);
    });
  }

  forget(uuid: string): Promise<WifiState> {
    return this.changeProfiles(async (store, parent) => {
      this.requireProfile(uuid);
      const signal = AbortSignal.any([parent, AbortSignal.timeout(10000)]);
      if (this.state.connection?.profileId === uuid) {
        // Only the verified activation of this private profile may be disconnected.
        if (this.active?.uuid !== uuid) throw new ApiError('PROFILE_CHANGED', 409);
        await store.disconnect(this.active, signal);
        if (this.owned?.uuid === uuid) {
          this.release(this.owned.activation);
          this.owned = undefined;
        }
      }
      await store.forget(uuid, signal);

      // A successful method call alone does not establish the resulting system state.
      const { discovery, profiles } = await this.readSnapshot(signal).catch(() => {
        throw new ApiError('PROFILE_FAILED', 503);
      });
      this.apply(discovery, profiles);
      if (discovery.activeUuid === uuid || profiles.some((profile) => profile.uuid === uuid)) {
        throw new ApiError('PROFILE_FAILED', 503);
      }
    });
  }

  updateProfile(uuid: string, { autoConnect }: ProfileRequest): Promise<WifiState> {
    return this.changeProfiles(async (store, signal) => {
      this.requireProfile(uuid);
      await store.update(uuid, autoConnect, signal);
      this.publish({
        ...this.state,
        profiles: this.state.profiles.map((profile) =>
          profile.uuid === uuid ? { ...profile, autoConnect } : profile,
        ),
      });
    });
  }

  close(): void {
    this.controller.abort();
    clearTimeout(this.timer);
    clearTimeout(this.pending?.timeout);
    if (this.pending?.kind === 'connectivity') this.pending.controller.abort();
    if (this.pending?.kind === 'connect' && this.pending.activation !== this.owned?.activation)
      this.pending.activation.stop();
    this.owned?.activation.stop();
    this.pending = undefined;
    this.owned = undefined;
    this.subscribers.clear();
  }
}
