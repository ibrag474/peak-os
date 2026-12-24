import { TERMINAL_MAX_FRAME, terminalOpen, type TerminalErrorCode } from '@peak-os/contracts';
import { WebSocket, type RawData } from 'ws';

const relayBufferLimit = 1024 * 1024;

export function relayTerminal(
  browser: WebSocket,
  backendPath: string,
  authorized: () => Promise<boolean>,
) {
  let backend: WebSocket | undefined;
  let closed = false;
  let connected = false;
  let checking = false;
  let heardFromBrowser = true;
  let heartbeatTicks = 0;
  const opening = setTimeout(() => fail('STREAM_TIMEOUT'), 5000);
  opening.unref();
  const heartbeat = setInterval(() => {
    if (++heartbeatTicks % 5 === 0) {
      if (!heardFromBrowser) {
        stop();
        return;
      }
      heardFromBrowser = false;
      if (browser.readyState === WebSocket.OPEN) browser.ping();
    }
    if (checking) return;
    checking = true;
    void authorized()
      .then((allowed) => {
        if (!allowed) stop();
      })
      .catch(() => stop())
      .finally(() => {
        checking = false;
      });
  }, 2000);
  heartbeat.unref();

  function stop() {
    if (closed) return;
    closed = true;
    clearTimeout(opening);
    clearInterval(heartbeat);
    backend?.terminate();
    if (browser.readyState === WebSocket.OPEN) {
      browser.close();
      setTimeout(() => browser.terminate(), 1000).unref();
    } else {
      browser.terminate();
    }
  }

  function fail(code: TerminalErrorCode) {
    if (!closed && browser.readyState === WebSocket.OPEN) {
      browser.send(JSON.stringify({ type: 'error', code }));
    }
    stop();
  }

  function forward(target: WebSocket, data: RawData, binary: boolean) {
    if (target.readyState !== WebSocket.OPEN || target.bufferedAmount > relayBufferLimit) {
      fail('STREAM_TIMEOUT');
      return;
    }
    const bytes = Array.isArray(data) ? Buffer.concat(data) : data;
    target.send(bytes, { binary }, (error) => {
      if (error) stop();
    });
  }

  browser.on('pong', () => {
    heardFromBrowser = true;
  });
  browser.on('close', stop);
  browser.on('error', stop);
  browser.on('message', (data, binary) => {
    if (closed) return;
    if (backend) {
      // The browser can still acknowledge final output while the backend closes.
      if (connected && backend.readyState !== WebSocket.OPEN) return;
      forward(backend, data, binary);
      return;
    }
    const bytes = Array.isArray(data)
      ? Buffer.concat(data)
      : Buffer.isBuffer(data)
        ? data
        : Buffer.from(data);
    try {
      if (binary || !terminalOpen.safeParse(JSON.parse(bytes.toString('utf8'))).success) {
        fail('INVALID_MESSAGE');
        return;
      }
    } catch {
      fail('INVALID_MESSAGE');
      return;
    }
    const partner = new WebSocket(`ws+unix:${backendPath}:/stream`, {
      handshakeTimeout: 3000,
      maxPayload: TERMINAL_MAX_FRAME,
      perMessageDeflate: false,
    });
    backend = partner;
    partner.on('error', () => fail('BACKEND_UNAVAILABLE'));
    partner.on('close', () => {
      if (!connected) fail('BACKEND_UNAVAILABLE');
      else stop();
    });
    partner.on('open', () => {
      connected = true;
      clearTimeout(opening);
      forward(partner, bytes, false);
    });
    partner.on('message', (frame, isBinary) => {
      if (!closed) forward(browser, frame, isBinary);
    });
  });
}
