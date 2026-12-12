import { createHmac, randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import { z } from 'zod';
import type { Connectivity, Network, Security, WifiState } from '@peak-os/contracts';
import { sortNetworks } from '../../wifi.networks.ts';
import { BusError, type NetworkManagerBus, type Properties } from './busctl.ts';

const WIFI_DEVICE = 2;
const ACTIVATED = 100;
const WLAN_AVAILABLE = 1;
const PRIVACY = 0x1;
const KEY_PSK = 0x100;
const KEY_8021X = 0x200;
const KEY_SAE = 0x400;
const KEY_EAP_SUITE_B = 0x2000;
const ssidBytes = z.array(z.number().int().min(0).max(255)).min(1).max(32);
const addressData = z.array(
  z.record(z.string(), z.object({ type: z.string(), data: z.unknown() })),
);

export interface AccessPoint {
  path: string;
  ssid: number[];
  flags: [number, number, number];
  network: Network;
}

export interface ScanTarget {
  path: string;
  lastScan: number;
}

export interface Discovery {
  adapter: WifiState['adapter'];
  enabled: boolean;
  connection: WifiState['connection'];
  networks: Network[];
  target?: ScanTarget;
  canCheckConnectivity?: boolean;
  activePath?: string;
  activeUuid?: string;
  devicePath?: string;
  accessPoints?: Map<string, AccessPoint>;
}

function readValue(props: Properties, key: string, type: string): unknown {
  const item = props[key];
  return item?.type === type ? item.data : undefined;
}

function uint(props: Properties, key: string): number | undefined {
  const value = readValue(props, key, 'u');
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0xffffffff
    ? value
    : undefined;
}

function text(props: Properties, key: string, type: 's' | 'o'): string | undefined {
  const value = readValue(props, key, type);
  return typeof value === 'string' ? value : undefined;
}

function bool(props: Properties, key: string): boolean {
  const value = readValue(props, key, 'b');
  if (typeof value !== 'boolean') throw new BusError();
  return value;
}

function securityOf(props: Properties): Security {
  const flags = uint(props, 'Flags');
  const wpa = uint(props, 'WpaFlags');
  const rsn = uint(props, 'RsnFlags');
  if (flags === undefined || wpa === undefined || rsn === undefined) return 'unsupported';
  if ((wpa | rsn) & (KEY_8021X | KEY_EAP_SUITE_B)) return 'enterprise';
  if (rsn & KEY_SAE) return 'wpa3-personal';
  if (rsn & KEY_PSK) return 'wpa2-personal';
  return flags & PRIVACY || wpa || rsn ? 'unsupported' : 'open';
}

export function lastScanOf(wifi: Properties): number | undefined {
  const value = readValue(wifi, 'LastScan', 'x');
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= -1
    ? value
    : undefined;
}

function connectivityOf(device: Properties): Connectivity {
  const values = [uint(device, 'Ip4Connectivity'), uint(device, 'Ip6Connectivity')];
  if (values.includes(4)) return 'internet';
  if (values.includes(2)) return 'captive';
  if (values.includes(3)) return 'limited';
  // A disabled or inconclusive check does not imply a lack of internet access.
  return 'unknown';
}

async function optionalRead<T>(read: Promise<T>): Promise<T | undefined> {
  try {
    return await read;
  } catch (error) {
    if (error instanceof BusError && error.reason === 'missing') return undefined;
    throw error;
  }
}

async function findIp(bus: NetworkManagerBus, device: Properties, signal: AbortSignal) {
  for (const version of [4, 6] as const) {
    const object = text(device, `Ip${version}Config`, 'o');
    if (!object || object === '/') continue;
    const config = await optionalRead(bus.ipConfig(object, version, signal));
    if (!config) continue;
    const parsed = addressData.safeParse(readValue(config, 'AddressData', 'aa{sv}'));
    const address =
      parsed.success &&
      parsed.data
        .map((entry) => text(entry, 'address', 's'))
        .find((value) => value && isIP(value) === version);
    if (address) return address;
  }
  return null;
}

export function createNetworkIdentity() {
  const identityKey = randomBytes(32);
  return function identify(ssid: number[], security: Security) {
    const bytes = Buffer.from(ssid);
    const id = createHmac('sha256', identityKey)
      .update(security + '\0')
      .update(bytes)
      .digest('base64url');
    // Keep UI control characters and bidi overrides out of displayed names.
    const name = bytes.toString('utf8').replace(/[\p{Cc}\u202A-\u202E\u2066-\u2069]/gu, '\ufffd');
    return { id, ssid: name, security };
  };
}

export function createDiscovery(
  bus: NetworkManagerBus,
  identify: ReturnType<typeof createNetworkIdentity>,
  observeProfile = false,
) {
  function networkOf(path: string, props: Properties): AccessPoint | undefined {
    const ssid = ssidBytes.safeParse(readValue(props, 'Ssid', 'ay'));
    const strength = readValue(props, 'Strength', 'y');
    if (
      !ssid.success ||
      typeof strength !== 'number' ||
      !Number.isInteger(strength) ||
      ssid.data.every((byte) => byte === 0)
    )
      return undefined;

    return {
      path,
      ssid: ssid.data,
      flags: [
        uint(props, 'Flags') ?? -1,
        uint(props, 'WpaFlags') ?? -1,
        uint(props, 'RsnFlags') ?? -1,
      ],
      network: {
        ...identify(ssid.data, securityOf(props)),
        signal: Math.max(0, Math.min(100, strength)),
      },
    };
  }

  return async function discover(signal: AbortSignal): Promise<Discovery> {
    const [manager, devicePaths] = await Promise.all([bus.manager(signal), bus.devices(signal)]);
    const hardwareEnabled = bool(manager, 'WirelessHardwareEnabled');
    const radioEnabled = bool(manager, 'WirelessEnabled');
    const candidates = [];
    for (const path of [...new Set(devicePaths)].sort()) {
      const props = await optionalRead(bus.device(path, signal));
      if (props && uint(props, 'DeviceType') === WIFI_DEVICE) candidates.push({ path, props });
    }
    const selected =
      candidates.find(({ props }) => uint(props, 'State') === ACTIVATED) ??
      candidates.find(({ props }) => readValue(props, 'Managed', 'b') === true) ??
      candidates[0];
    const visibleHardware = selected || (uint(manager, 'RadioFlags') ?? 0) & WLAN_AVAILABLE;
    if (!visibleHardware)
      return { adapter: 'missing', enabled: false, connection: null, networks: [] };
    if (!hardwareEnabled)
      return { adapter: 'blocked', enabled: false, connection: null, networks: [] };
    if (!radioEnabled || !selected)
      return { adapter: 'available', enabled: false, connection: null, networks: [] };

    const canCheckConnectivity =
      readValue(manager, 'ConnectivityCheckAvailable', 'b') === true &&
      readValue(manager, 'ConnectivityCheckEnabled', 'b') === true;
    const wifi = await optionalRead(bus.wifi(selected.path, signal));
    if (!wifi) return { adapter: 'missing', enabled: false, connection: null, networks: [] };
    const seen = new Map<string, AccessPoint>();
    const accessPoints = z.array(z.string()).safeParse(readValue(wifi, 'AccessPoints', 'ao'));
    const active = text(wifi, 'ActiveAccessPoint', 'o');
    const connected =
      active && active !== '/' && uint(selected.props, 'State') === ACTIVATED ? active : undefined;
    const paths = accessPoints.success ? accessPoints.data.slice(0, 256) : [];
    if (!accessPoints.success) throw new BusError();
    if (connected && !paths.includes(connected)) paths.unshift(connected);
    let activeNetwork: Network | undefined;
    const uniquePaths = [...new Set(paths)];
    // Bound child-process concurrency even when many access points share one SSID.
    for (let i = 0; i < uniquePaths.length; i += 8) {
      await Promise.all(
        uniquePaths.slice(i, i + 8).map(async (path) => {
          const ap = await optionalRead(bus.accessPoint(path, signal));
          const entry = ap && networkOf(path, ap);
          if (!entry) return;
          const { network } = entry;
          const previous = seen.get(network.id);
          if (
            !previous ||
            previous.network.signal < network.signal ||
            (previous.network.signal === network.signal && path < previous.path)
          ) {
            seen.set(network.id, entry);
          }
          if (path === connected) activeNetwork = network;
        }),
      );
    }
    const mac = text(selected.props, 'HwAddress', 's') ?? text(wifi, 'HwAddress', 's');
    const lastScan = lastScanOf(wifi);
    const activePath = connected ? text(selected.props, 'ActiveConnection', 'o') : undefined;
    const activeProps =
      observeProfile && activePath && activePath !== '/'
        ? await optionalRead(bus.active(activePath, signal))
        : undefined;
    return {
      adapter: 'available',
      enabled: true,
      networks: sortNetworks([...seen.values()].map(({ network }) => network)),
      accessPoints: seen,
      canCheckConnectivity,
      activePath,
      activeUuid: activeProps ? text(activeProps, 'Uuid', 's') : undefined,
      devicePath: selected.path,
      connection: activeNetwork
        ? {
            network: activeNetwork,
            profileId: null,
            connectivity: canCheckConnectivity ? connectivityOf(selected.props) : 'unknown',
            ipAddress: await findIp(bus, selected.props, signal),
            macAddress: mac && /^(?:[\da-f]{2}:){5}[\da-f]{2}$/i.test(mac) ? mac : null,
          }
        : null,
      target:
        lastScan !== undefined && readValue(selected.props, 'Managed', 'b') === true
          ? { path: selected.path, lastScan }
          : undefined,
    };
  };
}
