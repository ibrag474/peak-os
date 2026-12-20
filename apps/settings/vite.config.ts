import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const backend = 'http://127.0.0.1:3800';

function settingsLogin(): Plugin {
  return {
    name: 'peak-settings-login',
    configureServer(server) {
      server.middlewares.use(async (request, response, next) => {
        const path = request.url?.split('?', 1)[0];
        if (request.method !== 'GET' || (path !== '/' && path !== '/index.html')) {
          next();
          return;
        }

        response.setHeader('Cache-Control', 'no-store');
        response.setHeader('X-Frame-Options', 'DENY');
        const headers: Record<string, string> = { Host: request.headers.host ?? '' };
        if (request.headers.authorization) headers.Authorization = request.headers.authorization;
        if (request.headers.origin) headers.Origin = request.headers.origin;

        try {
          const result = await fetch(backend + '/api/v1/session', {
            method: 'HEAD',
            headers,
            redirect: 'error',
            signal: AbortSignal.timeout(2000),
          });
          if (result.status === 204) {
            next();
            return;
          }
          const challenge = result.headers.get('www-authenticate');
          if (challenge) response.setHeader('WWW-Authenticate', challenge);
          response.statusCode = result.status;
          response.end('Peak OS Settings requires a local sign-in.');
        } catch {
          response.statusCode = 503;
          response.end('The Peak OS Settings service is unavailable. Try again.');
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [settingsLogin(), react()],
  resolve: { conditions: ['development', 'module', 'browser'] },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    cors: false,
    headers: {
      'X-Frame-Options': 'DENY',
      'Cross-Origin-Resource-Policy': 'same-origin',
    },
    proxy: {
      '/api': { target: backend },
      '/docs': { target: backend },
    },
  },
});
