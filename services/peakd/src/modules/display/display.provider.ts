import type {
  BrightnessRequest,
  DisplayBacklight,
  DisplayModeRequest,
  DisplayOutput,
} from '@peak-os/contracts';

export interface DisplayProvider {
  outputs(): Promise<DisplayOutput[]>;
  backlights(): Promise<DisplayBacklight[]>;
  setBrightness(change: BrightnessRequest): Promise<void>;
  setMode(change: DisplayModeRequest): Promise<void>;
}
