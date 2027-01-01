// Modal dialogs: Escape goes to the one on top, does a dialog's own first step (clearing the
// settings search) before closing it, and a click on the dimmed backdrop dismisses.
import { expect, test } from './fixtures';
import { openFile, sel } from './helpers';

test('Escape and the backdrop close the top dialog only', async ({ app: page }) => {
  const settings = page.locator('.settings-modal');
  const search = page.locator('.settings-search-input');
  const confirm = page.locator('.modal.dialog');

  await page.keyboard.press('Control+Comma');
  await expect(settings).toBeVisible();
  await search.fill('font');
  await page.keyboard.press('Escape'); // clears the search first
  await expect(search).toHaveValue('');
  await expect(settings).toBeVisible();

  // A confirmation over Settings: Escape closes it, and Settings stays.
  await page.locator('.settings-modal .modal-footer .btn', { hasText: 'Reset this tab' }).click();
  await expect(confirm).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(confirm).toHaveCount(0);
  await expect(settings).toBeVisible();

  // The confirmation's backdrop: dismissed the same way, Settings still open.
  await page.locator('.settings-modal .modal-footer .btn', { hasText: 'Reset this tab' }).click();
  await expect(confirm).toBeVisible();
  await page.mouse.click(5, 5);
  await expect(confirm).toHaveCount(0);
  await expect(settings).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(settings).toHaveCount(0);

  await page.keyboard.press('Control+Comma');
  await expect(settings).toBeVisible();
  await page.mouse.click(5, 5);
  await expect(settings).toHaveCount(0);
});

test('shortcuts wait while a question is open', async ({ workspace, launch }) => {
  workspace.put('keep.py', 'print(1)\n');
  const page = await launch();
  await openFile(page, 'keep.py');
  const question = page.locator('.modal.dialog');
  await page.locator(sel.treeRow, { hasText: 'keep.py' }).click({ button: 'right' });
  await page.locator('.menu-item', { hasText: 'Delete' }).click();
  await expect(question).toContainText('Delete "keep.py"?');

  const runs: string[] = [];
  page.on('request', (r) => {
    if (r.url().endsWith('/run/start')) runs.push(r.url());
  });
  const keys = ['p', 'k', 'Shift+P', 'Comma', 'Backquote', 'Enter', 'Shift+Enter', 's'].map((k) => `Control+${k}`);
  for (const key of [...keys, 'Alt+Shift+B']) {
    await page.keyboard.press(key);
    await page.waitForTimeout(100);
    await expect(page.locator('.qs-input, .settings-modal, .terminal-part:visible, .board:visible'), key).toHaveCount(0);
    expect(await page.evaluate(() => !!document.activeElement?.closest('.modal.dialog')), key).toBe(true);
  }
  expect(runs).toEqual([]);

  // Escape answers the question (Cancel), and the shortcuts are back.
  await page.keyboard.press('Escape');
  await expect(question).toHaveCount(0);
  expect(workspace.read('keep.py')).toBe('print(1)\n');
  await page.keyboard.press('Control+p');
  await expect(page.locator('.qs-input')).toBeFocused();
});
