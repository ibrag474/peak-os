import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, readFile, readdir } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import {
  displayBacklight,
  displayMode,
  displayOutput,
  type DisplayOutput,
} from '@peak-os/contracts';
import { ApiError } from '../../errors.ts';
import type { DisplayProvider } from './display.provider.ts';

const execute = promisify(execFile);
const backlightDirectory = '/sys/class/backlight';
const deviceId = /^[A-Za-z0-9_][A-Za-z0-9_.:-]{0,127}$/;
const modeLine =
  /^(\d+)x(\d+) px(?:, (\d+(?:\.\d+)?) Hz)?(?: \((preferred(?:, current)?|current)\))?$/;

export function parseOutputs(stdout: string): DisplayOutput[] {
  const outputs: DisplayOutput[] = [];
  let output: DisplayOutput | undefined;
  let enabled = false;

  function addOutput() {
    if (enabled && output) outputs.push(displayOutput.parse(output));
  }

  for (const line of stdout.split('\n')) {
    if (!line.trim()) continue;
    if (!/^\s/.test(line)) {
      addOutput();
      const header = /^(\S+)(?: "(.*)")?$/.exec(line);
      if (!header || !deviceId.test(header[1]!)) throw new Error('Invalid display output name.');
      output = {
        id: header[1]!,
        description: (header[2] ?? '').slice(0, 256),
        currentModeId: null,
        modes: [],
      };
      enabled = false;
      continue;
    }
    const field = line.trim();
    if (field === 'Enabled: yes') enabled = true;
    const match = modeLine.exec(field);
    if (!output || !match) continue;
    const width = Number(match[1]);
    const height = Number(match[2]);
    const refreshMilliHz = Math.round(Number(match[3] ?? 0) * 1000);
    const flags = match[4] ?? '';
    const size = width + 'x' + height;
    const id = refreshMilliHz ? size + '@' + (refreshMilliHz / 1000).toFixed(3) + 'Hz' : size;
    const preferred = flags.includes('preferred');
    const existing = output.modes.find((mode) => mode.id === id);
    if (existing) existing.preferred ||= preferred;
    else output.modes.push(displayMode.parse({ id, width, height, refreshMilliHz, preferred }));
    if (flags.includes('current')) output.currentModeId = id;
  }
  addOutput();
  return outputs;
}

export function parseBacklights(stdout: string) {
  return stdout.split('\n').flatMap((line) => {
    const [id, deviceClass, raw, percent, max, extra] = line.trim().split(',');
    if (
      !id ||
      !deviceId.test(id) ||
      deviceClass !== 'backlight' ||
      !raw ||
      !/^\d+$/.test(raw) ||
      !max ||
      !/^\d+$/.test(max) ||
      !percent ||
      !/^\d+%$/.test(percent) ||
      extra !== undefined
    )
      return [];
    const level = Number(raw);
    const maximum = Number(max);
    if (!Number.isSafeInteger(maximum) || maximum < 1 || level > maximum) return [];
    return [{ id, level, maximum }];
  });
}

async function command(path: string, args: string[], env: NodeJS.ProcessEnv = {}) {
  const { stdout } = await execute(path, args, {
    env: { ...env, LC_ALL: 'C' },
    encoding: 'utf8',
    timeout: 1500,
    killSignal: 'SIGKILL',
    maxBuffer: 128 * 1024,
  });
  return stdout;
}

export function createLinuxDisplayProvider({
  runtimeDir,
  waylandDisplay,
  cageSocketFile,
}: {
  runtimeDir?: string;
  waylandDisplay?: string;
  cageSocketFile?: string;
}): DisplayProvider {
  async function randr(args: string[]) {
    let display = waylandDisplay;
    if (cageSocketFile) {
      display = (await readFile(cageSocketFile, 'utf8')).trim();
      if (!/^wayland-\d+$/.test(display)) throw new Error('Invalid Cage display socket name.');
    }
    if (!display || (!runtimeDir && !isAbsolute(display)))
      throw new Error('Wayland display is unavailable.');
    return command('/usr/bin/wlr-randr', args, {
      WAYLAND_DISPLAY: display,
      XDG_RUNTIME_DIR: runtimeDir,
    });
  }

  async function backlightDevices() {
    try {
      return parseBacklights(
        await command('/usr/bin/brightnessctl', ['-c', 'backlight', '-m', '-l']),
      );
    } catch (error) {
      // brightnessctl exits with an error when the requested device class is empty.
      if (!(error instanceof Error) || !('code' in error) || error.code !== 1) throw error;
      const entries = await readdir(backlightDirectory).catch((cause: NodeJS.ErrnoException) => {
        if (cause.code === 'ENOENT') return [];
        throw cause;
      });
      if (entries.length === 0) return [];
      throw error;
    }
  }

  async function canWrite(id: string) {
    return access(join(backlightDirectory, id, 'brightness'), constants.W_OK).then(
      () => true,
      () => false,
    );
  }

  return {
    async outputs() {
      return parseOutputs(await randr([]));
    },
    async backlights() {
      return Promise.all(
        (await backlightDevices()).map(async ({ id, level, maximum }) =>
          displayBacklight.parse({
            id,
            brightnessPercent: level ? Math.max(1, Math.round((100 * level) / maximum)) : 0,
            writable: await canWrite(id),
          }),
        ),
      );
    },
    async setBrightness({ deviceId, brightnessPercent }) {
      const device = (await backlightDevices()).find(({ id }) => id === deviceId);
      if (!device) throw new ApiError('BACKLIGHT_UNAVAILABLE', 409);
      if (!(await canWrite(device.id))) throw new ApiError('BACKLIGHT_DENIED', 403);
      const level = Math.max(1, Math.round((device.maximum * brightnessPercent) / 100));
      const args = ['-c', 'backlight', '-d', device.id];
      await command('/usr/bin/brightnessctl', [...args, 'set', String(level)]);
      const actual = await command('/usr/bin/brightnessctl', [...args, 'get']);
      if (Number(actual.trim()) !== level) throw new ApiError('BRIGHTNESS_CHANGE_FAILED', 502);
    },
    async setMode({ outputId, modeId }) {
      await randr(['--output', outputId, '--mode', modeId]);
    },
  };
}
