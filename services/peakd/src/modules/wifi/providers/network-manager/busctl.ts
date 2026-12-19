import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { z } from 'zod';

const execute = promisify(execFile);
const manager = 'org.freedesktop.NetworkManager';
const path = '/org/freedesktop/NetworkManager';
const properties = 'org.freedesktop.DBus.Properties';
const wireless = manager + '.Device.Wireless';
const variant = z.object({ type: z.string(), data: z.unknown() });
const dictionary = z.record(z.string(), variant);
const objectPath = z.string().regex(/^\/org\/freedesktop\/NetworkManager(?:\/[A-Za-z0-9_]+)+$/);
const validPath = (
  value: string,
  collection: 'Devices' | 'AccessPoint' | 'IP4Config' | 'IP6Config' | 'ActiveConnection',
) => new RegExp(`^${path}/${collection}/[0-9]+$`).test(value);

export type Properties = z.infer<typeof dictionary>;

export class BusError extends Error {
  readonly reason: 'denied' | 'missing' | 'busy' | 'timeout' | 'unavailable';

  constructor(reason: BusError['reason'] = 'unavailable') {
    super('NetworkManager D-Bus call failed.');
    this.reason = reason;
  }
}

// Translate systemd's typed JSON inside the transport boundary.
export function readReply(stdout: string, signature: string) {
  const reply = z
    .object({ type: z.literal(signature), data: z.tuple([z.unknown()]) })
    .parse(JSON.parse(stdout));
  return reply.data[0];
}

async function call(
  object: string,
  iface: string,
  method: string,
  signature: string,
  args: string[],
  signal: AbortSignal,
): Promise<string> {
  const timeoutSeconds = method === 'CheckConnectivity' ? 15 : 3;
  try {
    const { stdout } = await execute(
      '/usr/bin/busctl',
      [
        '--system',
        '--json=short',
        '--no-pager',
        `--timeout=${timeoutSeconds}s`,
        '--allow-interactive-authorization=no',
        '--auto-start=no',
        'call',
        manager,
        object,
        iface,
        method,
        signature,
        ...args,
      ],
      {
        env: { LC_ALL: 'C' },
        timeout: timeoutSeconds * 1000 + 500,
        maxBuffer: 256 * 1024,
        signal,
      },
    );
    return stdout;
  } catch (error) {
    // busctl emits human-readable errors. Keep diagnostics and D-Bus paths private.
    const stderr = error instanceof Error && 'stderr' in error ? String(error.stderr) : '';
    if (
      /unknown object|unknownobject|no such object|does not exist at path|no such interface/i.test(
        stderr,
      )
    ) {
      throw new BusError('missing');
    }
    if (
      /not authorized|access denied|permission denied|not permitted|authentication/i.test(stderr)
    ) {
      throw new BusError('denied');
    }
    if (
      /timed out|timeout/i.test(stderr) ||
      (error instanceof Error && 'killed' in error && error.killed)
    ) {
      throw new BusError('timeout');
    }
    if (/busy|scanning not allowed|scan.{0,30}in progress/i.test(stderr)) {
      throw new BusError('busy');
    }
    throw new BusError();
  }
}

async function readProperties(object: string, iface: string, signal: AbortSignal) {
  return dictionary.parse(
    readReply(await call(object, properties, 'GetAll', 's', [iface], signal), 'a{sv}'),
  );
}

function checkedPath(value: string, collection: Parameters<typeof validPath>[1]): string {
  if (!validPath(value, collection)) throw new BusError('missing');
  return value;
}

export const networkManagerBus = {
  manager: (signal: AbortSignal) => readProperties(path, manager, signal),
  device: (object: string, signal: AbortSignal) =>
    readProperties(checkedPath(object, 'Devices'), manager + '.Device', signal),
  wifi: (object: string, signal: AbortSignal) =>
    readProperties(checkedPath(object, 'Devices'), wireless, signal),
  accessPoint: (object: string, signal: AbortSignal) =>
    readProperties(checkedPath(object, 'AccessPoint'), manager + '.AccessPoint', signal),
  ipConfig: (object: string, version: 4 | 6, signal: AbortSignal) =>
    readProperties(
      checkedPath(object, `IP${version}Config`),
      `${manager}.IP${version}Config`,
      signal,
    ),
  active: (object: string, signal: AbortSignal) =>
    readProperties(checkedPath(object, 'ActiveConnection'), manager + '.Connection.Active', signal),
  async devices(signal: AbortSignal) {
    return z
      .array(objectPath)
      .max(64)
      .parse(readReply(await call(path, manager, 'GetDevices', '', [], signal), 'ao'));
  },
  async setRadio(enabled: boolean, signal: AbortSignal) {
    await call(
      path,
      properties,
      'Set',
      'ssv',
      [manager, 'WirelessEnabled', 'b', String(enabled)],
      signal,
    );
  },
  async checkConnectivity(signal: AbortSignal) {
    // The global result may describe another interface. Discovery reads the Wi-Fi device.
    readReply(await call(path, manager, 'CheckConnectivity', '', [], signal), 'u');
  },
  async scan(object: string, signal: AbortSignal) {
    await call(checkedPath(object, 'Devices'), wireless, 'RequestScan', 'a{sv}', ['0'], signal);
  },
};

export type NetworkManagerBus = typeof networkManagerBus;
