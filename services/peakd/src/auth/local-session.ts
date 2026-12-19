import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { API, APP_HEADER, SETTINGS_APP } from '@peak-os/contracts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ApiError } from '../errors.ts';
import { input } from '../validation.ts';
import { emptyRequest } from '@peak-os/contracts';

type Permission =
  'wifi:read' | 'wifi:check' | 'wifi:scan' | 'wifi:connect' | 'wifi:manage' | 'wifi:profiles';
const mockPermissions = new Set<Permission>([
  'wifi:read',
  'wifi:scan',
  'wifi:check',
  'wifi:connect',
  'wifi:manage',
  'wifi:profiles',
]);
const liveRealm = 'Basic realm="Peak OS live Wi-Fi", charset="UTF-8"';

const hash = (value: string) => createHash('sha256').update(value).digest();
const cookieName = 'peak_session';
const lifespan = 8 * 60 * 60 * 1000;

interface Session {
  permissions: ReadonlySet<Permission>;
  expires: number;
}

export function installLocalSession(
  app: FastifyInstance,
  origins: readonly string[],
  livePassword?: string,
  liveAccess?: { canManage: boolean; canConnect: boolean; canManageProfiles: boolean },
) {
  const credential = livePassword && hash(Buffer.from('peak:' + livePassword).toString('base64'));
  const permissions = credential
    ? new Set<Permission>([
        'wifi:read',
        'wifi:scan',
        'wifi:check',
        ...(liveAccess?.canManage ? ['wifi:manage' as const] : []),
        ...(liveAccess?.canConnect ? ['wifi:connect' as const] : []),
        ...(liveAccess?.canManageProfiles ? ['wifi:profiles' as const] : []),
      ])
    : mockPermissions;

  function authenticates(request: FastifyRequest): boolean {
    const basic = request.headers.authorization?.match(/^Basic ([A-Za-z0-9+/=]+)$/i)?.[1];
    return Boolean(credential && basic && timingSafeEqual(credential, hash(basic)));
  }
  const hosts = new Set(origins.map((origin) => new URL(origin).host));
  const sessions = new Map<string, Session>();

  app.addHook('onRequest', async (request, reply) => {
    reply.headers({
      'Content-Security-Policy':
        "default-src 'self'; base-uri 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'",
      'X-Frame-Options': 'DENY',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    });
    const { host, origin } = request.headers;
    if (!host || !hosts.has(host) || (origin !== undefined && origin !== 'http://' + host)) {
      throw new ApiError('FORBIDDEN', 403);
    }
    const pathname = request.url.split('?', 1)[0] ?? '';
    if (pathname === API || pathname.startsWith(API + '/')) {
      reply.header('Cache-Control', 'no-store');
      const site = request.headers['sec-fetch-site'];
      if (site && site !== 'same-origin' && site !== 'none') throw new ApiError('FORBIDDEN', 403);
    }
    // A top-level navigation lets Firefox collect the terminal-issued credential
    // before fetch bootstraps the application session.
    if (
      credential &&
      request.method === 'GET' &&
      (pathname === '/' || pathname === '/index.html')
    ) {
      reply.header('Cache-Control', 'no-store');
      if (!authenticates(request)) {
        reply.header('WWW-Authenticate', liveRealm);
        throw new ApiError('UNAUTHORIZED', 401);
      }
    }
  });

  function tokenFrom(request: FastifyRequest) {
    return request.headers.cookie?.match(/(?:^|;\s*)peak_session=([\w-]{43})(?:;|$)/)?.[1];
  }

  function authorizeWrite(request: FastifyRequest): void {
    if (
      request.headers.origin !== 'http://' + request.headers.host ||
      request.headers[APP_HEADER] !== SETTINGS_APP
    )
      throw new ApiError('FORBIDDEN', 403);
  }

  app.post(API + '/session', (request, reply) => {
    authorizeWrite(request);
    input(emptyRequest, request.query);
    input(emptyRequest, request.body ?? {});
    const current = tokenFrom(request);
    const now = Date.now();
    for (const [id, session] of sessions) if (session.expires <= now) sessions.delete(id);
    if (credential && !(current && sessions.has(current)) && !authenticates(request)) {
      reply.header('WWW-Authenticate', liveRealm);
      throw new ApiError('UNAUTHORIZED', 401);
    }
    const token =
      current && sessions.has(current) ? current : randomBytes(32).toString('base64url');
    if (!sessions.has(token) && sessions.size >= 256) {
      const oldest = sessions.keys().next().value;
      if (oldest) sessions.delete(oldest);
    }
    sessions.set(token, { permissions, expires: now + lifespan });
    reply.header(
      'Set-Cookie',
      `${cookieName}=${token}; Path=${API}; HttpOnly; SameSite=Strict; Max-Age=${lifespan / 1000}`,
    );
    return { application: SETTINGS_APP };
  });

  return function requirePermission(permission: Permission) {
    return async (request: FastifyRequest) => {
      if (permission !== 'wifi:read') authorizeWrite(request);
      const token = tokenFrom(request);
      const session = token && sessions.get(token);
      if (!session || session.expires <= Date.now()) throw new ApiError('UNAUTHORIZED', 401);
      if (!session.permissions.has(permission)) {
        throw new ApiError(credential ? 'READ_ONLY' : 'FORBIDDEN', 403);
      }
      return session.expires;
    };
  };
}
