import { test as base } from '@playwright/test';

export const test = base.extend({
  httpCredentials: async ({ baseURL }, use) => {
    const password = process.env.PEAK_E2E_PASSWORD;
    if (!password || !baseURL) throw new Error('The Settings test session could not be opened.');
    await use({ username: 'peak', password, origin: new URL(baseURL).origin });
  },
});
