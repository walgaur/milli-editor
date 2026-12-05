// Skip folders: a pattern hides the Pythons under it (in Settings and the top bar), says how
// many it hides, refuses "*", and removing it lists them again.
import type { Page } from '@playwright/test';
import type { LanguageSettings } from '../src/api/types';
import { expect, test } from './fixtures';
import { openFile } from './helpers';

const found = (page: Page) => page.locator('.language-row.current .language-found-row');
const skipInput = (page: Page) => page.locator('.language-row.current input[aria-label^="A folder or pattern to skip"]');
const skipRows = (page: Page) =>
  page
    .locator('.language-row.current .language-section')
    .filter({ has: page.locator('.language-section-label', { hasText: /^Skip folders$/ }) })
    .locator('.language-added-row');

async function skip(page: Page, pattern: string): Promise<void> {
  await skipInput(page).fill(pattern);
  await skipInput(page).press('Enter');
}

test('skip folders', async ({ api, workspace: ws, launch }) => {
  ws.put('v.py', 'print(1)\n');
  await api.settings((s) => {
    s.languages.python = { flags: '' };
  });
  const page = await launch();
  await openFile(page, 'v.py');
  await page.keyboard.press('Control+Comma');
  await page.locator('.settings-tab', { hasText: /^Languages$/ }).click();
  await expect(found(page).filter({ hasText: /^3\.99\.1/ })).toHaveCount(1);

  await skip(page, '*/uv/*');
  await expect(found(page).filter({ hasText: /^3\.99\.1/ })).toHaveCount(0);
  await expect(skipRows(page).first()).toHaveText('*/uv/*hides 1');

  await skip(page, '~/nothing-here');
  await expect(skipRows(page).nth(1)).toHaveText('~/nothing-herehides nothing');

  await skip(page, '*');
  await expect(page.locator('.language-row.current .language-path-error').filter({ hasText: 'skip everything' })).toHaveCount(1);
  await skipInput(page).fill('');

  const saved = await api.call<{ languages: Record<string, LanguageSettings> }>('GET', '/api/v1/settings');
  expect(saved.languages.python.skip).toEqual(['*/uv/*', '~/nothing-here']);

  await page.keyboard.press('Escape');
  await page.locator('.version-btn').click();
  await expect(page.locator('.popup-item').first()).toBeVisible();
  await expect(page.locator('.popup-item', { hasText: '3.99.1' })).toHaveCount(0);
  await page.keyboard.press('Escape');

  await page.keyboard.press('Control+Comma');
  await skipRows(page).first().locator('button').click();
  await expect(found(page).filter({ hasText: /^3\.99\.1/ })).toHaveCount(1);
});
