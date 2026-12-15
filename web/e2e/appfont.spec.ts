// Settings → Appearance → App font size: the app's own text (and the rows, tabs and
// buttons holding it) grows; the editor, the terminal and the icons keep their sizes.
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { openFile } from './helpers';

const px = (page: Page, selector: string, prop: 'fontSize' | 'height' | 'width'): Promise<number> =>
  page
    .locator(selector)
    .first()
    .evaluate((el, p) => Number.parseFloat(getComputedStyle(el)[p]), prop);

test('the app font size changes the app, not the editor or the icons', async ({ api, workspace, launch }) => {
  workspace.put('a.py', 'print(1)\n');
  const page = await launch();
  await openFile(page, 'a.py');
  await expect(page.locator('.monaco-editor .view-lines')).toBeVisible();

  // The default, 13 px: the app as it has always been drawn.
  expect(await px(page, 'body', 'fontSize')).toBe(13);
  expect(await px(page, '.tab', 'height')).toBe(32);
  const editorSize = await px(page, '.monaco-editor .view-lines', 'fontSize');
  const iconSize = await px(page, '.top-btn svg', 'width');

  await page.keyboard.press('Control+Comma');
  const row = page.locator('.settings-row', { hasText: 'App font size' });
  const saved = page.waitForResponse((r) => r.url().endsWith('/api/v1/settings') && r.request().method() === 'PUT');
  await row.locator('input').fill('18');
  await row.locator('input').press('Enter');
  await saved;
  await page.keyboard.press('Escape');

  await expect.poll(() => px(page, 'body', 'fontSize')).toBe(18);
  expect(await px(page, '.tab', 'height')).toBeGreaterThan(32); // tabs grow to hold the text
  expect(await px(page, '.monaco-editor .view-lines', 'fontSize')).toBe(editorSize);
  expect(await px(page, '.top-btn svg', 'width')).toBe(iconSize);
  expect((await api.call<{ editor: { uiFontSize: number } }>('GET', '/api/v1/settings')).editor.uiFontSize).toBe(18);
});
