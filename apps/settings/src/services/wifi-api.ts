import {
  WIFI_API,
  operationResponse,
  wifiState,
  type ConnectRequest,
  type ConnectivityRequest,
  type ProfileRequest,
} from '@peak-os/contracts';
import { request, withSettingsSession } from './settings-api';

export { SettingsApiError as WifiApiError } from './settings-api';

export const wifiApi = {
  state: () => withSettingsSession(() => request(WIFI_API + '/state', wifiState)),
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
