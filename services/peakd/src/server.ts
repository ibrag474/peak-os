import { randomBytes } from 'node:crypto';
import { readFile, unlink } from 'node:fs/promises';
import { TERMINAL_HOST, TERMINAL_PORT } from '@peak-os/contracts';
import { createApp } from './app.ts';
import { desktopSession } from './auth/desktop-session.ts';
import { DEV_PORT, HOST, PORT, loadConfig } from './config/config.ts';
import { createTerminalGateway } from './modules/terminal/terminal.gateway.ts';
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
  if (config.live && !config.packaged && (process.platform !== 'linux' || !process.stderr.isTTY)) {
    throw new Error('Live Wi-Fi development requires a Linux terminal.');
  }
  const desktop = config.packaged ? await desktopSession() : undefined;
  const livePassword = desktop ? undefined : randomBytes(18).toString('base64url');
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
    desktop,
  });
  let terminal: ReturnType<typeof createTerminalGateway> | undefined;
  const terminalFile = process.env.PEAK_TERMINAL_GATEWAY_FILE;
  const terminalSocket = process.env.PEAK_TERMINAL_SOCKET;
  if (desktop && terminalFile && terminalSocket) {
    try {
      const key = await readFile(terminalFile, 'utf8');
      await unlink(terminalFile);
      if (!/^[\w-]{43}$/.test(key)) throw new Error('Invalid Terminal startup credential.');
      terminal = createTerminalGateway({
        origin: `http://${TERMINAL_HOST}:${TERMINAL_PORT}`,
        key,
        socketPath: terminalSocket,
        isActive: desktop.isActive,
      });
      await terminal.listen({ host: TERMINAL_HOST, port: TERMINAL_PORT });
    } catch {
      app.log.error('Terminal could not start.');
      await terminal?.close();
      terminal = undefined;
    }
  }
  async function close() {
    await Promise.all([app.close(), terminal?.close()]);
  }
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      void close();
    });
  }
  try {
    await app.listen({ host: HOST, port: PORT });
    if (livePassword) {
      process.stderr.write(
        `Peak OS Settings at http://${HOST}:${config.development ? DEV_PORT : PORT}/\nUsername: peak\nSession password: ${livePassword}\n`,
      );
    } else if (desktop) {
      app.log.info('Peak OS is running with NetworkManager.');
      process.send?.('ready');
    }
  } catch (error) {
    await close();
    throw error;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : 'peakd could not start.');
  process.exitCode = 1;
}
