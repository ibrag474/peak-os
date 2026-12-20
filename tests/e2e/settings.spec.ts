import { expect } from '@playwright/test';
import { soundState } from '@peak-os/contracts';
import { test } from './settings-test.js';

test('opens Sound and displays the actual audio state or an unavailable control', async ({
  page,
}) => {
  await page.goto('/');
  const search = page.getByRole('searchbox');
  await search.fill(' Output Volume ');
  const state = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/v1/sound/state') && [200, 503].includes(response.status()),
  );
  await search.press('Enter');
  await expect(page.getByRole('heading', { name: 'Sound' })).toBeFocused();
  await expect(page.getByRole('button', { name: 'Sound' })).toHaveAttribute('aria-current', 'page');
  const slider = page.getByRole('slider', { name: 'Output volume' });
  const mute = page.getByRole('switch', { name: 'Mute output' });
  await expect(slider).toBeVisible();
  await expect(mute).toBeVisible();
  const response = await state;
  if (response.ok()) {
    const { muted } = soundState.parse(await response.json());
    await expect(slider).toBeEnabled();
    await expect(slider).toHaveAttribute('aria-valuetext', /\d+%/);
    await expect(mute).toBeEnabled();
    await expect(mute).toBeChecked({ checked: muted });
  } else {
    await expect(page.getByText('Output volume unavailable')).toBeVisible();
    await expect(slider).toBeDisabled();
    await expect(mute).toBeDisabled();
  }

  await page.setViewportSize({ width: 360, height: 650 });
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(search).toBeFocused();
  await page.getByRole('button', { name: 'Wi-Fi', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Wi-Fi', exact: true })).toBeFocused();
});

test('manages Wi-Fi through the compiled app and live daemon', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Wi-Fi', exact: true })).toBeVisible();
  const radio = page.getByRole('switch', { name: 'Wi-Fi', exact: true });
  await expect(radio).toBeChecked();
  await radio.click();
  await expect(page.getByText('Wi-Fi is off')).toBeVisible();
  await radio.click();
  await expect(page.getByText('Scanning…')).toBeVisible();
  await expect(
    page.getByRole('region', { name: 'Current network' }).getByText('Cedar House'),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByText('Scanning…')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Refresh' })).toBeEnabled();

  const current = page.getByRole('region', { name: 'Current network' });
  await page.getByRole('button', { name: 'Connect to Maple Guest' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(current.getByText('Maple Guest')).toBeVisible();

  await page.getByRole('button', { name: 'Connect to Common Ground' }).click();
  const join = page.getByRole('dialog', { name: 'Join Common Ground' });
  const password = join.getByLabel('Wi-Fi password');
  await password.fill('wrong-demo-key');
  await join.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(join.getByRole('alert')).toHaveText(/Incorrect password/);
  await password.fill('common-demo-24');
  await join.getByRole('button', { name: 'Show password' }).click();
  await expect(password).toHaveAttribute('type', 'text');
  await join.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(join).toBeHidden();
  await expect(current.getByText('Common Ground')).toBeVisible();

  await current.getByRole('button', { name: 'Details for Common Ground' }).click();
  const details = page.getByRole('dialog', { name: 'Common Ground' });
  await expect(details.getByText('192.168.42.23')).toBeVisible();
  await details.getByRole('switch', { name: 'Connect automatically' }).click();
  await expect(details.getByRole('switch', { name: 'Connect automatically' })).not.toBeChecked();
  await details.getByRole('button', { name: 'Disconnect' }).click();
  await expect(details.getByText('Disconnected', { exact: true })).toBeVisible();
  await details.getByRole('button', { name: 'Connect', exact: true }).click();
  const savedJoin = page.getByRole('dialog', { name: 'Join Common Ground' });
  await expect(savedJoin.getByLabel('Wi-Fi password')).toHaveCount(0);
  await savedJoin.getByRole('button', { name: 'Connect', exact: true }).click();
  await expect(current.getByText('Common Ground')).toBeVisible();
  await current.getByRole('button', { name: 'Details for Common Ground' }).click();
  await details.getByRole('button', { name: 'Forget network…' }).click();
  await page
    .getByRole('dialog', { name: 'Forget Common Ground?' })
    .getByRole('button', { name: 'Forget network', exact: true })
    .click();
  await expect(current.getByText('Not connected')).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: 'Connect to Common Ground' }).click();
  await expect(password).toBeVisible();
  await expect(password).toHaveValue('');
});

test('recovers after the backend becomes reachable', async ({ page }) => {
  await page.route('**/api/**', (route) => route.abort());
  await page.goto('/');
  await expect(page.getByRole('alert')).toHaveText(/Wi-Fi service unavailable/);
  await page.unroute('**/api/**');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('switch', { name: 'Wi-Fi', exact: true })).toBeEnabled();
});

test('fits desktop light, tablet dark, and narrow keyboard navigation', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await page.goto('/');
  const sidebar = page.getByRole('complementary', { name: 'Settings sidebar' });
  const search = page.getByRole('searchbox');
  await expect(sidebar).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Other networks' })).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(search).toBeFocused();
  await search.fill('common');
  await expect(page.getByRole('button', { name: 'Connect to Common Ground' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Connect to Northstar 5G' })).toHaveCount(0);
  await search.press('Enter');
  await expect(page.getByRole('heading', { name: 'Wi-Fi', exact: true })).toBeFocused();
  await page.getByRole('button', { name: 'Clear search' }).click();
  await page.screenshot({ path: testInfo.outputPath('desktop-light.png'), fullPage: true });

  await page.setViewportSize({ width: 768, height: 1024 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await expect(sidebar).toBeVisible();
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(21, 26, 36)');
  await page.screenshot({ path: testInfo.outputPath('tablet-dark.png'), fullPage: true });

  await page.setViewportSize({ width: 360, height: 650 });
  await expect(sidebar).toBeHidden();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(search).toBeFocused();
  await page.getByRole('button', { name: 'Wi-Fi', exact: true }).click();
  const entry = page.getByRole('button', { name: 'Connect to Common Ground' });
  await entry.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Join Common Ground' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(entry).toBeFocused();
});

test('checks and clears a simulated captive portal without leaving Settings', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 720 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/');
  await page.getByRole('button', { name: 'Connect to Corner Café' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Connect', exact: true }).click();
  const current = page.getByRole('region', { name: 'Current network' });
  await expect(current.getByText('Sign-in required')).toBeVisible();
  await expect(current.getByRole('link')).toHaveCount(0);
  await current.getByRole('button', { name: 'Check again' }).click();
  await expect(current.getByText('Sign-in still required')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await current.getByRole('button', { name: 'Simulate sign-in' }).press('Enter');
  await expect(current.getByText('Internet available')).toBeVisible();
  await page.reload();
  await current.getByRole('button', { name: 'Details for Corner Café' }).click();
  await expect(page.getByRole('dialog').getByText('Internet available')).toBeVisible();
});
