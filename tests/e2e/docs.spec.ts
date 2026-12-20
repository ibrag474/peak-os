import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { expect } from '@playwright/test';
import { test } from './settings-test.js';

const handbook = resolve('../new-docs/index.html');

test('renders legacy documentation links from peakd', async ({ page }) => {
  const paths = [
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

test('opens the handbook from Settings and searches across projects', async ({ page }) => {
  test.skip(!existsSync(handbook), 'Requires the assembled PeakOS workspace');
  await page.goto('/');
  await page.getByRole('link', { name: 'Documentation' }).click();
  await expect(
    page.getByRole('heading', { name: 'Peak OS documentation', level: 1 }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Search documentation' }).click();
  await page.getByRole('searchbox').fill('quick-access bookmarks');
  await page.getByRole('dialog').getByRole('link').first().click();
  await expect(page).toHaveURL(/#custom-dock--quick-access$/);
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(
    page.getByRole('navigation', { name: 'Documentation' }).getByText('The custom dock'),
  ).toHaveAttribute('aria-current', 'location');
});

test('reads and navigates local docs offline without JavaScript', async ({ browser }) => {
  const context = await browser.newContext({ offline: true, javaScriptEnabled: false });
  try {
    const page = await context.newPage();
    await page.goto(
      pathToFileURL(existsSync(handbook) ? handbook : resolve('docs/index.html')).href,
    );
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
