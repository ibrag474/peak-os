import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const radio = args.indexOf('--radio');
if (radio >= 0) args.splice(radio, 1);
const modes = new Map([
  ['--connect', 'system-connect'],
  ['--profiles', 'system-profiles'],
]);
if (args.length > 1 || (args.length === 1 && !modes.has(args[0]))) {
  console.error('Usage: npm run dev:system -- [--connect | --profiles] [--radio]');
  process.exit(1);
}
const mode = modes.get(args[0]) ?? 'system';
const server = spawn(process.execPath, ['services/peakd/dist/server.js'], {
  cwd: fileURLToPath(new URL('..', import.meta.url)),
  env: {
    ...process.env,
    PEAK_MODE: mode,
    PEAK_WIFI_RADIO: radio >= 0 ? '1' : '0',
    PEAK_WIFI_PROVIDER: 'network-manager',
  },
  stdio: 'inherit',
});
server.on('error', (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
server.on('exit', (code) => {
  process.exitCode = code ?? 1;
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => server.kill(signal));
}
