import { randomBytes } from 'node:crypto';
import { createApp } from './app.ts';
import { HOST, PORT, loadConfig } from './config/config.ts';
import {
  activate,
  checkActivationHelper,
} from './modules/wifi/providers/network-manager/activation.ts';
import { MockWifiProvider } from './modules/wifi/providers/mock.provider.ts';
import { networkManagerProfiles } from './modules/wifi/providers/network-manager/profiles.ts';
import { NetworkManagerProvider } from './modules/wifi/providers/network-manager/network-manager.provider.ts';

try {
  if (process.getuid?.() === 0) throw new Error('peakd must run as an unprivileged user.');
  const config = loadConfig(process.env);
  if (config.live && (process.platform !== 'linux' || !process.stderr.isTTY)) {
    throw new Error('Live Wi-Fi development requires a Linux terminal.');
  }
  const livePassword = config.live ? randomBytes(18).toString('base64url') : undefined;
  if (config.liveConnect) await checkActivationHelper();
  const provider = config.live
    ? await NetworkManagerProvider.start(undefined, {
        radio: config.liveRadio,
        activate: config.liveConnect ? activate : undefined,
        profiles: config.liveProfiles ? networkManagerProfiles : undefined,
      })
    : new MockWifiProvider(config.mock);
  const app = createApp({
    provider,
    origins: config.origins,
    assets: config.development ? 'docs' : 'all',
    livePassword,
  });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      void app.close();
    });
  }
  try {
    await app.listen({ host: HOST, port: PORT });
    if (livePassword) {
      process.stderr.write(
        `Live Wi-Fi (${config.liveProfiles ? 'saved networks' : config.liveConnect ? 'temporary connections' : 'scan and check'}${config.liveRadio ? ', system-wide radio control' : ''}) at http://${HOST}:${PORT}/\nUsername: peak\nSession password: ${livePassword}\n`,
      );
    } else app.log.info('Peak OS is running with simulated Wi-Fi hardware.');
  } catch (error) {
    await app.close();
    throw error;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : 'peakd could not start.');
  process.exitCode = 1;
}
