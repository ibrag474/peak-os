import {
  API,
  APP_HEADER,
  SETTINGS_APP,
  WIFI_API,
  apiError,
  errorMessages,
  operationResponse,
  sessionResponse,
  wifiState,
  type ConnectRequest,
  type ConnectivityRequest,
  type ProfileRequest,
  type ErrorCode,
} from '@peak-os/contracts';
import type { z } from 'zod';

export class WifiApiError extends Error {
  constructor(public readonly code: ErrorCode | 'BACKEND_UNAVAILABLE') {
    super(
      code === 'BACKEND_UNAVAILABLE'
        ? 'Settings could not reach the Wi-Fi service. Try again.'
        : errorMessages[code],
    );
  }
}

async function request<T extends z.ZodType>(
  path: string,
  schema: T,
  method = 'GET',
  body?: unknown,
  timeoutMs = 6000,
): Promise<z.infer<T>> {
  try {
    const response = await fetch(path, {
      method,
      signal: AbortSignal.timeout(timeoutMs),
      credentials: 'same-origin',
      cache: 'no-store',
      headers:
        method === 'GET'
          ? {}
          : {
              [APP_HEADER]: SETTINGS_APP,
              ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
            },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data: unknown = await response.json();
    if (!response.ok) {
      const error = apiError.safeParse(data);
      throw new WifiApiError(error.success ? error.data.error.code : 'BACKEND_UNAVAILABLE');
    }
    const result = schema.safeParse(data);
    if (!result.success) throw new WifiApiError('BACKEND_UNAVAILABLE');
    return result.data;
  } catch (error) {
    if (error instanceof WifiApiError) throw error;
    throw new WifiApiError('BACKEND_UNAVAILABLE');
  }
}

let session: Promise<unknown> | undefined;
export function openSettingsSession(): Promise<unknown> {
  session ??= request(API + '/session', sessionResponse, 'POST', {}).finally(() => {
    session = undefined;
  });
  return session;
}

export const wifiApi = {
  async state() {
    try {
      return await request(WIFI_API + '/state', wifiState);
    } catch (error) {
      if (!(error instanceof WifiApiError) || error.code !== 'UNAUTHORIZED') throw error;
      await openSettingsSession();
      return request(WIFI_API + '/state', wifiState);
    }
  },
  eventsUrl: WIFI_API + '/events',
  scan: () => request(WIFI_API + '/scan', operationResponse, 'POST'),
  checkConnectivity: (body: ConnectivityRequest) =>
    request(WIFI_API + '/connectivity', operationResponse, 'POST', body),
  retrySave: (networkId: string) =>
    request(WIFI_API + '/profiles', wifiState, 'POST', { networkId }),
  setEnabled: (enabled: boolean) =>
    request(WIFI_API + '/radio', wifiState, 'PUT', { enabled }, 12000),
  connect: (body: ConnectRequest) =>
    request(WIFI_API + '/connect', operationResponse, 'POST', body),
  cancel: (id: string) => request(WIFI_API + '/operations/' + id, wifiState, 'DELETE'),
  disconnect: () => request(WIFI_API + '/disconnect', wifiState, 'POST'),
  updateProfile: (uuid: string, patch: ProfileRequest) =>
    request(WIFI_API + '/profiles/' + uuid, wifiState, 'PATCH', patch),
  forget: (uuid: string) =>
    request(WIFI_API + '/profiles/' + uuid, wifiState, 'DELETE', undefined, 12000),
};
