import type { Connectivity, ErrorCode, Network, WifiState } from '@peak-os/contracts';

export type MockNetwork = Network & {
  password?: string;
  connectivity?: Connectivity;
  failure?: ErrorCode;
};

export const mockNetworks = [
  {
    id: 'net_L8dw',
    ssid: 'Cedar House',
    signal: 96,
    security: 'wpa2-personal',
    password: 'cedar-demo-24',
  },
  {
    id: 'net_F4cm',
    ssid: 'Studio 5G',
    signal: 78,
    security: 'wpa3-personal',
    password: 'studio-demo-5g',
  },
  { id: 'net_P5qs', ssid: 'Library Wi-Fi', signal: 60, security: 'open' },
  {
    id: 'net_C7rb',
    ssid: 'Common Ground',
    signal: 92,
    security: 'wpa2-personal',
    password: 'common-demo-24',
  },
  { id: 'net_H1vj', ssid: 'Corner Café', signal: 79, security: 'open', connectivity: 'captive' },
  { id: 'net_N4kt', ssid: 'Maple Guest', signal: 67, security: 'open' },
  {
    id: 'net_S6uz',
    ssid: 'Northstar 5G',
    signal: 54,
    security: 'wpa3-personal',
    password: 'northstar-demo-5g',
  },
  { id: 'net_U9ap', ssid: 'Peak Campus', signal: 39, security: 'enterprise' },
  { id: 'net_Y2hx', ssid: 'Workshop Mesh', signal: 24, security: 'open', connectivity: 'limited' },
  { id: 'net_T3le', ssid: 'Garden Annex', signal: 31, security: 'open' },
] satisfies MockNetwork[];

export const demoNetworkIds = {
  home: 'net_L8dw',
  studio: 'net_F4cm',
  library: 'net_P5qs',
  secured: 'net_C7rb',
  captive: 'net_H1vj',
  open: 'net_N4kt',
  limited: 'net_Y2hx',
  rotating: 'net_T3le',
} as const;

export const scenarioNames = [
  'demo',
  'disconnected',
  'disabled',
  'empty',
  'no-adapter',
  'blocked',
  'failure',
  'timeout',
  'limited',
  'captive',
  'check-failure',
] as const;
export type Scenario = (typeof scenarioNames)[number];

export function createFixture(scenario: Scenario) {
  const adapter: WifiState['adapter'] =
    scenario === 'no-adapter' ? 'missing' : scenario === 'blocked' ? 'blocked' : 'available';
  const enabled = adapter === 'available' && scenario !== 'disabled';
  const networks: MockNetwork[] =
    scenario === 'empty'
      ? []
      : mockNetworks.map((entry) => {
          if (entry.id !== demoNetworkIds.open) return { ...entry };
          if (scenario === 'failure') return { ...entry, failure: 'CONNECTION_FAILED' };
          if (scenario === 'timeout') return { ...entry, failure: 'CONNECTION_TIMEOUT' };
          return { ...entry };
        });
  const initialConnection = {
    demo: demoNetworkIds.home,
    limited: demoNetworkIds.limited,
    captive: demoNetworkIds.captive,
    'check-failure': demoNetworkIds.captive,
  };
  return {
    adapter,
    enabled,
    networks,
    saved:
      scenario === 'empty'
        ? []
        : [demoNetworkIds.home, demoNetworkIds.studio, demoNetworkIds.library],
    connected: initialConnection[scenario as keyof typeof initialConnection],
  };
}
