import {
  TERMINAL_MAX_FRAME,
  TERMINAL_OUTPUT_WINDOW,
  terminalControl,
  type TerminalErrorCode,
  type TerminalEvent,
  type TerminalOpen,
} from '@peak-os/contracts';
import type { RawData, WebSocket } from 'ws';
import type { TerminalPty } from './terminal.pty.ts';

export function startTerminalSession(
  socket: WebSocket,
  spawnPty: (size: TerminalOpen, signal: AbortSignal) => TerminalPty,
) {
  return new Promise<void>((finished) => {
    const controller = new AbortController();
    const startup = setTimeout(() => close({ type: 'error', code: 'STREAM_TIMEOUT' }), 5000);
    const output: Buffer[] = [];
    let outputBytes = 0;
    let sent = 0;
    let acknowledged = 0;
    let active: TerminalPty | undefined;
    let ready = false;
    let paused = false;
    let ended = false;
    let closing = false;
    let exitEvent: TerminalEvent | undefined;
    let drain: ReturnType<typeof setTimeout> | undefined;
    const disposables: { dispose: () => void }[] = [];

    function close(event?: TerminalEvent) {
      if (closing) return;
      closing = true;
      controller.abort();
      clearTimeout(startup);
      clearTimeout(drain);
      for (const subscription of disposables) subscription.dispose();
      if (socket.readyState === socket.OPEN) {
        if (event) socket.send(JSON.stringify(event));
        socket.close();
        setTimeout(() => socket.terminate(), 1000).unref();
      }
      void Promise.resolve(active?.stop()).then(finished, finished);
    }

    function fail(code: TerminalErrorCode) {
      close({ type: 'error', code });
    }

    function flush() {
      if (!ready || closing || !active) return;
      while (output.length && sent - acknowledged < TERMINAL_OUTPUT_WINDOW) {
        const chunk = output[0]!;
        const available = TERMINAL_OUTPUT_WINDOW - (sent - acknowledged);
        const length = Math.min(chunk.byteLength, available, TERMINAL_MAX_FRAME);
        socket.send(chunk.subarray(0, length), { binary: true }, (error) => {
          if (error) close();
        });
        sent += length;
        outputBytes -= length;
        if (length === chunk.byteLength) output.shift();
        else output[0] = chunk.subarray(length);
      }
      if (ended) {
        if (!output.length) close(exitEvent);
        return;
      }
      if (!paused && sent - acknowledged >= TERMINAL_OUTPUT_WINDOW) {
        paused = true;
        active.pty.pause();
      } else if (paused && sent - acknowledged < TERMINAL_OUTPUT_WINDOW / 2) {
        paused = false;
        active.pty.resume();
      }
    }

    function open(size: TerminalOpen) {
      try {
        active = spawnPty(size, controller.signal);
      } catch {
        fail('START_FAILED');
        return;
      }
      disposables.push(
        active.pty.onData((data) => {
          if (closing || !active) return;
          const bytes = typeof data === 'string' ? Buffer.from(data) : (data as Buffer);
          if (!bytes.byteLength) return;
          output.push(bytes);
          outputBytes += bytes.byteLength;
          if (outputBytes > TERMINAL_OUTPUT_WINDOW * 2) {
            fail('STREAM_TIMEOUT');
            return;
          }
          if (!ready && outputBytes >= TERMINAL_OUTPUT_WINDOW && !paused) {
            paused = true;
            active.pty.pause();
          }
          flush();
        }),
        active.pty.onExit(({ exitCode, signal }) => {
          if (!ready) {
            fail('START_FAILED');
            return;
          }
          ended = true;
          exitEvent = {
            type: 'exit',
            code: signal ? null : exitCode,
            signal: signal || null,
          };
          drain = setTimeout(() => close(exitEvent), 1000);
          flush();
        }),
      );
      void active.ready
        .then((started) => {
          if (closing) return;
          if (!started) {
            fail('START_FAILED');
            return;
          }
          ready = true;
          clearTimeout(startup);
          socket.send(JSON.stringify({ type: 'ready' }));
          flush();
        })
        .catch(() => fail('START_FAILED'));
    }

    socket.on('close', () => close());
    socket.on('error', () => close());
    socket.on('message', (frame: RawData, binary) => {
      if (closing) return;
      const bytes = Array.isArray(frame)
        ? Buffer.concat(frame)
        : Buffer.isBuffer(frame)
          ? frame
          : Buffer.from(frame);
      try {
        if (binary) {
          if (!ready || !active || ended) return;
          active.pty.write(bytes);
          return;
        }
        const parsed = terminalControl.safeParse(JSON.parse(bytes.toString('utf8')));
        if (!parsed.success) {
          fail('INVALID_MESSAGE');
          return;
        }
        const control = parsed.data;
        if (control.type === 'open' && !active) {
          open(control);
        } else if (control.type === 'resize' && ready && active && !ended) {
          active.pty.resize(control.cols, control.rows);
        } else if (
          control.type === 'ack' &&
          ready &&
          control.totalBytes >= acknowledged &&
          control.totalBytes <= sent
        ) {
          acknowledged = control.totalBytes;
          flush();
        } else if (control.type !== 'resize' || !ended) {
          fail('INVALID_MESSAGE');
        }
      } catch {
        fail('INVALID_MESSAGE');
      }
    });
  });
}
