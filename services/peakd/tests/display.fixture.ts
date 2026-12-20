import type { DisplayOutput } from '@peak-os/contracts';
import { ApiError } from '../src/errors.ts';
import type { DisplayProvider } from '../src/modules/display/display.provider.ts';

export function createMockDisplayProvider(): DisplayProvider {
  const output: DisplayOutput = {
    id: 'eDP-1',
    description: 'Built-in display',
    currentModeId: '1920x1080@60.000Hz',
    modes: [
      {
        id: '1920x1080@60.000Hz',
        width: 1920,
        height: 1080,
        refreshMilliHz: 60000,
        preferred: true,
      },
      {
        id: '1600x900@60.000Hz',
        width: 1600,
        height: 900,
        refreshMilliHz: 60000,
        preferred: false,
      },
      {
        id: '1280x720@60.000Hz',
        width: 1280,
        height: 720,
        refreshMilliHz: 60000,
        preferred: false,
      },
    ],
  };
  const backlight = { id: 'mock_backlight', brightnessPercent: 65, writable: true };

  return {
    outputs: async () => [structuredClone(output)],
    backlights: async () => [{ ...backlight }],
    async setBrightness({ deviceId, brightnessPercent }) {
      if (deviceId !== backlight.id) throw new ApiError('BACKLIGHT_UNAVAILABLE', 409);
      backlight.brightnessPercent = brightnessPercent;
    },
    async setMode({ outputId, modeId }) {
      if (outputId !== output.id || !output.modes.some((mode) => mode.id === modeId)) {
        throw new ApiError('MODE_UNAVAILABLE', 409);
      }
      output.currentModeId = modeId;
    },
  };
}
