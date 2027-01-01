// Autosave (Settings → Editor): a moment after the last change, when focus leaves the file
// or the window, or off.
import { expect, test } from './fixtures';
import { editorEnd, openFile } from './helpers';

test('after a delay: saved a moment after typing stops', { tag: '@quick' }, async ({ api, workspace, launch }) => {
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

// After a save, the page checks the file on disk without downloading it again: the server
// answers "not modified" for the version it just saved.
test("a save doesn't download the file back", async ({ api, workspace, launch }) => {
  workspace.put('a.py', 'print(1)\n');
  await api.settings((s) => {
    s.editor.autoSave = 'off';
  });
  const page = await launch();
  await openFile(page, 'a.py');
  await expect(page.locator('.status-cursor')).toBeVisible(); // it's loaded: that download doesn't count
  const reads: number[] = [];
  page.on('response', (r) => {
    if (r.url().includes('/api/v1/fs/file?path=a.py')) reads.push(r.status());
  });
  await editorEnd(page);
  await page.keyboard.type('# typed');
  await page.keyboard.press('Control+s');
  await expect.poll(() => workspace.read('a.py')).toContain('# typed');
  await expect.poll(() => reads.length, { timeout: 5000 }).toBeGreaterThan(0); // the check after the change on disk
  expect(reads.every((s) => s === 304)).toBe(true);
  await expect(page.locator('.tab.unsaved')).toHaveCount(0);
});

test('a save waiting when the file is renamed happens under the new name', async ({ api, workspace, launch }) => {
  workspace.put('a.py', 'print(1)\n');
  await api.settings((s) => {
    s.editor.autoSave = 'delay';
    s.editor.autoSaveDelay = 2500;
  });
  const page = await launch();
  await openFile(page, 'a.py');
  await editorEnd(page);
  await page.keyboard.type('# typed');
  // Renamed before the delay is up.
  await page.locator('.tree-row', { hasText: /^a\.py/ }).click({ button: 'right' });
  await page.locator('.menu-item', { hasText: /^Rename$/ }).click();
  await page.locator('.tree-input').fill('b.py');
  await page.keyboard.press('Enter');
  await expect(page.locator('.tab.active .tab-name')).toHaveText('b.py');
  expect(workspace.read('b.py')).not.toContain('# typed');
  await expect.poll(() => workspace.read('b.py'), { timeout: 8000 }).toContain('# typed');
  await expect(page.locator('.tab.unsaved')).toHaveCount(0);
});
