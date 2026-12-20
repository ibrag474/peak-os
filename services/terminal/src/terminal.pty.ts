import { execFile } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { userInfo } from 'node:os';
import { isAbsolute } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import type { TerminalOpen } from '@peak-os/contracts';
import { spawn, type IPty } from 'node-pty';

const execute = promisify(execFile);

export interface TerminalPty {
  pty: IPty;
  ready: Promise<boolean>;
  stop: () => Promise<void>;
}

export function scopedPty(size: TerminalOpen, prefix: string, signal: AbortSignal): TerminalPty {
  const { homedir, shell, username } = userInfo();
  if (!shell || !isAbsolute(shell) || shell === '/usr/sbin/nologin' || shell === '/bin/false') {
    throw new Error('The active user does not have a supported shell.');
  }
  accessSync(shell, constants.X_OK);
  const scope = `${prefix}-${randomUUID()}.scope`;
  const env = {
    HOME: homedir,
    USER: username,
    LOGNAME: username,
    SHELL: shell,
    PATH: '/usr/local/bin:/usr/bin:/bin',
    LANG: process.env.LANG || 'C.UTF-8',
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
    DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS,
  };
  const pty = spawn(
    '/usr/bin/systemd-run',
    ['--user', '--scope', '--quiet', '--unit', scope, '--', shell],
    {
      name: env.TERM,
      encoding: null,
      cols: size.cols,
      rows: size.rows,
      cwd: homedir,
      env,
    },
  );
  let exited = false;
  const exit = new Promise<void>((resolve) => {
    pty.onExit(() => {
      exited = true;
      resolve();
    });
  });

  async function waitForScope() {
    const deadline = Date.now() + 4000;
    while (!exited && !signal.aborted && Date.now() < deadline) {
      const { stdout } = await execute(
        '/usr/bin/systemctl',
        ['--user', 'show', '--property=ActiveState', '--value', scope],
        { timeout: 1000, signal },
      ).catch(() => ({ stdout: '' }));
      if (stdout.trim() === 'active') return true;
      await delay(50, undefined, { signal }).catch(() => undefined);
    }
    return false;
  }

  async function stop() {
    if (!exited) {
      try {
        pty.kill('SIGKILL');
      } catch {
        // The PTY may already have exited.
      }
      await Promise.race([exit, delay(250, undefined, { ref: false })]);
    }
    try {
      await execute('/usr/bin/systemctl', ['--user', 'stop', scope], { timeout: 2000 });
    } catch {
      await execute('/usr/bin/systemctl', ['--user', 'kill', '--signal=KILL', scope], {
        timeout: 1000,
      }).catch(() => undefined);
    }
  }

  return { pty, ready: waitForScope(), stop };
}
