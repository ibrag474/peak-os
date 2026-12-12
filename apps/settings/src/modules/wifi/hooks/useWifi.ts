import { useCallback, useEffect, useRef, useState } from 'react';
import { wifiEvent, type WifiState } from '@peak-os/contracts';
import { wifiApi } from '../../../services/wifi-api';

type Status = 'loading' | 'online' | 'unavailable';

export function useWifi() {
  const [state, setState] = useState<WifiState>();
  const [status, setStatus] = useState<Status>('loading');
  const restart = useRef<() => void>(() => {});
  const refresh = useRef<() => void>(() => {});

  useEffect(() => {
    let disposed = false;
    let pending = false;
    let dirty = false;
    let stream: EventSource | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let snapshot: WifiState | undefined;

    function poll() {
      if (disposed) return;
      clearTimeout(timer);
      timer = setTimeout(sync, 1500);
    }

    function connectStream() {
      if (stream) return;
      const next = new EventSource(wifiApi.eventsUrl);
      stream = next;
      next.onopen = sync;
      next.onerror = () => {
        next.close();
        stream = undefined;
        poll();
      };
      next.addEventListener('wifi-state', (message: MessageEvent<string>) => {
        try {
          const event = wifiEvent.parse(JSON.parse(message.data));
          if (snapshot?.instanceId !== event.instanceId || snapshot.revision < event.revision)
            sync();
        } catch {
          sync();
        }
      });
    }

    async function read() {
      if (disposed) return;
      if (pending) {
        dirty = true;
        return;
      }
      pending = true;
      do {
        dirty = false;
        try {
          const next = await wifiApi.state();
          if (disposed) return;
          if (
            !snapshot ||
            snapshot.instanceId !== next.instanceId ||
            next.revision >= snapshot.revision
          ) {
            snapshot = next;
            setState(next);
          }
          setStatus('online');
          connectStream();
          if (stream?.readyState !== EventSource.OPEN) poll();
        } catch {
          if (disposed) return;
          setStatus('unavailable');
          stream?.close();
          stream = undefined;
          poll();
        }
      } while (dirty);
      pending = false;
    }

    function sync() {
      void read();
    }

    refresh.current = sync;
    restart.current = () => {
      clearTimeout(timer);
      stream?.close();
      stream = undefined;
      sync();
    };
    sync();

    return () => {
      disposed = true;
      clearTimeout(timer);
      stream?.close();
    };
  }, []);

  const retry = useCallback(() => restart.current(), []);
  const update = useCallback(() => refresh.current(), []);
  return { state, status, retry, update };
}
