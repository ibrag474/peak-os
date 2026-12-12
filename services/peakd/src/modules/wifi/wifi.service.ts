import type { WifiEvent, WifiState } from '@peak-os/contracts';
import type { WifiProvider } from './wifi.provider.ts';

import { ApiError } from '../../errors.ts';

function revisionOf({ instanceId, revision }: WifiState): WifiEvent {
  return { instanceId, revision };
}

export function createWifiService(provider: WifiProvider) {
  return {
    state: () => provider.getState(),
    setEnabled: provider.setEnabled.bind(provider),
    scan: provider.scan.bind(provider),
    checkConnectivity: provider.checkConnectivity.bind(provider),
    connect: provider.connect.bind(provider),
    cancel: provider.cancel.bind(provider),
    disconnect: provider.disconnect.bind(provider),
    forget: provider.forget.bind(provider),
    remember(networkId: string) {
      if (!provider.remember) throw new ApiError('READ_ONLY', 403);
      return provider.remember(networkId);
    },
    updateProfile: provider.updateProfile.bind(provider),
    subscribe(listener: (event: WifiEvent) => void) {
      const unsubscribe = provider.subscribe((state) => listener(revisionOf(state)));
      listener(revisionOf(provider.getState()));
      return unsubscribe;
    },
  };
}
export type WifiService = ReturnType<typeof createWifiService>;
