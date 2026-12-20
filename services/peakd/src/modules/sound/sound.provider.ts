import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { soundState, type SoundState } from '@peak-os/contracts';
import { ApiError } from '../../errors.ts';

const execute = promisify(execFile);
const getVolume = 'exec /usr/bin/wpctl get-volume @DEFAULT_AUDIO_SINK@';
const setVolume = 'exec /usr/bin/wpctl set-volume @DEFAULT_AUDIO_SINK@ "${1}%" --limit 1.0';
const setMute = 'exec /usr/bin/wpctl set-mute @DEFAULT_AUDIO_SINK@ "$1"';
type WriteFailure = 'VOLUME_CHANGE_FAILED' | 'MUTE_CHANGE_FAILED';

export function parseVolume(output: string): SoundState | undefined {
  const match = /^Volume: (\d+(?:\.\d+)?)( \[MUTED\])?$/.exec(output.trim());
  if (!match) return;
  const parsed = soundState.safeParse({
    volumePercent: Math.round(Number(match[1]) * 100),
    muted: Boolean(match[2]),
  });
  return parsed.data;
}

async function wpctl(command: string, ...args: string[]) {
  const { stdout } = await execute('/bin/bash', ['-p', '-c', command, '--', ...args], {
    env: { ...process.env, LC_ALL: 'C', BASH_ENV: '' },
    encoding: 'utf8',
    timeout: 1500,
    killSignal: 'SIGKILL',
    maxBuffer: 4096,
  });
  return stdout;
}

export function createSoundProvider(warn: (message: string) => void) {
  let writes = Promise.resolve();
  let queued = 0;
  let diagnostic: string | undefined;

  function report(message: string) {
    if (diagnostic !== message) warn(message);
    diagnostic = message;
  }

  async function read(writeFailure?: WriteFailure): Promise<SoundState> {
    let output: string;
    try {
      output = await wpctl(getVolume);
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? error.code : undefined;
      if (code === 'ENOENT' || code === 126 || code === 127) {
        report('Sound could not run /usr/bin/wpctl through Bash.');
      }
      throw new ApiError('AUDIO_UNAVAILABLE', 503);
    }
    const state = parseVolume(output);
    if (!state) {
      report('wpctl did not report a usable output volume.');
      if (writeFailure && output.trim()) throw new ApiError(writeFailure, 502);
      throw new ApiError('AUDIO_UNAVAILABLE', 503);
    }
    diagnostic = undefined;
    return state;
  }

  async function write(
    command: string,
    value: string,
    failure: WriteFailure,
    confirm?: (state: SoundState) => boolean,
  ): Promise<SoundState> {
    // Keep at most one waiting write behind the active command and its readback.
    if (queued >= 2) throw new ApiError(failure, 502);
    queued++;
    const result = writes.then(async () => {
      try {
        await wpctl(command, value);
      } catch {
        // A fresh read distinguishes a missing output from a rejected write.
        await read();
        throw new ApiError(failure, 502);
      }
      const state = await read(failure);
      if (confirm && !confirm(state)) throw new ApiError(failure, 502);
      return state;
    });
    writes = result.then(
      () => undefined,
      () => undefined,
    );
    try {
      return await result;
    } finally {
      queued--;
    }
  }

  return {
    read,
    writeVolume: (percent: number) => write(setVolume, String(percent), 'VOLUME_CHANGE_FAILED'),
    writeMute: (muted: boolean) =>
      write(setMute, muted ? '1' : '0', 'MUTE_CHANGE_FAILED', (state) => state.muted === muted),
  };
}
