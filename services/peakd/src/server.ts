import { createApp } from './app.ts';
import { HOST, PORT, loadConfig } from './config/config.ts';
import { MockWifiProvider } from './modules/wifi/providers/mock.provider.ts';

try {
  if (process.getuid?.() === 0) throw new Error('peakd must run as an unprivileged user.');
  const config = loadConfig(process.env);
  const app = createApp({
    provider: new MockWifiProvider(config.mock),
    origins: config.origins,
    assets: config.development ? 'docs' : 'all',
  });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      void app.close();
    });
  }
  await app.listen({ host: HOST, port: PORT });
  app.log.info('Peak OS is running with simulated Wi-Fi hardware.');
} catch (error) {
  console.error(error instanceof Error ? error.message : 'peakd could not start.');
  process.exitCode = 1;
}
