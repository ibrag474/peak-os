import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { DesktopSession } from './local-session.ts';

const execute = promisify(execFile);

export async function desktopSession(): Promise<DesktopSession> {
  if (process.platform !== 'linux') throw new Error('The Peak desktop requires Linux.');

  async function isActive() {
    try {
      const { stdout } = await execute(
        '/usr/bin/loginctl',
        [
          'show-session',
          'self',
          '--property=Active',
          '--property=Remote',
          '--property=User',
          '--property=Seat',
        ],
        { timeout: 2000, maxBuffer: 4096 },
      );
      const options = new URLSearchParams(stdout.trim().replaceAll('\n', '&'));
      return (
        options.get('Active') === 'yes' &&
        options.get('Remote') === 'no' &&
        options.get('User') === String(process.getuid?.()) &&
        Boolean(options.get('Seat'))
      );
    } catch {
      return false;
    }
  }

  if (!(await isActive())) throw new Error('The Peak desktop requires an active local login.');
  const secret = await readBootstrap();
  return { secret, isActive };
}

async function readBootstrap() {
  let secret = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    secret += chunk;
    if (secret.length > 44) throw new Error('Invalid desktop session credential.');
  }
  if (!/^[\w-]{43}\n?$/.test(secret)) throw new Error('Invalid desktop session credential.');
  return secret.trim();
}
