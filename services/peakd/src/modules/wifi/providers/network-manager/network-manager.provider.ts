import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type {
  CompletedOperation,
  ErrorCode,
  OperationResponse,
  WifiState,
} from '@peak-os/contracts';
import { ApiError } from '../../../../errors.ts';
import type { WifiProvider } from '../../wifi.provider.ts';
import { BusError, networkManagerBus, type NetworkManagerBus } from './busctl.ts';
import { createDiscovery, lastScanOf, type Discovery, type ScanTarget } from './discovery.ts';

type Options = { idleMs?: number; scanPollMs?: number; scanTimeoutMs?: number };
type ScanAttempt = {
  id: string;
  target: ScanTarget;
  accepted: boolean;
  timeout: ReturnType<typeof setTimeout>;
};

export class NetworkManagerProvider implements WifiProvider {
  readonly kind = 'network-manager';
  private state: WifiState;
  private target?: ScanTarget;
  private pending?: ScanAttempt;
  private timer?: ReturnType<typeof setTimeout>;
  private refreshing = false;
  private readonly subscribers = new Set<(state: WifiState) => void>();
  private readonly controller = new AbortController();
  private readonly discover: ReturnType<typeof createDiscovery>;
  private readonly bus: NetworkManagerBus;
  private readonly options: Required<Options>;

  private constructor(bus: NetworkManagerBus, options: Options) {
    this.bus = bus;
    this.options = { idleMs: 8000, scanPollMs: 1000, scanTimeoutMs: 20000, ...options };
    this.discover = createDiscovery(bus);
    this.state = {
      instanceId: randomUUID(),
      revision: 0,
      provider: this.kind,
      canManage: false,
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

  private apply(discovery: Discovery, observing?: ScanAttempt) {
    const target = discovery.target;
    const previous = this.target;
    this.target = target;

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
      providerAvailable: true,
      scan: { ...this.state.scan, lastCompletedAt },
    };

    if (observing && this.pending === observing) {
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
    this.publish(next);
  }

  private schedule(delay = this.pending?.accepted ? this.options.scanPollMs : this.options.idleMs) {
    clearTimeout(this.timer);
    if (this.refreshing || this.controller.signal.aborted) return;
    this.timer = setTimeout(() => {
      void this.refresh();
    }, delay);
    this.timer.unref();
  }

  private async refresh() {
    this.refreshing = true;
    const observing = this.pending?.accepted ? this.pending : undefined;
    try {
      const next = await this.discover(
        AbortSignal.any([this.controller.signal, AbortSignal.timeout(10000)]),
      );
      if (!this.controller.signal.aborted) this.apply(next, observing);
    } catch {
      if (this.controller.signal.aborted) return;
      this.target = undefined;
      const next = { ...this.state, providerAvailable: false, canScan: false };
      if (this.pending) this.complete({ status: 'failed', code: 'PROVIDER_UNAVAILABLE' }, next);
      else this.publish(next);
    } finally {
      this.refreshing = false;
      this.schedule();
    }
  }

  scan(): OperationResponse {
    if (!this.state.providerAvailable) throw new ApiError('PROVIDER_UNAVAILABLE', 503);
    if (this.state.adapter === 'blocked') throw new ApiError('HARDWARE_BLOCKED', 409);
    if (this.state.adapter === 'missing') throw new ApiError('ADAPTER_UNAVAILABLE', 409);
    if (!this.state.enabled) throw new ApiError('RADIO_DISABLED', 409);
    if (this.pending) throw new ApiError('CONFLICT', 409);
    if (!this.target) throw new ApiError('SCAN_FAILED', 409);
    const id = randomUUID();
    const timeout = setTimeout(
      () => this.complete({ status: 'failed', code: 'SCAN_TIMEOUT' }),
      this.options.scanTimeoutMs,
    );
    timeout.unref();
    const attempt = { id, target: this.target, timeout, accepted: false };
    this.pending = attempt;
    this.publish({
      ...this.state,
      scan: { ...this.state.scan, status: 'scanning' },
      operations: [{ id, kind: 'scan' }],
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
    const completed: CompletedOperation = { id: attempt.id, kind: 'scan', result };
    this.publish({
      ...next,
      scan: { ...next.scan, status: 'idle' },
      operations: [],
      recentOperations: [completed, ...next.recentOperations].slice(0, 12),
    });
  }

  setEnabled(): never {
    throw new ApiError('READ_ONLY', 403);
  }
  connect(): never {
    throw new ApiError('READ_ONLY', 403);
  }
  cancel(): never {
    throw new ApiError('READ_ONLY', 403);
  }
  disconnect(): never {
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
    this.pending = undefined;
    this.subscribers.clear();
  }
}
