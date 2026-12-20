import { EventEmitter } from 'node:events';
import { TERMINAL_OUTPUT_WINDOW } from '@peak-os/contracts';
import { describe, expect, it, vi } from 'vitest';
import type { WebSocket } from 'ws';
import { startTerminalSession } from '../src/terminal.session.ts';
import type { TerminalPty } from '../src/terminal.pty.ts';

class TestSocket extends EventEmitter {
  readonly OPEN = 1;
  readyState = this.OPEN;
  frames: (Buffer | string)[] = [];

  send(value: Buffer | string) {
    this.frames.push(value);
  }

  close() {
    this.readyState = 3;
    this.emit('close');
  }

  terminate = vi.fn();

  control(value: unknown) {
    this.emit('message', Buffer.from(JSON.stringify(value)), false);
  }
}

function fixture() {
  const socket = new TestSocket();
  const events = new EventEmitter();
  const write = vi.fn();
  const resize = vi.fn();
  const pause = vi.fn();
  const resume = vi.fn();
  const stop = vi.fn(async () => {});
  const subscribe = (name: string, callback: (...args: unknown[]) => void) => {
    events.on(name, callback);
    return { dispose: () => events.off(name, callback) };
  };
  const spawn = vi.fn(() => ({
    pty: {
      write,
      resize,
      pause,
      resume,
      onData: subscribe.bind(undefined, 'data'),
      onExit: subscribe.bind(undefined, 'exit'),
    } as unknown as TerminalPty['pty'],
    ready: Promise.resolve(true),
    stop,
  }));
  const finished = startTerminalSession(socket as unknown as WebSocket, spawn);
  return { socket, events, write, resize, pause, resume, stop, spawn, finished };
}

describe('Terminal backend session', () => {
  it('opens one shell, relays bytes and resize, then returns its exit status', async () => {
    const { socket, events, write, resize, stop, spawn, finished } = fixture();
    socket.control({ type: 'open', cols: 80, rows: 24 });
    await Promise.resolve();
    expect(spawn).toHaveBeenCalledOnce();
    expect(socket.frames).toEqual(['{"type":"ready"}']);
    socket.emit('message', Buffer.from('pwd\r'), true);
    expect(write).toHaveBeenCalledWith(Buffer.from('pwd\r'));
    socket.control({ type: 'resize', cols: 96, rows: 32 });
    expect(resize).toHaveBeenCalledWith(96, 32);
    events.emit('data', Buffer.from('/home/peak\r\n'));
    events.emit('exit', { exitCode: 7 });
    await finished;
    expect(socket.frames.slice(1)).toEqual([
      Buffer.from('/home/peak\r\n'),
      '{"type":"exit","code":7,"signal":null}',
    ]);
    expect(stop).toHaveBeenCalledOnce();
  });

  it('bounds unacknowledged output and resumes after the browser consumes it', async () => {
    const { socket, events, pause, resume, stop, finished } = fixture();
    socket.control({ type: 'open', cols: 80, rows: 24 });
    await Promise.resolve();
    events.emit('data', Buffer.alloc(TERMINAL_OUTPUT_WINDOW + 1));
    const sent = () => socket.frames.filter(Buffer.isBuffer).reduce((sum, b) => sum + b.length, 0);
    expect(sent()).toBe(TERMINAL_OUTPUT_WINDOW);
    expect(pause).toHaveBeenCalledOnce();
    socket.control({ type: 'ack', totalBytes: TERMINAL_OUTPUT_WINDOW });
    expect(sent()).toBe(TERMINAL_OUTPUT_WINDOW + 1);
    expect(resume).toHaveBeenCalledOnce();
    socket.close();
    events.emit('exit', { exitCode: 0 });
    await finished;
    expect(stop).toHaveBeenCalledOnce();
  });

  it('rejects invalid initial frames before creating a shell', async () => {
    const { socket, spawn, finished } = fixture();
    socket.control({ type: 'open', cols: 0, rows: 24 });
    await finished;
    expect(spawn).not.toHaveBeenCalled();
    expect(socket.frames).toEqual(['{"type":"error","code":"INVALID_MESSAGE"}']);
  });
});
