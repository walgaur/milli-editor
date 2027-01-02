// The actions (src/actions.ts): one list for the shortcuts, the command bar, Settings → Keyboard,
// the top bar and the menus.
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { changesTab, command, currentTabName, editorEnd, openFile, statusItem, topButton } from './helpers';

const found = (page: Page, text: string | RegExp) => page.locator('.qs-row', { has: page.locator('.qs-label', { hasText: text }) });

test('Ctrl+K says each action’s shortcut, as it is set now', { tag: '@quick' }, async ({ app: page, api, workspace: ws }) => {
  ws.put('a.py', 'print(1)\n');
  await expect(page.locator('.start-hint kbd')).toHaveText(['Ctrl P', 'Ctrl ↵', 'Ctrl `']);
  await openFile(page, 'a.py');
  await page.keyboard.press('Control+KeyK');
  await expect(found(page, 'Run a.py').locator('kbd')).toHaveText('Ctrl+Enter');
  await expect(found(page, 'New terminal').locator('kbd')).toHaveText('Ctrl+Shift+`');
  await expect(found(page, 'Log out').locator('kbd')).toHaveCount(0); // it has none
  await expect(found(page, 'Go to line'), 'the many small ones only when searched for').toHaveCount(0);
  await page.keyboard.press('Escape');

  await api.settings((s) => {
    s.keybindings = { newTerminal: 'Mod+Alt+T', quickOpen: '' };
  });
  await page.reload();
  await expect(topButton(page, 'Terminal')).toBeVisible();
  await page.keyboard.press('Control+KeyK');
  await expect(found(page, 'New terminal').locator('kbd')).toHaveText('Ctrl+Alt+T');
  await expect(found(page, 'Go to a file').locator('kbd')).toHaveCount(0);
});

test('what only the command bar could do can have a shortcut too', async ({ app: page, workspace: ws }) => {
  ws.git('init', '-q');
  ws.put('a.py', 'print(1)\n');
  ws.git('add', '.');
  ws.git('commit', '-qm', 'one');
  ws.put('a.py', 'print(2)\n');
  await openFile(page, 'a.py');
  await page.keyboard.press('Control+,');
  await page.locator('.settings-tab', { hasText: 'Keyboard' }).click();
  await page.getByRole('button', { name: /^Shortcut for Show Changes/ }).click();
  await page.keyboard.press('Control+Alt+KeyD');
  await expect(page.getByRole('button', { name: /^Shortcut for Show Changes/ })).toHaveText('Ctrl+Alt+D');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+Alt+KeyD');
  await expect(changesTab(page, 'a.py')).toBeVisible();
});

for (const engine of ['monaco', 'codemirror', 'ace'] as const)
  test(`${engine}: the editor’s own actions from the command bar`, async ({ api, launch, workspace: ws }) => {
    await api.settings((s) => {
      s.editor.engine = engine;
    });
    ws.put('a.py', 'one\ntwo\n');
    const page = await launch();
    await openFile(page, 'a.py');
    await expect(currentTabName(page)).toHaveText('a.py');
    await editorEnd(page);
    await page.keyboard.press('ArrowUp');
    await command(page, 'Toggle line comment');
    await page.keyboard.press('Control+KeyS');
    await expect.poll(() => ws.read('a.py')).toBe('one\n# two\n');
    await expect(statusItem(page, 'cursor')).toContainText('Ln 2');
  });
