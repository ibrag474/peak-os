import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { TERMINAL_API, terminalChallenge } from '@peak-os/contracts';
import type { IncomingHttpHeaders } from 'node:http';

const cookie = 'peak_terminal_session';
const sessionPath = TERMINAL_API + '/session';
const challengeLifetime = 30_000;

export function terminalAuthorization(
  origin: string,
  key: string,
  isActive: () => Promise<boolean>,
) {
  const host = new URL(origin).host;
  const challenges = new Map<string, number>();
  const sessions = new Set<string>();

  function sameOrigin(headers: IncomingHttpHeaders) {
    return (
      headers.host === host &&
      headers.origin === origin &&
      (!headers['sec-fetch-site'] || headers['sec-fetch-site'] === 'same-origin')
    );
  }

  async function active() {
    try {
      if (await isActive()) return true;
    } catch {
      // Session checks fail closed if logind cannot answer.
    }
    challenges.clear();
    sessions.clear();
    return false;
  }

  function issueChallenge() {
    const now = Date.now();
    for (const [challenge, expiry] of challenges) {
      if (expiry <= now) challenges.delete(challenge);
    }
    if (challenges.size >= 32) return undefined;
    const challenge = randomBytes(32).toString('base64url');
    challenges.set(challenge, now + challengeLifetime);
    return { challenge };
  }

  function token(headers: IncomingHttpHeaders) {
    return headers.cookie?.match(/(?:^|;\s*)peak_terminal_session=([\w-]{43})(?:;|$)/)?.[1];
  }

  function accepts(headers: IncomingHttpHeaders) {
    const current = token(headers);
    return current !== undefined && sessions.has(current);
  }

  function redeem(body: unknown, headers: IncomingHttpHeaders) {
    const parsed = terminalChallenge.safeParse(body);
    const proof = headers['x-peak-terminal-proof'];
    if (!parsed.success || typeof proof !== 'string' || !/^[\da-f]{64}$/.test(proof)) return;
    const { challenge } = parsed.data;
    const expiry = challenges.get(challenge);
    if (expiry === undefined || expiry <= Date.now()) return;
    const expected = createHmac('sha256', key)
      .update(challenge + '\n' + origin + sessionPath)
      .digest();
    if (!timingSafeEqual(expected, Buffer.from(proof, 'hex'))) return;
    challenges.delete(challenge);
    const current = token(headers);
    const id = current && sessions.has(current) ? current : randomBytes(32).toString('base64url');
    if (sessions.size >= 32 && !sessions.has(id)) {
      const oldest = sessions.values().next().value;
      if (oldest) sessions.delete(oldest);
    }
    sessions.add(id);
    return `${cookie}=${id}; Path=${TERMINAL_API}; HttpOnly; SameSite=Strict`;
  }

  return { host, sameOrigin, active, issueChallenge, accepts, redeem };
}
