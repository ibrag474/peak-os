import { z } from 'zod';

export const API = '/api/v1';
export const WIFI_API = API + '/wifi';
export const APP_HEADER = 'x-peak-app';
export const SETTINGS_APP = 'settings';

export const errorCode = z.enum([
  'INVALID_REQUEST',
  'UNAUTHORIZED',
  'FORBIDDEN',
  'NOT_FOUND',
  'NETWORK_NOT_FOUND',
  'PROFILE_NOT_FOUND',
  'PROFILE_DENIED',
  'PROFILE_FAILED',
  'PROFILE_SAVE_FAILED',
  'PROFILE_CHANGED',
  'OPERATION_NOT_FOUND',
  'CONFLICT',
  'RADIO_DENIED',
  'RADIO_FAILED',
  'RADIO_DISABLED',
  'ADAPTER_UNAVAILABLE',
  'HARDWARE_BLOCKED',
  'UNSUPPORTED_SECURITY',
  'READ_ONLY',
  'PROVIDER_UNAVAILABLE',
  'SCAN_FAILED',
  'SCAN_TIMEOUT',
  'SCAN_DENIED',
  'INCORRECT_PASSWORD',
  'INVALID_WIFI_PASSWORD',
  'AUTHENTICATION_FAILED',
  'CONNECTION_DENIED',
  'CONNECTION_FAILED',
  'CONNECTION_TIMEOUT',
  'IP_CONFIG_FAILED',
  'CONNECTION_CHANGED',
  'CHECK_DISABLED',
  'CHECK_DENIED',
  'CHECK_FAILED',
  'CHECK_TIMEOUT',
  'INTERNAL_ERROR',
]);
export type ErrorCode = z.infer<typeof errorCode>;
export const apiError = z.strictObject({
  error: z.strictObject({ code: errorCode, message: z.string() }),
});

const networkId = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
const profileId = z.uuid();
const operationId = z.uuid();
export const security = z.enum([
  'open',
  'wpa2-personal',
  'wpa3-personal',
  'enterprise',
  'unsupported',
]);
export type Security = z.infer<typeof security>;
const signal = z.number().int().min(0).max(100);
const ssid = z.string().min(1).max(128);

export const networkSchema = z.strictObject({ id: networkId, ssid, security, signal });
export type Network = z.infer<typeof networkSchema>;

export const profileSchema = z.strictObject({
  uuid: profileId,
  networkId,
  ssid,
  security,
  autoConnect: z.boolean(),
});
export type Profile = z.infer<typeof profileSchema>;

export const connectivity = z.enum(['internet', 'limited', 'captive', 'unknown']);
export type Connectivity = z.infer<typeof connectivity>;
export const connectionSchema = z.strictObject({
  network: networkSchema,
  profileId: profileId.nullable(),
  connectivity,
  ipAddress: z.string().nullable(),
  macAddress: z.string().nullable(),
});
export type Connection = z.infer<typeof connectionSchema>;

const operationFields = {
  id: operationId,
  kind: z.enum(['scan', 'connect', 'connectivity']),
  networkId: networkId.optional(),
};
export const activeOperation = z.strictObject({
  ...operationFields,
  phase: z.literal('saving').optional(),
});
export const completedOperation = z.strictObject({
  ...operationFields,
  result: z.discriminatedUnion('status', [
    z.strictObject({
      status: z.literal('success'),
      warning: z.literal('PROFILE_SAVE_FAILED').optional(),
    }),
    z.strictObject({ status: z.literal('cancelled') }),
    z.strictObject({ status: z.literal('failed'), code: errorCode }),
  ]),
});
export type ActiveOperation = z.infer<typeof activeOperation>;
export type CompletedOperation = z.infer<typeof completedOperation>;

export const wifiState = z.strictObject({
  instanceId: z.uuid(),
  revision: z.number().int().nonnegative(),
  provider: z.enum(['mock', 'network-manager']),
  canManage: z.boolean(),
  canManageProfiles: z.boolean(),
  canRememberConnection: z.boolean(),
  canConnect: z.boolean(),
  canDisconnect: z.boolean(),
  canScan: z.boolean(),
  canCheckConnectivity: z.boolean(),
  providerAvailable: z.boolean(),
  adapter: z.enum(['available', 'missing', 'blocked']),
  enabled: z.boolean(),
  connection: connectionSchema.nullable(),
  networks: z.array(networkSchema),
  profiles: z.array(profileSchema),
  scan: z.strictObject({
    status: z.enum(['idle', 'scanning']),
    lastCompletedAt: z.iso.datetime().nullable(),
  }),
  operations: z.array(activeOperation),
  recentOperations: z.array(completedOperation),
});
export type WifiState = z.infer<typeof wifiState>;

export const wifiEvent = wifiState.pick({ instanceId: true, revision: true });
export type WifiEvent = z.infer<typeof wifiEvent>;

export const radioRequest = z.strictObject({ enabled: z.boolean() });
export const connectRequest = z.strictObject({
  networkId,
  profileId: profileId.optional(),
  password: z.string().min(1).max(128).optional(),
  autoConnect: z.boolean().optional(),
});
export type ConnectRequest = z.infer<typeof connectRequest>;
export const connectivityRequest = z.strictObject({
  networkId,
  simulateSignIn: z.literal(true).optional(),
});
export type ConnectivityRequest = z.infer<typeof connectivityRequest>;
export const rememberRequest = z.strictObject({ networkId });
export const profileRequest = z.strictObject({ autoConnect: z.boolean() });
export type ProfileRequest = z.infer<typeof profileRequest>;
export const profileParams = z.strictObject({ uuid: profileId });
export const operationParams = z.strictObject({ id: operationId });
export const operationResponse = z.strictObject({ operationId });
export type OperationResponse = z.infer<typeof operationResponse>;

export const emptyRequest = z.strictObject({});
export const sessionResponse = z.strictObject({ application: z.literal(SETTINGS_APP) });

export const securityNames: Record<Security, string> = {
  open: 'Open network',
  'wpa2-personal': 'WPA2 Personal',
  'wpa3-personal': 'WPA3 Personal',
  enterprise: 'Enterprise security',
  unsupported: 'Other security',
};

export const errorMessages: Record<ErrorCode, string> = {
  INVALID_REQUEST: 'Check the settings and try again.',
  UNAUTHORIZED: 'Your Settings session expired. Try again.',
  FORBIDDEN: 'This request is not allowed.',
  NOT_FOUND: 'This resource could not be found.',
  NETWORK_NOT_FOUND: 'This network is no longer in range.',
  PROFILE_NOT_FOUND: 'This saved network is no longer available.',
  PROFILE_DENIED: 'NetworkManager did not authorize this saved network change.',
  PROFILE_FAILED: 'NetworkManager could not manage this saved network. Try again.',
  PROFILE_SAVE_FAILED: 'Connected, but NetworkManager could not save this network.',
  PROFILE_CHANGED: 'The network profile or connection changed. Review Settings and try again.',
  OPERATION_NOT_FOUND: 'This operation has already ended.',
  CONFLICT: 'Another Wi-Fi operation is in progress.',
  RADIO_DENIED: 'NetworkManager did not authorize changing Wi-Fi in this session.',
  RADIO_FAILED: 'Could not confirm the Wi-Fi switch change. Check the current state and try again.',
  RADIO_DISABLED: 'Turn on Wi-Fi to continue.',
  ADAPTER_UNAVAILABLE: 'A Wi-Fi adapter could not be found.',
  HARDWARE_BLOCKED: 'Wi-Fi is disabled by a hardware switch.',
  UNSUPPORTED_SECURITY: 'This Wi-Fi security type cannot be used to connect.',
  READ_ONLY: 'This action is unavailable in the current Wi-Fi mode.',
  PROVIDER_UNAVAILABLE: 'The Wi-Fi provider is unavailable. Try again.',
  SCAN_FAILED: 'NetworkManager could not scan for networks. Try again.',
  SCAN_TIMEOUT: 'The Wi-Fi scan timed out. Try again.',
  SCAN_DENIED: 'NetworkManager did not authorize scanning from this session.',
  INCORRECT_PASSWORD: 'Incorrect password. Check it and try again.',
  INVALID_WIFI_PASSWORD: 'Enter a valid password for this network.',
  AUTHENTICATION_FAILED: 'Wi-Fi authentication failed. Check the password and try again.',
  CONNECTION_DENIED: 'NetworkManager did not authorize connecting from this session.',
  CONNECTION_FAILED: 'Could not join this network. Try again.',
  CONNECTION_TIMEOUT: 'The connection timed out. Try again.',
  IP_CONFIG_FAILED:
    'The network could not assign a usable IP address. Retry or choose another network.',
  CONNECTION_CHANGED: 'The Wi-Fi connection changed. Check the current network and try again.',
  CHECK_DISABLED: 'Internet checks are unavailable in the system network settings.',
  CHECK_DENIED: 'NetworkManager did not authorize an internet check.',
  CHECK_FAILED: 'Could not check internet access. Try again.',
  CHECK_TIMEOUT: 'The internet check timed out. Try again.',
  INTERNAL_ERROR: 'Peak OS could not complete the request. Try again.',
};
