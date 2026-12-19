import type {
  ConnectRequest,
  ConnectivityRequest,
  OperationResponse,
  ProfileRequest,
  WifiState,
} from '@peak-os/contracts';

export interface WifiProvider {
  readonly kind: WifiState['provider'];
  getState(): WifiState;
  setEnabled(enabled: boolean): WifiState | Promise<WifiState>;
  scan(): OperationResponse;
  checkConnectivity(request: ConnectivityRequest): OperationResponse;
  connect(request: ConnectRequest): OperationResponse;
  cancel(id: string): WifiState;
  disconnect(): WifiState | Promise<WifiState>;
  remember?(networkId: string): Promise<WifiState>;
  forget(uuid: string): WifiState | Promise<WifiState>;
  updateProfile(uuid: string, patch: ProfileRequest): WifiState | Promise<WifiState>;
  subscribe(listener: (state: WifiState) => void): () => void;
  close(): void;
}
