// Autosave (Settings → Editor): a moment after the last change, when focus leaves the file
// or the window, or off.
import { expect, test } from './fixtures';
import { editorEnd, openFile } from './helpers';

test('after a delay: saved a moment after typing stops', async ({ api, workspace, launch }) => {
  workspace.put('a.py', 'print(1)\n');
  await api.settings((s) => {
    s.editor.autoSave = 'delay';
    s.editor.autoSaveDelay = 300;
  });
  const page = await launch();
  await openFile(page, 'a.py');
  await editorEnd(page);
  await page.keyboard.type('# typed');
  await expect.poll(() => workspace.read('a.py')).toContain('# typed');
  await expect(page.locator('.tab.unsaved')).toHaveCount(0);
});

test('when focus leaves: saved on switching to another file, not before', async ({ api, workspace, launch }) => {
  workspace.put('a.py', 'print(1)\n');
  workspace.put('b.py', 'print(2)\n');
  await api.settings((s) => {
    s.editor.autoSave = 'focus';
  });
  const page = await launch();
  await openFile(page, 'b.py');
  await openFile(page, 'a.py');
  await editorEnd(page);
  await page.keyboard.type('# typed');
  await page.waitForTimeout(1500);
  expect(workspace.read('a.py')).not.toContain('# typed');
  await expect(page.locator('.tab.unsaved')).toHaveCount(1);

  await page.locator('.tab', { hasText: 'b.py' }).click();
  await expect.poll(() => workspace.read('a.py')).toContain('# typed');
  await expect(page.locator('.tab.unsaved')).toHaveCount(0);
});

test('off: nothing is saved until Ctrl+S', async ({ api, workspace, launch }) => {
  workspace.put('a.py', 'print(1)\n');
  await api.settings((s) => {
    s.editor.autoSave = 'off';
  });
  const page = await launch();
  await openFile(page, 'a.py');
  await editorEnd(page);
  await page.keyboard.type('# typed');
  await page.waitForTimeout(1500);
  expect(workspace.read('a.py')).not.toContain('# typed');
  await page.keyboard.press('Control+s');
  await expect.poll(() => workspace.read('a.py')).toContain('# typed');
});

test('the setting is in Settings → Editor', async ({ api, launch }) => {
  await api.settings((s) => {
    s.editor.autoSave = 'delay';
  });
  const page = await launch();
  await page.locator('.top-btn[aria-label="Settings"]').click();
  await page.locator('.settings-tab', { hasText: 'Editor' }).click();
  const row = page.locator('.settings-row', { hasText: 'Autosave' }).first();
  await expect(row.locator('.segment.active')).toHaveText('After a delay');
  const saved = page.waitForResponse((r) => r.url().endsWith('/api/v1/settings') && r.request().method() === 'PUT');
  await row.getByRole('button', { name: 'When focus leaves' }).click();
  await saved;
  expect((await api.call<{ editor: { autoSave: string } }>('GET', '/api/v1/settings')).editor.autoSave).toBe('focus');
});
