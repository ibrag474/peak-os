import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { expect, test } from '@playwright/test';

test('renders documentation pages from peakd and navigates to the Wi-Fi API', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Documentation' }).click();
  const paths = [
    'index.html',
    'getting-started.html',
    'architecture.html',
    'development.html',
    'roadmap.html',
    'security.html',
    'design-system.html',
    'modules/wifi.html',
    'api/wifi.html',
  ];
  for (const name of paths) {
    const response = await page.goto('/docs/' + name);
    expect(response?.ok()).toBe(true);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.locator('nav [aria-current=page]')).toHaveCount(1);
  }
  await expect(page.getByRole('heading', { name: 'Wi-Fi API' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Copy code' }).first()).toBeVisible();
});

test('reads and navigates local docs offline without JavaScript', async ({ browser }) => {
  const context = await browser.newContext({ offline: true, javaScriptEnabled: false });
  try {
    const page = await context.newPage();
    await page.goto(pathToFileURL(resolve('docs/index.html')).href);
    await expect(page.getByRole('heading', { name: 'Peak OS documentation' })).toBeVisible();
    await page
      .getByRole('navigation', { name: 'Documentation' })
      .getByRole('link', { name: 'Architecture' })
      .click();
    await expect(page.getByRole('heading', { name: 'Architecture', exact: true })).toBeVisible();
    await expect(page.getByRole('img', { name: 'Peak OS component boundaries' })).toBeVisible();
  } finally {
    await context.close();
  }
});
