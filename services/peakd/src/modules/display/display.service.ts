import { randomUUID } from 'node:crypto';
import type { BrightnessRequest, DisplayModeRequest, DisplayState } from '@peak-os/contracts';
import { ApiError } from '../../errors.ts';
import type { DisplayProvider } from './display.provider.ts';

const previewMs = 15_000;

type Trial = {
  publicState: NonNullable<DisplayState['trial']>;
  deadline: number;
  previous: DisplayModeRequest;
  description: string;
};

export function createDisplayService(provider: DisplayProvider, warn: (message: string) => void) {
  let trial: Trial | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let modeWork: Promise<void> | undefined;
  let writingBrightness = false;
  let rollbackFailed = false;
  const reported = new Set<string>();

  async function read<T>(label: string, fetch: () => Promise<T>): Promise<T | null> {
    try {
      const result = await fetch();
      reported.delete(label);
      return result;
    } catch {
      if (!reported.has(label)) warn('Could not read ' + label + '.');
      reported.add(label);
      return null;
    }
  }

  async function state(): Promise<DisplayState> {
    const [backlights, outputs] = await Promise.all([
      read('screen backlights', provider.backlights),
      read('display modes', provider.outputs),
    ]);
    return { backlights, outputs, trial: trial?.publicState ?? null, rollbackFailed };
  }

  async function setBrightness(change: BrightnessRequest) {
    if (writingBrightness) throw new ApiError('DISPLAY_BUSY', 409);
    writingBrightness = true;
    try {
      await provider.setBrightness(change);
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError('BRIGHTNESS_CHANGE_FAILED', 502);
    } finally {
      writingBrightness = false;
    }
  }

  function clearTrial() {
    clearTimeout(timer);
    timer = undefined;
    trial = undefined;
  }

  async function restore({ previous, description }: Pick<Trial, 'previous' | 'description'>) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const getOutput = async () =>
          (await provider.outputs()).find(
            (output) => output.id === previous.outputId && output.description === description,
          );
        const output = await getOutput();
        if (!output || output.currentModeId === previous.modeId) return;
        if (!output.modes.some((mode) => mode.id === previous.modeId)) break;
        await provider.setMode(previous);
        if ((await getOutput())?.currentModeId === previous.modeId) return;
      } catch {
        // A failed command may still have changed the mode. Check again before retrying.
      }
    }
    rollbackFailed = true;
    warn('Could not restore the previous display mode.');
    throw new ApiError('MODE_ROLLBACK_FAILED', 502);
  }

  async function revert() {
    if (!trial) return;
    try {
      await restore(trial);
    } finally {
      clearTrial();
    }
  }

  async function changeMode(run: () => Promise<void>) {
    if (modeWork) throw new ApiError('DISPLAY_BUSY', 409);
    modeWork = Promise.resolve().then(run);
    try {
      await modeWork;
    } finally {
      modeWork = undefined;
    }
  }

  function startPreview(change: DisplayModeRequest) {
    return changeMode(async () => {
      if (trial) throw new ApiError('DISPLAY_BUSY', 409);
      const outputs = await read('display modes', provider.outputs);
      if (!outputs) throw new ApiError('RESOLUTION_UNAVAILABLE', 503);
      const output = outputs.find(({ id }) => id === change.outputId);
      if (
        !output?.currentModeId ||
        !output.modes.some((mode) => mode.id === output.currentModeId) ||
        !output.modes.some((mode) => mode.id === change.modeId)
      )
        throw new ApiError('MODE_UNAVAILABLE', 409);
      if (output.currentModeId === change.modeId) return;

      rollbackFailed = false;
      const snapshot = {
        previous: { outputId: output.id, modeId: output.currentModeId },
        description: output.description,
      };
      try {
        await provider.setMode(change);
        const current = (await provider.outputs()).find(({ id }) => id === output.id);
        if (
          current?.description !== output.description ||
          current.currentModeId !== change.modeId
        ) {
          throw new ApiError('MODE_CHANGE_FAILED', 502);
        }
      } catch {
        await restore(snapshot);
        throw new ApiError('MODE_CHANGE_FAILED', 502);
      }

      trial = {
        ...snapshot,
        publicState: { id: randomUUID(), expiresAt: Date.now() + previewMs },
        deadline: performance.now() + previewMs,
      };
      timer = setTimeout(() => {
        void changeMode(revert).catch(() => undefined);
      }, previewMs);
    });
  }

  function finishPreview(id: string, keep: boolean) {
    return changeMode(async () => {
      if (trial?.publicState.id !== id) throw new ApiError('MODE_TRIAL_ENDED', 409);
      if (performance.now() >= trial.deadline) {
        await revert();
        throw new ApiError('MODE_TRIAL_ENDED', 409);
      }
      if (keep) clearTrial();
      else await revert();
    });
  }

  async function close() {
    await modeWork?.catch(() => undefined);
    clearTimeout(timer);
    await changeMode(revert).catch(() => undefined);
  }

  return { state, setBrightness, startPreview, finishPreview, close };
}
