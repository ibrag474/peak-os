import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { API, APP_HEADER, SETTINGS_APP, emptyRequest } from '@peak-os/contracts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ApiError } from '../errors.ts';
import { input } from '../validation.ts';

type Permission =
  | 'wifi:read'
  | 'wifi:check'
  | 'wifi:scan'
  | 'wifi:connect'
  | 'wifi:manage'
  | 'wifi:profiles'
  | 'sound:read'
  | 'sound:write'
  | 'display:read'
  | 'display:write';
const settingsRealm = 'Basic realm="Peak OS Settings", charset="UTF-8"';

const hash = (value: string) => createHash('sha256').update(value).digest();
const cookieName = 'peak_session';
const lifespan = 8 * 60 * 60 * 1000;

interface Session {
  permissions: ReadonlySet<Permission>;
  expires: number;
}

export interface DesktopSession {
  secret: string;
  isActive: () => Promise<boolean>;
}

export function installLocalSession(
  app: FastifyInstance,
  origins: readonly string[],
  livePassword?: string,
  liveAccess?: { canManage: boolean; canConnect: boolean; canManageProfiles: boolean },
  desktop?: DesktopSession,
) {
  const credential = livePassword && hash(Buffer.from('peak:' + livePassword).toString('base64'));
  let bootstrap = desktop && hash(desktop.secret);
  const bootstrapExpiry = Date.now() + 120_000;
  const permissions = new Set<Permission>(['wifi:read', 'wifi:scan', 'wifi:check']);
  if (!liveAccess || liveAccess.canManage) permissions.add('wifi:manage');
  if (!liveAccess || liveAccess.canConnect) permissions.add('wifi:connect');
  if (!liveAccess || liveAccess.canManageProfiles) permissions.add('wifi:profiles');
  if (credential || desktop) {
    permissions.add('sound:read');
    permissions.add('sound:write');
    permissions.add('display:read');
    permissions.add('display:write');
  }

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
        reply.header('WWW-Authenticate', settingsRealm);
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

  if (credential) {
    app.head(API + '/session', async (request, reply) => {
      input(emptyRequest, request.query);
      if (!authenticates(request)) {
        reply.header('WWW-Authenticate', settingsRealm);
        throw new ApiError('UNAUTHORIZED', 401);
      }
      return reply.code(204).send();
    });
  }

  app.post(API + '/session', async (request, reply) => {
    authorizeWrite(request);
    input(emptyRequest, request.query);
    input(emptyRequest, request.body ?? {});
    const current = tokenFrom(request);
    const now = Date.now();
    for (const [id, session] of sessions) if (session.expires <= now) sessions.delete(id);
    if (desktop) {
      if (!(await desktop.isActive())) throw new ApiError('FORBIDDEN', 403);
      if (!(current && sessions.has(current))) {
        const proof = request.headers['x-peak-desktop-session'];
        if (
          !bootstrap ||
          now >= bootstrapExpiry ||
          typeof proof !== 'string' ||
          !/^[\w-]{43}$/.test(proof) ||
          !timingSafeEqual(bootstrap, hash(proof))
        ) {
          throw new ApiError('UNAUTHORIZED', 401);
        }
        bootstrap = undefined;
      }
    }
    if (credential && !(current && sessions.has(current)) && !authenticates(request)) {
      reply.header('WWW-Authenticate', settingsRealm);
      throw new ApiError('UNAUTHORIZED', 401);
    }
    const token =
      current && sessions.has(current) ? current : randomBytes(32).toString('base64url');
    if (!sessions.has(token) && sessions.size >= 256) {
      const oldest = sessions.keys().next().value;
      if (oldest) sessions.delete(oldest);
    }
    sessions.set(token, { permissions, expires: desktop ? Infinity : now + lifespan });
    reply.header(
      'Set-Cookie',
      `${cookieName}=${token}; Path=${API}; HttpOnly; SameSite=Strict${desktop ? '' : `; Max-Age=${lifespan / 1000}`}`,
    );
    return { application: SETTINGS_APP };
  });

  return function requirePermission(permission: Permission) {
    return async (request: FastifyRequest) => {
      if (
        permission !== 'wifi:read' &&
        permission !== 'sound:read' &&
        permission !== 'display:read'
      )
        authorizeWrite(request);
      const token = tokenFrom(request);
      const session = token && sessions.get(token);
      if (!session || session.expires <= Date.now()) throw new ApiError('UNAUTHORIZED', 401);
      if (desktop && !(await desktop.isActive())) throw new ApiError('FORBIDDEN', 403);
      if (!session.permissions.has(permission)) {
        throw new ApiError(credential || desktop ? 'READ_ONLY' : 'FORBIDDEN', 403);
      }
      return session.expires;
    };
  };
}
