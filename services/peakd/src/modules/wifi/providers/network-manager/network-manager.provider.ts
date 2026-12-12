import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type {
  ActiveOperation,
  CompletedOperation,
  ConnectRequest,
  ErrorCode,
  OperationResponse,
  Security,
  WifiState,
} from '@peak-os/contracts';
import { ApiError } from '../../../../errors.ts';
import type { WifiProvider } from '../../wifi.provider.ts';
import type { Activate, Activation } from './activation.ts';
import { BusError, networkManagerBus, type NetworkManagerBus } from './busctl.ts';
import {
  createDiscovery,
  lastScanOf,
  type AccessPoint,
  type Discovery,
  type ScanTarget,
} from './discovery.ts';

type Options = {
  idleMs?: number;
  scanPollMs?: number;
  scanTimeoutMs?: number;
  connectTimeoutMs?: number;
  activate?: Activate;
};
type Pending = { operation: ActiveOperation; timeout: ReturnType<typeof setTimeout> };
type ScanAttempt = Pending & { kind: 'scan'; target: ScanTarget; accepted: boolean };
type JoinAttempt = Pending & { kind: 'connect'; activation: Activation; path?: string };
type OwnedConnection = { path: string; activation: Activation };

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
  private pending?: ScanAttempt | JoinAttempt;
  private accessPoints = new Map<string, AccessPoint>();
  private owned?: OwnedConnection;
  private readonly releasing = new Set<Activation>();
  private timer?: ReturnType<typeof setTimeout>;
  private refreshing = false;
  private readonly subscribers = new Set<(state: WifiState) => void>();
  private readonly controller = new AbortController();
  private readonly discover: ReturnType<typeof createDiscovery>;
  private readonly bus: NetworkManagerBus;
  private readonly options: Required<Omit<Options, 'activate'>>;
  private readonly activate?: Activate;

  private constructor(bus: NetworkManagerBus, options: Options) {
    this.bus = bus;
    this.options = {
      idleMs: 8000,
      scanPollMs: 1000,
      scanTimeoutMs: 20000,
      connectTimeoutMs: 45000,
      ...options,
    };
    this.activate = options.activate;
    this.discover = createDiscovery(bus);
    this.state = {
      instanceId: randomUUID(),
      revision: 0,
      provider: this.kind,
      canManage: false,
      canConnect: Boolean(this.activate),
      canDisconnect: false,
      canScan: false,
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
    const provider = new NetworkManagerProvider(bus, options);
    try {
      provider.apply(await provider.discover(AbortSignal.timeout(10000)));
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

  private apply(discovery: Discovery, observing?: ScanAttempt | JoinAttempt) {
    const target = discovery.target;
    const previous = this.target;
    this.target = target;
    this.accessPoints = discovery.accessPoints ?? new Map();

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
      connection: discovery.connection,
      canScan: Boolean(target),
      canDisconnect: Boolean(this.owned && discovery.activePath === this.owned.path),
      providerAvailable: true,
      scan: { ...this.state.scan, lastCompletedAt },
    };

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
    if (
      observing?.kind === 'connect' &&
      this.pending === observing &&
      observing.path &&
      discovery.activePath === observing.path &&
      discovery.connection?.network.id === observing.operation.networkId
    ) {
      if (this.owned) this.release(this.owned.activation);
      this.owned = { path: observing.path, activation: observing.activation };
      this.complete({ status: 'success' }, { ...next, canDisconnect: true });
      return;
    }
    this.publish(next);
  }

  private schedule(delay = this.pending ? this.options.scanPollMs : this.options.idleMs) {
    clearTimeout(this.timer);
    if (this.refreshing || this.controller.signal.aborted) return;
    this.timer = setTimeout(() => {
      void this.refresh();
    }, delay);
    this.timer.unref();
  }

  private async refresh() {
    this.refreshing = true;
    const observing =
      this.pending?.kind === 'scan' && !this.pending.accepted ? undefined : this.pending;
    try {
      const next = await this.discover(
        AbortSignal.any([this.controller.signal, AbortSignal.timeout(10000)]),
      );
      if (!this.controller.signal.aborted) this.apply(next, observing);
    } catch {
      if (this.controller.signal.aborted) return;
      this.target = undefined;
      const next = {
        ...this.state,
        providerAvailable: false,
        canScan: false,
        canDisconnect: false,
      };
      if (this.pending) this.complete({ status: 'failed', code: 'PROVIDER_UNAVAILABLE' }, next);
      else this.publish(next);
    } finally {
      this.refreshing = false;
      this.schedule();
    }
  }

  private requireReady() {
    if (!this.state.providerAvailable) throw new ApiError('PROVIDER_UNAVAILABLE', 503);
    if (this.state.adapter === 'blocked') throw new ApiError('HARDWARE_BLOCKED', 409);
    if (this.state.adapter === 'missing') throw new ApiError('ADAPTER_UNAVAILABLE', 409);
    if (!this.state.enabled) throw new ApiError('RADIO_DISABLED', 409);
    if (this.pending || this.releasing.size) throw new ApiError('CONFLICT', 409);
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
        reason === 'denied' ? 'SCAN_DENIED' : reason === 'busy' ? 'CONFLICT' : 'SCAN_FAILED';
      this.complete({ status: 'failed', code });
    }
  }

  private complete(result: CompletedOperation['result'], next = this.state) {
    const attempt = this.pending;
    if (!attempt) return;
    clearTimeout(attempt.timeout);
    this.pending = undefined;
    if (attempt.kind === 'connect' && result.status !== 'success') this.release(attempt.activation);
    const completed: CompletedOperation = { ...attempt.operation, result };
    this.publish({
      ...next,
      scan: { ...next.scan, status: 'idle' },
      operations: [],
      recentOperations: [completed, ...next.recentOperations].slice(0, 12),
    });
  }

  connect({ networkId, password, autoConnect }: ConnectRequest): OperationResponse {
    if (!this.activate) throw new ApiError('READ_ONLY', 403);
    this.requireReady();
    if (autoConnect === true) throw new ApiError('READ_ONLY', 403);
    const point = this.accessPoints.get(networkId);
    if (!point) throw new ApiError('NETWORK_NOT_FOUND', 404);
    if (point.network.security === 'enterprise' || point.network.security === 'unsupported') {
      throw new ApiError('UNSUPPORTED_SECURITY', 422);
    }
    if (!this.target) throw new ApiError('ADAPTER_UNAVAILABLE', 409);
    if (this.state.connection?.network.id === networkId) throw new ApiError('CONFLICT', 409);
    const secret = passwordFor(point.network.security, password);
    const id = randomUUID();
    const operation = { id, kind: 'connect', networkId } as const;
    const activation = this.activate(id, this.target.path, point, secret);
    const timeout = setTimeout(
      () => this.complete({ status: 'failed', code: 'CONNECTION_TIMEOUT' }),
      this.options.connectTimeoutMs,
    );
    timeout.unref();
    const attempt: JoinAttempt = { kind: 'connect', operation, activation, timeout };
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
      if (this.pending === attempt) {
        this.complete({ status: 'failed', code: 'CONNECTION_FAILED' });
      }
      if (this.owned?.activation === activation) {
        this.owned = undefined;
        this.publish({ ...this.state, canDisconnect: false });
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
    this.complete({ status: 'cancelled' });
    this.schedule(0);
    return this.getState();
  }

  disconnect(): WifiState {
    if (!this.activate) throw new ApiError('READ_ONLY', 403);
    this.requireReady();
    if (!this.owned || !this.state.canDisconnect) throw new ApiError('READ_ONLY', 403);
    this.release(this.owned.activation);
    this.owned = undefined;
    this.publish({ ...this.state, canDisconnect: false });
    this.schedule(0);
    return this.getState();
  }

  setEnabled(): never {
    throw new ApiError('READ_ONLY', 403);
  }
  forget(): never {
    throw new ApiError('READ_ONLY', 403);
  }
  updateProfile(): never {
    throw new ApiError('READ_ONLY', 403);
  }

  close(): void {
    this.controller.abort();
    clearTimeout(this.timer);
    clearTimeout(this.pending?.timeout);
    if (this.pending?.kind === 'connect') this.pending.activation.stop();
    this.owned?.activation.stop();
    this.pending = undefined;
    this.owned = undefined;
    this.subscribers.clear();
  }
}
