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
  const terminal = useRef<Terminal | null>(null);
  const connection = useRef<WebSocket | null>(null);
  const request = useRef<AbortController | null>(null);
  const enabled = useRef(false);
  const [status, setStatus] = useState('Ready to start');
  const [state, setState] = useState<'idle' | 'connecting' | 'running' | 'ended'>('idle');

  async function copySelection() {
    const selection = terminal.current?.getSelection();
    if (selection) await navigator.clipboard.writeText(selection);
    terminal.current?.focus();
  }

  async function pasteClipboard() {
    const value = await navigator.clipboard.readText();
    terminal.current?.paste(value);
    terminal.current?.focus();
  }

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
    terminal.current = emulator;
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
      const socket = connection.current;
      if (!enabled.current || socket?.readyState !== WebSocket.OPEN) return;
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
      const socket = connection.current;
      if (enabled.current && socket?.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: 'resize', cols, rows }));
      }
    });
    function disconnect() {
      enabled.current = false;
      request.current?.abort();
      connection.current?.close();
    }
    window.addEventListener('pagehide', disconnect);
    return () => {
      window.removeEventListener('pagehide', disconnect);
      disconnect();
      observer.disconnect();
      cancelAnimationFrame(frame);
      data.dispose();
      binary.dispose();
      subscription.dispose();
      terminal.current = null;
      emulator.dispose();
    };
  }, []);

  async function start() {
    const emulator = terminal.current;
    if (!emulator || request.current || connection.current) return;
    const controller = new AbortController();
    request.current = controller;
    setState('connecting');
    setStatus('Connecting to Terminal…');
    emulator.reset();
    try {
      const socket = await connectTerminal(controller.signal);
      connection.current = socket;
      let totalBytes = 0;
      let result: string | undefined;
      socket.onopen = () => {
        socket.send(JSON.stringify({ type: 'open', cols: emulator.cols, rows: emulator.rows }));
      };
      socket.onmessage = ({ data }: MessageEvent<unknown>) => {
        if (connection.current !== socket) return;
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
            enabled.current = true;
            socket.send(
              JSON.stringify({ type: 'resize', cols: emulator.cols, rows: emulator.rows }),
            );
            setState('running');
            setStatus('Shell running');
            emulator.focus();
          } else {
            enabled.current = false;
            result =
              event.type === 'exit'
                ? event.signal
                  ? `Shell ended with signal ${event.signal}.`
                  : `Shell exited with status ${event.code ?? 0}.`
                : errorMessages[event.code];
          }
        } catch {
          result = 'The Terminal connection received an invalid response.';
          socket.close();
        }
      };
      socket.onclose = () => {
        if (connection.current !== socket) return;
        connection.current = null;
        enabled.current = false;
        setState('ended');
        setStatus(result ?? 'Terminal disconnected.');
      };
    } catch (error) {
      if (!controller.signal.aborted) {
        setState('ended');
        setStatus(error instanceof Error ? error.message : 'Terminal could not connect.');
      }
    } finally {
      request.current = null;
    }
  }

  return (
    <main>
      <header>
        <div>
          <h1>Terminal</h1>
          <p role="status">{status}</p>
        </div>
        <div className="actions">
          <button
            type="button"
            onClick={() =>
              void copySelection().catch(() => setStatus('Clipboard access was denied.'))
            }
          >
            Copy
          </button>
          <button
            type="button"
            disabled={state !== 'running'}
            onClick={() =>
              void pasteClipboard().catch(() => setStatus('Clipboard access was denied.'))
            }
          >
            Paste
          </button>
          <button
            type="button"
            className="primary"
            disabled={state === 'connecting' || state === 'running'}
            onClick={() => void start()}
          >
            {state === 'ended' ? 'New shell' : 'Start shell'}
          </button>
        </div>
      </header>
      <div className="console" role="region" aria-label="Linux console">
        <div className="emulator" ref={host} />
      </div>
    </main>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('Terminal root is missing.');
createRoot(root).render(<TerminalApp />);
