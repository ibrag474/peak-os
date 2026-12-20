import {
  DISPLAY_API,
  displayState,
  type BrightnessRequest,
  type DisplayModeRequest,
} from '@peak-os/contracts';
import { request, withSettingsSession } from './settings-api';

export const displayApi = {
  state: () => withSettingsSession(() => request(DISPLAY_API + '/state', displayState)),
  setBrightness: (change: BrightnessRequest) =>
    withSettingsSession(() => request(DISPLAY_API + '/brightness', displayState, 'PUT', change)),
  preview: (change: DisplayModeRequest) =>
    withSettingsSession(() => request(DISPLAY_API + '/resolution', displayState, 'POST', change)),
  finish: (id: string, action: 'keep' | 'revert') =>
    withSettingsSession(() =>
      request(DISPLAY_API + '/resolution/' + id + '/' + action, displayState, 'POST', {}),
    ),
};
