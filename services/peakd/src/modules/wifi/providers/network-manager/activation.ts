import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { ApiError } from '../../../../errors.ts';
import type { AccessPoint } from './discovery.ts';

const python = '/usr/bin/python3';
const script = fileURLToPath(new URL('../../../../../helpers/wifi-activate.py', import.meta.url));
const safeEnv = { LC_ALL: 'C.UTF-8' };

export function startHelper(args: string[], signal?: AbortSignal) {
  return spawn(python, ['-I', '-B', script, ...args], {
    env: safeEnv,
    stdio: ['pipe', 'pipe', 'ignore'],
    signal,
  });
}

export async function checkActivationHelper() {
  const signal = AbortSignal.timeout(15_000);
  const ok = await new Promise<boolean>((resolve) => {
    const child = spawn(python, ['-I', script, '--check'], {
      env: safeEnv,
      stdio: 'ignore',
      signal,
    });
    child.once('error', () => resolve(false));
    child.once('close', (code) => resolve(code === 0));
  });
  if (!ok) {
    if (signal.aborted) throw new Error('The NetworkManager Wi-Fi helper took too long to start.');
    throw new Error(
      'Live Wi-Fi connections require /usr/bin/python3, python3-dbus and python3-gi.',
    );
  }
}

const message = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.literal('connected'),
    path: z.string().regex(/^\/org\/freedesktop\/NetworkManager\/ActiveConnection\/[0-9]+$/),
  }),
  z.strictObject({
    status: z.literal('failed'),
    code: z.enum([
      'CONNECTION_FAILED',
      'CONNECTION_DENIED',
      'AUTHENTICATION_FAILED',
      'IP_CONFIG_FAILED',
      'ADAPTER_UNAVAILABLE',
      'NETWORK_NOT_FOUND',
      'PROFILE_NOT_FOUND',
      'PROFILE_CHANGED',
    ]),
  }),
]);

export interface Activation {
  connected: Promise<string>;
  closed: Promise<void>;
  stop(keepConnected?: boolean): void;
}

export type Activate = (
  id: string,
  device: string,
  ap: AccessPoint,
  password: string | undefined,
  profileId?: string,
) => Activation;

export const activate: Activate = (id, device, ap, password, profileId) => {
  const child = startHelper([]);
  const closed = new Promise<void>((resolve) => child.once('close', () => resolve()));
  function stop(keepConnected?: boolean) {
    if (child.stdin.writableEnded || child.stdin.destroyed) return;
    if (profileId) {
      // EOF cancels a saved activation. K ends monitoring without disconnecting it.
      child.stdin.end(keepConnected ? 'K' : undefined);
    } else {
      child.stdin.end();
      child.kill();
    }
  }
  const connected = new Promise<string>((resolve, reject) => {
    let output = '';
    function failed() {
      reject(new ApiError('CONNECTION_FAILED', 409));
      stop();
    }
    child.once('error', failed);
    child.once('close', () => reject(new ApiError('CONNECTION_FAILED', 409)));
    child.stdin.on('error', failed);
    child.stdout.on('error', failed);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (data: string) => {
      output += data;
      if (output.length > 512) {
        failed();
        return;
      }
      if (!output.endsWith('\n')) return;
      try {
        const reply = message.parse(JSON.parse(output));
        if (reply.status === 'connected') resolve(reply.path);
        else reject(new ApiError(reply.code, 409));
      } catch {
        failed();
      }
    });
  });
  child.stdin.write(
    JSON.stringify({
      id,
      device,
      ap: ap.path,
      ssid: ap.ssid,
      flags: ap.flags,
      security: ap.network.security,
      password,
      profileId,
    }) + '\n',
  );
  return { connected, closed, stop };
};
