import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && args[0] !== '--connect')) {
  console.error('Usage: npm run dev:system -- [--connect]');
  process.exit(1);
}
const mode = args[0] === '--connect' ? 'system-connect' : 'system';
const server = spawn(process.execPath, ['services/peakd/dist/server.js'], {
  cwd: fileURLToPath(new URL('..', import.meta.url)),
  env: { ...process.env, PEAK_MODE: mode, PEAK_WIFI_PROVIDER: 'network-manager' },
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
