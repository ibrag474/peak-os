import { SOUND_API, soundState } from '@peak-os/contracts';
import { request, withSettingsSession } from './settings-api';

export const soundApi = {
  state: () => withSettingsSession(() => request(SOUND_API + '/state', soundState)),
  setVolume: (volumePercent: number) =>
    withSettingsSession(() =>
      request(SOUND_API + '/volume', soundState, 'PUT', { volumePercent }, 9000),
    ),
  setMuted: (muted: boolean) =>
    withSettingsSession(() => request(SOUND_API + '/mute', soundState, 'PUT', { muted }, 9000)),
};
