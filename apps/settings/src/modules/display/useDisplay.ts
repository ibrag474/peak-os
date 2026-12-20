import { useCallback, useEffect, useRef, useState } from 'react';
import { errorMessages, type BrightnessRequest, type DisplayState } from '@peak-os/contracts';
import { displayApi } from '../../services/display-api';
import { SettingsApiError } from '../../services/settings-api';

export function useDisplay(active: boolean, detailOpen: boolean) {
  const panel = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<DisplayState>();
  const [readError, setReadError] = useState<string>();
  const [writeError, setWriteError] = useState<string>();
  const [brightnessDraft, setBrightnessDraft] = useState<BrightnessRequest>();
  const [modeBusy, setModeBusy] = useState(false);
  const queued = useRef<BrightnessRequest | undefined>(undefined);
  const timer = useRef<number | undefined>(undefined);
  const writing = useRef(false);
  const reading = useRef(false);
  const revision = useRef(0);

  const refresh = useCallback(async () => {
    if (reading.current || writing.current || queued.current) return;
    reading.current = true;
    const startedAt = revision.current;
    try {
      const current = await displayApi.state();
      if (revision.current !== startedAt) return;
      setState(current);
      setReadError(undefined);
    } catch (error) {
      if (revision.current === startedAt)
        setReadError(
          error instanceof SettingsApiError ? error.message : errorMessages.INTERNAL_ERROR,
        );
    } finally {
      reading.current = false;
    }
  }, []);

  useEffect(() => {
    if (!active) return;
    function refreshVisible() {
      if (!document.hidden && panel.current?.getClientRects().length) void refresh();
    }
    refreshVisible();
    const interval = window.setInterval(refreshVisible, 1500);
    document.addEventListener('visibilitychange', refreshVisible);
    window.addEventListener('resize', refreshVisible);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', refreshVisible);
      window.removeEventListener('resize', refreshVisible);
    };
  }, [active, detailOpen, refresh]);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  async function write(run: () => Promise<void>, fallback: string) {
    if (writing.current) return;
    writing.current = true;
    revision.current++;
    setWriteError(undefined);
    let failed = false;
    try {
      await run();
      setReadError(undefined);
    } catch (error) {
      setWriteError(error instanceof SettingsApiError ? error.message : fallback);
      failed = true;
    } finally {
      writing.current = false;
      if (failed) void refresh();
    }
  }

  function changeBrightness(change: BrightnessRequest) {
    queued.current = change;
    setBrightnessDraft(change);
    if (writing.current) return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      void write(async () => {
        try {
          while (queued.current) {
            const next = queued.current;
            queued.current = undefined;
            setState(await displayApi.setBrightness(next));
          }
        } finally {
          queued.current = undefined;
          setBrightnessDraft(undefined);
        }
      }, errorMessages.BRIGHTNESS_CHANGE_FAILED);
    }, 120);
  }

  async function changeMode(run: () => Promise<DisplayState>) {
    if (writing.current || queued.current) return;
    setModeBusy(true);
    try {
      await write(async () => setState(await run()), errorMessages.MODE_CHANGE_FAILED);
    } finally {
      setModeBusy(false);
    }
  }

  return {
    panel,
    state,
    readError,
    writeError,
    brightnessDraft,
    modeBusy,
    refresh,
    changeBrightness,
    changeMode,
  };
}
