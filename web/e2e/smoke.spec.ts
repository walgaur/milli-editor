import { expect, test } from './fixtures';

test('opens a file from the tree and runs it', async ({ app, workspace }) => {
  workspace.put('hello.py', 'print("hello from milli")\n');
  await app.reload();
  await app.locator('.tree-name', { hasText: 'hello.py' }).click();
  await app.keyboard.press('Control+Enter');
  await expect(app.locator('.iopanel')).toContainText('hello from milli');
});

test('Start: pick a language, and a ready-to-run file opens', async ({ app: page, workspace }) => {
  await expect(page.locator('.start-title')).toHaveText('What do you want to try?');
  await page.locator('.start-lang', { hasText: 'Python' }).click();
  await expect(page.locator('.tab.active .tab-name')).toHaveText('scratch.py');
  expect(workspace.read('scratch.py')).toBe('print("Hello")\n');
  await page.keyboard.press('Control+Enter');
  await expect(page.locator('.iopanel')).toContainText('Hello');

  // Another one gets the next name.
  await page.locator('.tab.active .tab-close').click();
  await page.locator('.start-lang', { hasText: 'Python' }).click();
  await expect(page.locator('.tab.active .tab-name')).toHaveText('scratch-2.py');
});

test('Ctrl+K: files, actions and settings in one search', async ({ app: page, workspace }) => {
  workspace.put('graphs/dijkstra.cpp', 'int main() {}\n');
  await page.reload();
  await expect(page.locator('.start-title')).toBeVisible();
  await page.keyboard.press('Control+KeyK');
  const input = page.getByRole('combobox', { name: 'Search files, actions and settings' });
  await expect(input).toBeFocused();
  await expect(page.locator('.qs-group')).toHaveText(['Actions', 'Settings']);

  // A file: Enter opens it.
  await input.fill('dijk');
  await expect(page.locator('.qs-group').first()).toHaveText('Files');
  await page.keyboard.press('Enter');
  await expect(page.locator('.tab.active .tab-name')).toHaveText('dijkstra.cpp');

  // An action: a new Python file.
  await page.keyboard.press('Control+KeyK');
  await page.getByRole('combobox', { name: 'Search files, actions and settings' }).fill('new python');
  await page.keyboard.press('Enter');
  await expect(page.locator('.tab.active .tab-name')).toHaveText('scratch.py');
});
