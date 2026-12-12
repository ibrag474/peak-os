import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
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
      '/api': { target: 'http://127.0.0.1:3800' },
      '/docs': { target: 'http://127.0.0.1:3800' },
    },
  },
});
