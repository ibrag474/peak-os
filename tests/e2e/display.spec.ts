import { randomUUID } from 'node:crypto';
import { expect } from '@playwright/test';
import { DISPLAY_API, type DisplayState } from '@peak-os/contracts';
import { test } from './settings-test.js';

test('changes display brightness and previews, reverts, and keeps resolutions', async ({
  page,
}) => {
  const original = '1920x1080@60.000Hz';
  const next = '1600x900@60.000Hz';
  const backlight = { id: 'backlight-fixture', brightnessPercent: 65, writable: true };
  const output = {
    id: 'eDP-1',
    description: 'Built-in display',
    currentModeId: original,
    modes: [
      { id: original, width: 1920, height: 1080, refreshMilliHz: 60000, preferred: true },
      { id: next, width: 1600, height: 900, refreshMilliHz: 60000, preferred: false },
    ],
  };
  const state: DisplayState = {
    backlights: [backlight],
    outputs: [output],
    trial: null,
    rollbackFailed: false,
  };
  let previousMode = original;
  await page.route('**' + DISPLAY_API + '/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.slice(DISPLAY_API.length);
    if (path === '/brightness') {
      backlight.brightnessPercent = request.postDataJSON().brightnessPercent;
    } else if (path === '/resolution') {
      previousMode = output.currentModeId;
      output.currentModeId = request.postDataJSON().modeId;
      state.trial = { id: randomUUID(), expiresAt: Date.now() + 15_000 };
    } else if (path === '/resolution/' + state.trial?.id + '/revert') {
      output.currentModeId = previousMode;
      state.trial = null;
    } else if (path === '/resolution/' + state.trial?.id + '/keep') {
      state.trial = null;
    } else {
      expect(path).toBe('/state');
    }
    await route.fulfill({ json: state });
  });
  await page.goto('/');
  const search = page.getByRole('searchbox');
  await search.fill('resolution');
  await search.press('Enter');
  await expect(page.getByRole('heading', { name: 'Display' })).toBeVisible();

  const brightness = page.getByRole('slider', { name: 'Screen brightness' });
  await expect(brightness).toBeEnabled();
  await brightness.press('Home');
  await expect(brightness).toHaveValue('1');
  await expect(page.getByRole('combobox', { name: /Resolution for/ })).toBeEnabled();
  await page.reload();
  await page.getByRole('button', { name: 'Display' }).click();
  await expect(brightness).toHaveValue('1');

  const resolution = page.getByRole('combobox', { name: /Resolution for/ });
  const apply = page.getByRole('button', { name: 'Apply' });
  const dialog = page.getByRole('dialog', { name: 'Keep this resolution?' });
  await expect(resolution).toHaveValue(original);
  await resolution.selectOption(next);
  await apply.click();
  await dialog.getByRole('button', { name: 'Revert', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(resolution).toHaveValue(original);

  await resolution.selectOption(next);
  await apply.click();
  await dialog.getByRole('button', { name: 'Keep changes' }).click();
  await expect(dialog).toBeHidden();
  await expect(resolution).toHaveValue(next);

  await resolution.selectOption(original);
  await apply.click();
  await dialog.getByRole('button', { name: 'Keep changes' }).click();
  await expect(resolution).toHaveValue(original);
});
