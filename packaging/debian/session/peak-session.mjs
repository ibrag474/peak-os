import { execFile, spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const node = '/usr/lib/peak-node-runtime/bin/node';
const desktop = '/usr/lib/peak-desktop-environment/firefox';
const settings = 'http://127.0.0.1:3800/';
const { XDG_RUNTIME_DIR, XDG_DATA_HOME } = process.env;
const execute = promisify(execFile);

if (!XDG_RUNTIME_DIR || process.getuid() === 0) {
  throw new Error('Start Peak Desktop Environment from a local user login.');
}

const profile = join(
  XDG_DATA_HOME || join(homedir(), '.local', 'share'),
  'peak-desktop-environment',
);
await mkdir(profile, { recursive: true, mode: 0o700 });
const runtime = await mkdtemp(join(XDG_RUNTIME_DIR, 'peak-desktop-'));
const children = [];
const controller = new AbortController();
let terminalSupervisor;
const stop = () => controller.abort();
process.once('SIGINT', stop);
process.once('SIGTERM', stop);

function run(command, args, options) {
  const child = spawn(command, args, options);
  const exited = new Promise((resolve) => {
    child.once('error', () => resolve(1));
    child.once('exit', (code) => resolve(code ?? 1));
  });
  const entry = { child, exited };
  children.push(entry);
  void exited.then(() => {
    const index = children.indexOf(entry);
    if (index >= 0) children.splice(index, 1);
  });
  return entry;
}

async function waitForSettings(daemon) {
  const ready = await Promise.race([
    new Promise((resolve) =>
      daemon.child.once('message', (message) => resolve(message === 'ready')),
    ),
    daemon.exited.then(() => false),
    delay(60_000, false, { ref: false }),
  ]);
  if (!ready || controller.signal.aborted) throw new Error('Peak Settings could not start.');
}

async function superviseTerminal(socket, scope) {
  while (!controller.signal.aborted) {
    const terminal = run(node, ['/usr/lib/peak-os/services/terminal/dist/server.js'], {
      env: { ...process.env, PEAK_TERMINAL_SOCKET: socket, PEAK_TERMINAL_SCOPE: scope },
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    });
    await terminal.exited;
    const units = `${scope}-*.scope`;
    try {
      await execute('/usr/bin/systemctl', ['--user', 'stop', units], { timeout: 2000 });
    } catch {
      await execute('/usr/bin/systemctl', ['--user', 'kill', '--signal=KILL', units], {
        timeout: 1000,
      }).catch(() => undefined);
    }
    await rm(socket, { force: true });
    if (controller.signal.aborted) break;
    console.error('Peak Terminal backend exited. Restarting it.');
    await delay(1000, undefined, { signal: controller.signal }).catch(() => undefined);
  }
}

try {
  const secret = randomBytes(32).toString('base64url');
  const tokenFile = join(runtime, 'settings-auth');
  const socketFile = join(runtime, 'wayland-display');
  const terminalSocket = join(runtime, 'terminal.sock');
  const terminalFile = join(runtime, 'terminal-auth');
  const terminalGatewayFile = join(runtime, 'terminal-gateway-auth');
  const terminalKey = randomBytes(32).toString('base64url');
  await writeFile(tokenFile, secret, { mode: 0o600, flag: 'wx' });
  await Promise.all([
    writeFile(terminalFile, terminalKey, { mode: 0o600, flag: 'wx' }),
    writeFile(terminalGatewayFile, terminalKey, { mode: 0o600, flag: 'wx' }),
  ]);
  terminalSupervisor = superviseTerminal(
    terminalSocket,
    'peak-terminal-' + randomBytes(8).toString('hex'),
  );
  void terminalSupervisor.catch(() => console.error('Peak Terminal supervision failed.'));
  const daemon = run(node, ['/usr/lib/peak-os/services/peakd/dist/server.js'], {
    env: {
      ...process.env,
      PEAK_MODE: 'desktop',
      PEAK_WIFI_PROVIDER: 'network-manager',
      PEAK_WAYLAND_SOCKET_FILE: socketFile,
      PEAK_TERMINAL_SOCKET: terminalSocket,
      PEAK_TERMINAL_GATEWAY_FILE: terminalGatewayFile,
    },
    stdio: ['pipe', 'inherit', 'inherit', 'ipc'],
  });
  daemon.child.stdin.on('error', () => stop());
  daemon.child.stdin.end(secret);
  await waitForSettings(daemon);
  const virtual = spawnSync('/usr/bin/systemd-detect-virt', ['--quiet', '--vm']).status === 0;
  const cage = run(
    '/usr/bin/cage',
    [
      '-s',
      '--',
      '/usr/lib/peak-session/peak-cage-client',
      socketFile,
      desktop,
      '--no-remote',
      '--profile',
      profile,
      '--kiosk',
      settings,
    ],
    {
      env: {
        ...process.env,
        ...(virtual ? { WLR_RENDERER: 'pixman' } : {}),
        MOZ_ENABLE_WAYLAND: '1',
        PEAK_DESKTOP_SESSION_FILE: tokenFile,
        PEAK_TERMINAL_SESSION_FILE: terminalFile,
      },
      stdio: 'inherit',
    },
  );
  process.exitCode = await Promise.race([
    cage.exited,
    daemon.exited.then(() => 1),
    new Promise((resolve) =>
      controller.signal.addEventListener('abort', () => resolve(0), { once: true }),
    ),
  ]);
} catch (error) {
  if (!controller.signal.aborted) {
    console.error(error.message);
    process.exitCode = 1;
  }
} finally {
  stop();
  const running = [...children].reverse();
  for (const { child } of running) child.kill();
  const timeout = setTimeout(() => {
    for (const { child } of running) child.kill('SIGKILL');
  }, 4500);
  await Promise.all(running.map(({ exited }) => exited));
  clearTimeout(timeout);
  await terminalSupervisor?.catch(() => undefined);
  await rm(runtime, { recursive: true, force: true });
}
