// Modal dialogs: Escape goes to the one on top, does a dialog's own first step (clearing the
// settings search) before closing it, and a click on the dimmed backdrop dismisses.
import { expect, test } from './fixtures';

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
