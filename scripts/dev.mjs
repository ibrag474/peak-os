import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const children = [
  spawn(process.execPath, ['--conditions=development', '--watch', 'services/peakd/src/server.ts'], {
    cwd: root,
    env: { ...process.env, PEAK_MODE: 'development' },
    stdio: 'inherit',
  }),
  spawn(
    process.execPath,
    [fileURLToPath(new URL('../node_modules/vite/bin/vite.js', import.meta.url))],
    {
      cwd: fileURLToPath(new URL('../apps/settings', import.meta.url)),
      stdio: 'inherit',
    },
  ),
];

let stopping = false;
function shutdown(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of children) child.kill();
}

for (const child of children) {
  child.on('error', (error) => {
    console.error(error.message);
    shutdown(1);
  });
  child.on('exit', (code) => shutdown(code ?? 1));
}
process.on('SIGINT', () => shutdown(130));
process.on('SIGTERM', () => shutdown(143));
