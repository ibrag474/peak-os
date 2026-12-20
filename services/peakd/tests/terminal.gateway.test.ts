import { createHmac } from 'node:crypto';
import { Duplex } from 'node:stream';
import { TERMINAL_API, terminalChallenge } from '@peak-os/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTerminalGateway } from '../src/modules/terminal/terminal.gateway.ts';

const origin = 'http://127.0.0.2:3801';
const key = 'a'.repeat(43);
const headers = { host: new URL(origin).host, origin, 'sec-fetch-site': 'same-origin' };
const isActive = vi.fn(async () => true);
const apps: ReturnType<typeof createTerminalGateway>[] = [];

function gateway() {
  const app = createTerminalGateway({
    origin,
    key,
    isActive,
    socketPath: '/private/terminal.sock',
    serveAssets: false,
  });
  apps.push(app);
  return app;
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  isActive.mockReset();
  isActive.mockResolvedValue(true);
});

describe('Terminal browser authorization', () => {
  it('requires its own origin, host, and active local desktop', async () => {
    const app = gateway();
    const challenge = (requestHeaders: typeof headers) =>
      app.inject({ method: 'POST', url: TERMINAL_API + '/challenge', headers: requestHeaders });
    expect((await challenge({ ...headers, origin: 'http://127.0.0.1:3800' })).statusCode).toBe(403);
    expect((await challenge({ ...headers, host: 'attacker.example' })).statusCode).toBe(403);
    expect((await challenge({ ...headers, origin: '' })).statusCode).toBe(403);
    isActive.mockResolvedValue(false);
    expect((await challenge(headers)).statusCode).toBe(403);
  });

  it('consumes the browser proof once and sets a Terminal-only session cookie', async () => {
    const app = gateway();
    const response = await app.inject({
      method: 'POST',
      url: TERMINAL_API + '/challenge',
      headers,
    });
    const payload = terminalChallenge.parse(response.json());
    const proof = createHmac('sha256', key)
      .update(payload.challenge + '\n' + origin + TERMINAL_API + '/session')
      .digest('hex');
    const redeem = (signature: string) =>
      app.inject({
        method: 'POST',
        url: TERMINAL_API + '/session',
        headers: { ...headers, 'x-peak-terminal-proof': signature },
        payload,
      });
    expect((await redeem('0'.repeat(64))).statusCode).toBe(401);
    const session = await redeem(proof);
    expect(session.statusCode).toBe(204);
    expect(session.headers['set-cookie']).toMatch(
      /^peak_terminal_session=[\w-]{43}; Path=\/api\/apps\/terminal\/v1; HttpOnly; SameSite=Strict$/,
    );
    expect((await redeem(proof)).statusCode).toBe(401);
  });

  it('rejects a WebSocket handshake before contacting the backend without a session', async () => {
    const app = gateway();
    let response = '';
    const socket = new Duplex({
      read() {},
      write(chunk: Buffer, _encoding, done) {
        response += chunk.toString();
        done();
      },
    });
    const finished = new Promise<void>((resolve) => socket.once('close', resolve));
    app.server.emit(
      'upgrade',
      { method: 'GET', url: TERMINAL_API + '/stream', headers },
      socket,
      Buffer.alloc(0),
    );
    await finished;
    expect(response).toContain('403 Forbidden');
    expect(isActive).not.toHaveBeenCalled();
  });
});
