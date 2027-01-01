// Autosave (Settings → Editor): a moment after the last change, when focus leaves the file
// or the window, or off.
import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { currentTabName, editorEnd, fileTab, openFile, statusItem, topButton, unsavedTabs } from './helpers';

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
  await expect(unsavedTabs(page)).toHaveCount(0);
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
  await expect(unsavedTabs(page)).toHaveCount(1);

  await fileTab(page, 'b.py').click();
  await expect.poll(() => workspace.read('a.py')).toContain('# typed');
  await expect(unsavedTabs(page)).toHaveCount(0);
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

test('a read-only file is not saved, and says so once', async ({ api, workspace, launch }) => {
  workspace.put('a.py', 'print(1)\n');
  const file = path.join(workspace.dir, 'a.py');
  fs.chmodSync(file, 0o444);
  await api.settings((s) => {
    s.editor.autoSave = 'delay';
    s.editor.autoSaveDelay = 300;
  });
  const page = await launch();
  await openFile(page, 'a.py');
  await editorEnd(page);
  const notice = page.locator('.notice-bar:not(.case-notice, .board-notice)');
  for (const text of ['x', 'y']) {
    await page.keyboard.type(text);
    await expect(notice).toContainText("read-only, so your changes aren't saved");
    await page.waitForTimeout(600);
  }
  await expect(page.locator('.toast')).toHaveCount(0);
  await expect(unsavedTabs(page)).toHaveCount(1);
  expect(workspace.read('a.py')).toBe('print(1)\n');

  // With the edits undone there's nothing to say.
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  await expect(unsavedTabs(page)).toHaveCount(0);
  await expect(notice).toBeHidden();

  // Writable again: the next change is saved.
  await page.keyboard.type('# z');
  await expect(notice).toBeVisible();
  fs.chmodSync(file, 0o644);
  await page.keyboard.type('z');
  await expect.poll(() => workspace.read('a.py')).toContain('# zz');
  await expect(notice).toBeHidden();
});

test('a read-only file saved as it is left says so too', async ({ api, workspace, launch }) => {
  workspace.put('a.py', 'print(1)\n');
  workspace.put('b.py', 'print(2)\n');
  fs.chmodSync(path.join(workspace.dir, 'a.py'), 0o444);
  await api.settings((s) => {
    s.editor.autoSave = 'focus';
  });
  const page = await launch();
  await openFile(page, 'b.py');
  await openFile(page, 'a.py');
  await editorEnd(page);
  await page.keyboard.type('x');
  await fileTab(page, 'b.py').click();
  await expect(page.locator('.toast')).toContainText('a.py is read-only');
  await fileTab(page, 'a.py').click();
  await expect(page.locator('.notice-bar:not(.case-notice, .board-notice)')).toContainText('read-only');
});

test('the setting is in Settings → Editor', async ({ api, launch }) => {
  await api.settings((s) => {
    s.editor.autoSave = 'delay';
  });
  const page = await launch();
  await topButton(page, 'Settings').click();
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
  await expect(statusItem(page, 'cursor')).toBeVisible(); // it's loaded: that download doesn't count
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
  await expect(unsavedTabs(page)).toHaveCount(0);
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
  await expect(currentTabName(page)).toHaveText('b.py');
  expect(workspace.read('b.py')).not.toContain('# typed');
  await expect.poll(() => workspace.read('b.py'), { timeout: 8000 }).toContain('# typed');
  await expect(unsavedTabs(page)).toHaveCount(0);
});

/** The server does what's asked at `url` at once; its answer waits until the returned function is called. */
async function holdAnswers(page: Page, url: string, method: string): Promise<() => void> {
  let send: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    send = resolve;
  });
  await page.route(url, async (route) => {
    if (route.request().method() !== method) return route.continue();
    const response = await route.fetch();
    await held;
    await route.fulfill({ response });
  });
  return send;
}

test('a file renamed while it is being saved, and edited while it is renamed', async ({ api, workspace, launch }) => {
  workspace.put('a.py', 'print(1)\n');
  const exists = (name: string): boolean => fs.existsSync(path.join(workspace.dir, name));
  await api.settings((s) => {
    s.editor.autoSave = 'off';
  });
  const page = await launch();
  await openFile(page, 'a.py');
  await editorEnd(page);
  await page.keyboard.type('# first');
  const sendSaved = await holdAnswers(page, '**/api/v1/fs/file', 'PUT');
  const sendRenamed = await holdAnswers(page, '**/api/v1/fs/rename', 'POST');
  await page.keyboard.press('Control+s');
  await expect.poll(() => workspace.read('a.py')).toContain('# first');

  await page.locator('.tree-row', { hasText: /^a\.py/ }).click({ button: 'right' });
  await page.locator('.menu-item', { hasText: /^Rename$/ }).click();
  await page.locator('.tree-input').fill('b.py');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  expect(exists('b.py')).toBe(false); // the save first
  sendSaved();
  await expect.poll(() => exists('b.py')).toBe(true);

  // Until the answer is here, the old name is a deleted file: its bar is above the text.
  await expect(page.getByText('File was deleted on disk')).toBeVisible();
  await page.locator('.editor-area').click({ position: { x: 300, y: 300 } });
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' second');
  await page.keyboard.press('Control+s');
  await page.waitForTimeout(300);
  sendRenamed();
  await expect(currentTabName(page)).toHaveText('b.py');
  await expect.poll(() => workspace.read('b.py')).toContain('# first second');
  await expect(unsavedTabs(page)).toHaveCount(0);
  await expect(page.getByText('Saving…')).toHaveCount(0);
  expect(exists('a.py')).toBe(false);
});
