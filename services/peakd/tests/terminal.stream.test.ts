import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { relayTerminal } from '../src/modules/terminal/terminal.stream.ts';

const { connect } = vi.hoisted(() => ({ connect: vi.fn() }));

vi.mock('ws', async (importOriginal) => {
  const { WebSocket } = await importOriginal<typeof import('ws')>();
  return {
    WebSocket: Object.assign(
      function () {
        return connect();
      },
      {
        CONNECTING: WebSocket.CONNECTING,
        OPEN: WebSocket.OPEN,
        CLOSING: WebSocket.CLOSING,
        CLOSED: WebSocket.CLOSED,
      },
    ),
  };
});

class TestSocket extends EventEmitter {
  readyState: number = WebSocket.OPEN;
  bufferedAmount = 0;
  send = vi.fn();
  close = vi.fn();
  terminate = vi.fn();

  control(message: object) {
    this.emit('message', Buffer.from(JSON.stringify(message)), false);
  }
}

describe('Terminal stream relay', () => {
  it('preserves a normal exit when the browser acknowledges output during backend shutdown', () => {
    const browser = new TestSocket();
    const backend = new TestSocket();
    backend.readyState = WebSocket.CONNECTING;
    connect.mockReturnValueOnce(backend);
    relayTerminal(browser as unknown as WebSocket, '/private/terminal.sock', async () => true);

    try {
      browser.control({ type: 'open', cols: 80, rows: 24 });
      backend.readyState = WebSocket.OPEN;
      backend.emit('open');
      backend.control({ type: 'ready' });
      const output = Buffer.from('exit\r\n');
      backend.emit('message', output, true);
      const exit = { type: 'exit', code: 0, signal: null };
      backend.control(exit);
      backend.readyState = WebSocket.CLOSING;
      browser.control({ type: 'ack', totalBytes: output.length });

      backend.readyState = WebSocket.CLOSED;
      backend.emit('close');

      expect(browser.close).toHaveBeenCalledOnce();
      expect(browser.send.mock.calls.map(([frame]) => frame)).toEqual([
        Buffer.from('{"type":"ready"}'),
        output,
        Buffer.from(JSON.stringify(exit)),
      ]);
    } finally {
      browser.emit('close');
    }
  });
});
