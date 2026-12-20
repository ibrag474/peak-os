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
    wait: { stderr: /Session password: (?<peak_e2e_password>[\w-]+)\r?\n/ },
    stderr: 'ignore',
    timeout: 120000,
    reuseExistingServer: false,
  },
});
