import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { TERMINAL_MAX_FRAME, terminalEvent, type TerminalErrorCode } from '@peak-os/contracts';
import '@peak-os/ui/tokens.css';
import '@xterm/xterm/css/xterm.css';
import './terminal.css';
import { connectTerminal } from './terminal-api';

const errorMessages: Record<TerminalErrorCode, string> = {
  BACKEND_UNAVAILABLE: 'Terminal is temporarily unavailable.',
  SESSION_LIMIT: 'Close another Terminal tab to start a new shell.',
  INVALID_MESSAGE: 'The Terminal connection received an invalid message.',
  START_FAILED: 'The Linux shell could not start.',
  STREAM_TIMEOUT: 'The Terminal connection timed out.',
};
const encoder = new TextEncoder();

function TerminalApp() {
  const host = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<string | null>('Connecting to Terminal…');

  useEffect(() => {
    const container = host.current;
    if (!container) return;
    const emulator = new Terminal({
      cursorBlink: false,
      fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace',
      fontSize: 14,
      scrollback: 1500,
      screenReaderMode: true,
      theme: {
        background: '#11181b',
        foreground: '#e8eee8',
        cursor: '#aed9c3',
        selectionBackground: '#416456',
      },
      linkHandler: { activate: () => undefined },
    });
    const fit = new FitAddon();
    emulator.loadAddon(fit);
    emulator.open(container);
    emulator.attachCustomKeyEventHandler((event) => {
      if (!event.ctrlKey || event.shiftKey || event.altKey || event.metaKey) return true;
      const key = event.key.toLowerCase();
      // Let the browser dispatch xterm's clipboard events. Without a selection, Ctrl+C sends ETX.
      return key !== 'v' && (key !== 'c' || !emulator.hasSelection());
    });

    const controller = new AbortController();
    let connection: WebSocket | null = null;
    let enabled = false;

    function resize() {
      const size = fit.proposeDimensions();
      if (size) emulator.resize(Math.min(size.cols, 500), Math.min(size.rows, 300));
    }
    let frame = requestAnimationFrame(resize);
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(resize);
    });
    observer.observe(container.parentElement ?? container);
    function writeInput(bytes: Uint8Array) {
      const socket = connection;
      if (!enabled || socket?.readyState !== WebSocket.OPEN) return;
      if (socket.bufferedAmount + bytes.byteLength > 1024 * 1024) {
        setStatus('Paste is too large for the Terminal connection.');
        return;
      }
      for (let offset = 0; offset < bytes.byteLength; offset += TERMINAL_MAX_FRAME) {
        socket.send(bytes.subarray(offset, offset + TERMINAL_MAX_FRAME));
      }
    }
    const data = emulator.onData((value) => writeInput(encoder.encode(value)));
    const binary = emulator.onBinary((value) =>
      writeInput(Uint8Array.from(value, (character) => character.charCodeAt(0))),
    );
    const subscription = emulator.onResize(({ cols, rows }) => {
      if (enabled && connection?.readyState === WebSocket.OPEN) {
        connection.send(JSON.stringify({ type: 'resize', cols, rows }));
      }
    });

    async function start() {
      try {
        const socket = await connectTerminal(controller.signal);
        if (controller.signal.aborted) {
          socket.close();
          return;
        }
        connection = socket;
        let totalBytes = 0;
        let result: string | undefined;
        let closeOnExit = false;
        socket.onopen = () => {
          socket.send(JSON.stringify({ type: 'open', cols: emulator.cols, rows: emulator.rows }));
        };
        socket.onmessage = ({ data }: MessageEvent<unknown>) => {
          if (connection !== socket) return;
          if (data instanceof ArrayBuffer) {
            emulator.write(new Uint8Array(data), () => {
              totalBytes += data.byteLength;
              if (socket.readyState === WebSocket.OPEN) {
                socket.send(JSON.stringify({ type: 'ack', totalBytes }));
              }
            });
            return;
          }
          try {
            const event = terminalEvent.parse(JSON.parse(String(data)));
            if (event.type === 'ready') {
              enabled = true;
              socket.send(
                JSON.stringify({ type: 'resize', cols: emulator.cols, rows: emulator.rows }),
              );
              setStatus(null);
              emulator.focus();
            } else {
              enabled = false;
              closeOnExit = event.type === 'exit' && event.code !== null && event.signal === null;
              result =
                event.type === 'exit'
                  ? event.signal
                    ? `Shell ended with signal ${event.signal}.`
                    : `Shell exited with status ${event.code ?? 0}.`
                  : errorMessages[event.code];
            }
          } catch {
            closeOnExit = false;
            result = 'The Terminal connection received an invalid response.';
            socket.close();
          }
        };
        socket.onclose = () => {
          if (connection !== socket) return;
          connection = null;
          enabled = false;
          setStatus(result ?? 'Terminal disconnected.');
          if (closeOnExit) {
            document.dispatchEvent(new Event('PeakApp:Close', { bubbles: true }));
          }
        };
      } catch (error) {
        if (!controller.signal.aborted) {
          setStatus(error instanceof Error ? error.message : 'Terminal could not connect.');
        }
      }
    }

    function disconnect() {
      enabled = false;
      controller.abort();
      connection?.close();
      connection = null;
    }
    window.addEventListener('pagehide', disconnect);
    void start();
    return () => {
      window.removeEventListener('pagehide', disconnect);
      disconnect();
      observer.disconnect();
      cancelAnimationFrame(frame);
      data.dispose();
      binary.dispose();
      subscription.dispose();
      emulator.dispose();
    };
  }, []);

  return (
    <main aria-label="Terminal">
      <div className="console" role="region" aria-label="Linux console">
        <div className="emulator" ref={host} />
      </div>
      <p className="terminal-status" role="status">
        {status}
      </p>
    </main>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('Terminal root is missing.');
createRoot(root).render(<TerminalApp />);
