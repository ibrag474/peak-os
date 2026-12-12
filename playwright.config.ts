import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  workers: 1,
  use: {
    baseURL: 'http://127.0.0.1:3800',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'Firefox', use: { ...devices['Desktop Firefox'] } }],
  webServer: {
    command: 'npm run build && npm run start',
    url: 'http://127.0.0.1:3800/',
    timeout: 120000,
    reuseExistingServer: false,
  },
});
