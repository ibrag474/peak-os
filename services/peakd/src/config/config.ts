import { scenarioNames, type Scenario } from '../modules/wifi/providers/mock.scenarios.ts';

export const HOST = '127.0.0.1';
export const PORT = 3800;
export const DEV_PORT = 5173;

export function loadConfig(env: NodeJS.ProcessEnv) {
  const development = env.PEAK_MODE === 'development';
  const packaged = env.PEAK_MODE === 'desktop';
  const liveProfiles = packaged || env.PEAK_MODE === 'system-profiles';
  const liveConnect = env.PEAK_MODE === 'system-connect' || liveProfiles;
  const live = env.PEAK_MODE === 'system' || liveConnect;
  if (env.PEAK_MODE && !development && !live) throw new Error('Unsupported PEAK_MODE.');
  const configuredProvider = env.PEAK_WIFI_PROVIDER;
  if (
    configuredProvider !== undefined &&
    configuredProvider !== (live ? 'network-manager' : 'mock')
  ) {
    throw new Error('Wi-Fi provider does not match the selected runtime.');
  }
  if (!development && (env.PEAK_WIFI_SCENARIO || env.PEAK_WIFI_DETERMINISTIC)) {
    throw new Error('Mock scenario overrides are available in development only.');
  }
  const scenario = env.PEAK_WIFI_SCENARIO ?? 'demo';
  if (!scenarioNames.some((name) => name === scenario))
    throw new Error('Unknown mock Wi-Fi scenario.');

  return {
    development,
    packaged,
    live,
    liveConnect,
    liveProfiles,
    liveRadio: packaged || (live && env.PEAK_WIFI_RADIO === '1'),
    origins: [
      `http://${HOST}:${PORT}`,
      ...(packaged ? [] : [`http://localhost:${PORT}`]),
      ...(development ? [`http://${HOST}:${DEV_PORT}`, `http://localhost:${DEV_PORT}`] : []),
    ],
    mock: {
      scenario: scenario as Scenario,
      backgroundMs: env.PEAK_WIFI_DETERMINISTIC === '1' ? 0 : 14000,
    },
  };
}
