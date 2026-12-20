import { useCallback, useEffect, useRef, useState } from 'react';
import type { SoundState } from '@peak-os/contracts';
import { soundApi } from '../../services/sound-api';

type Status = { phase: 'loading' | 'unavailable' } | { phase: 'ready'; state: SoundState };
type Change = { volumePercent: number } | { muted: boolean };

function sendChange(change: Change) {
  return 'muted' in change
    ? soundApi.setMuted(change.muted)
    : soundApi.setVolume(change.volumePercent);
}

async function readSound(): Promise<Status> {
  try {
    return { phase: 'ready', state: await soundApi.state() };
  } catch {
    return { phase: 'unavailable' };
  }
}

export function useSound(active: boolean, detailOpen: boolean) {
  const [status, setStatus] = useState<Status>({ phase: 'loading' });
  const [draft, setDraft] = useState<Partial<SoundState>>({});
  const [writeError, setWriteError] = useState<string>();
  const panel = useRef<HTMLDivElement>(null);
  const pending = useRef<Change[]>([]);
  const timer = useRef<number | undefined>(undefined);
  const revision = useRef(0);
  const reading = useRef(false);
  const writing = useRef(false);

  const refresh = useCallback(async () => {
    if (reading.current || writing.current || pending.current.length) return;
    reading.current = true;
    const startedAt = revision.current;
    const result = await readSound();
    if (revision.current === startedAt) setStatus(result);
    reading.current = false;
  }, []);

  useEffect(() => {
    if (!active) return;
    function refreshVisible() {
      if (!document.hidden && panel.current?.getClientRects().length) void refresh();
    }
    refreshVisible();
    const interval = window.setInterval(refreshVisible, 2000);
    document.addEventListener('visibilitychange', refreshVisible);
    window.addEventListener('resize', refreshVisible);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', refreshVisible);
      window.removeEventListener('resize', refreshVisible);
    };
  }, [active, detailOpen, refresh]);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  async function sendPending() {
    writing.current = true;
    let change = pending.current.shift();
    try {
      while (change) {
        const state = await sendChange(change);
        setStatus({ phase: 'ready', state });
        change = pending.current.shift();
      }
    } catch {
      const otherChangePending = pending.current.length > 0;
      pending.current = [];
      setDraft({});
      if (otherChangePending) setWriteError('Could not confirm the sound changes.');
      else if (change && 'muted' in change) setWriteError('Could not confirm the mute change.');
      else setWriteError('Could not confirm the volume change.');
      setStatus({ phase: 'loading' });
      setStatus(await readSound());
    } finally {
      setDraft({});
      writing.current = false;
    }
  }

  function changeSound(change: Change) {
    revision.current++;
    const isMute = 'muted' in change;
    pending.current = pending.current.filter((entry) => 'muted' in entry !== isMute);
    pending.current.push(change);
    setDraft((current) => ({ ...current, ...change }));
    setWriteError(undefined);
    if (writing.current) return;
    window.clearTimeout(timer.current);
    if (isMute) void sendPending();
    else timer.current = window.setTimeout(() => void sendPending(), 120);
  }

  return { panel, status, draft, writeError, refresh, changeSound };
}
