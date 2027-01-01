// Only one page holds the editor at a time; "Use here" moves the session with its unsaved
// work; pages without the editor can't change files.

import { expect, test } from './fixtures';
import { editorEnd, ioMode, openFile, sel } from './helpers';
import { server } from './servers';

test('one editor at a time, and "Use here" moves the session', async ({ app: A, workspace, context, browser }) => {
  workspace.put('a.cpp', 'int main() {}\n');
  workspace.put('b.py', 'print(1)\n');
  workspace.put('c.txt', 'notes\n');
  workspace.put('.milli/tests/b.py.toml', "[[case]]\ninput = '1'\n\n[[case]]\ninput = '2'\n");
  await A.reload();
  await expect(A.locator(sel.editorUp)).toBeVisible();

  await openFile(A, 'a.cpp');
  await openFile(A, 'b.py');
  await ioMode(A, 'tests');
  await A.locator('.case-pill', { hasText: /^2$/ }).click();
  await openFile(A, 'a.cpp');
  await editorEnd(A);
  await A.keyboard.type('\n// typed in A');
  await expect(A.locator('.tab.unsaved')).toBeVisible();
  await ioMode(A, 'input');
  await A.locator(sel.stdin).fill('5\n1 2 3 4 5');

  const base = server().link;

  // A second tab in the same browser is refused.
  const B = await context.newPage();
  await B.goto(base);
  await expect(B.locator(sel.elsewhere)).toBeVisible();
  await expect(B.locator(sel.editorUp)).toHaveCount(0);

  // Another browser (an incognito window, as far as Milli knows) signs in first, and is asked
  // before Milli is taken away from this one: Cancel leaves everything as it was.
  const other = await browser.newContext();
  const C = await other.newPage();
  await C.goto(base);
  await C.locator('.sign-in-form button[type="submit"]').click(); // no password
  await expect(C.locator('.sign-in-ask')).toBeVisible();
  await C.getByRole('button', { name: 'Cancel' }).click();
  await expect(C.locator('.sign-in-form')).toBeVisible();
  await other.close();
  await expect(A.locator(sel.editorUp)).toBeVisible();

  // A page without the editor can't change anything.
  const status = await B.evaluate(async () => {
    const r = await fetch('/api/v1/fs/file', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-Milli-Page': 'not-the-editor' },
      body: JSON.stringify({ path: 'c.txt', content: 'overwritten', baseVersion: '' }),
    });
    return r.status;
  });
  expect(status).toBe(409);
  expect(workspace.read('c.txt')).toBe('notes\n');

  // Use here: the session moves, with open files, the unsaved edit, the active file, STDIN
  // and each file's picked test case.
  await B.locator(`${sel.elsewhere} .btn`).click();
  await expect(B.locator(sel.editorUp)).toBeVisible();
  await expect(A.locator(sel.elsewhere)).toBeVisible();
  await expect(B.locator(sel.tabName)).toHaveText(['a.cpp', 'b.py']);
  await expect(B.locator('.tab.unsaved .tab-name')).toHaveText(['a.cpp']);
  await expect(B.locator('.tab.active .tab-name')).toHaveText('a.cpp');
  await expect(B.locator(sel.stdin)).toHaveValue('5\n1 2 3 4 5');
  expect(B.url()).not.toContain('here');
  await B.locator('.tab', { hasText: 'b.py' }).click();
  await ioMode(B, 'tests');
  await expect(B.locator('.case-pill.active')).toHaveText('2');
  await B.locator('.tab', { hasText: 'a.cpp' }).click();
  await ioMode(B, 'input');

  // The moved edit is real: saving writes it.
  await B.keyboard.press('Control+s');
  await expect.poll(() => workspace.read('a.cpp')).toContain('// typed in A');

  // Closing the old tab doesn't warn: its edits moved.
  const dialogs: string[] = [];
  A.on('dialog', (d) => dialogs.push(d.type()));
  await A.close({ runBeforeUnload: true });
  expect(dialogs).toEqual([]);

  // Reloading keeps the editor; after closing it, a new tab gets the editor at once.
  await B.reload();
  await expect(B.locator(sel.editorUp)).toBeVisible();
  await B.close({ runBeforeUnload: true });
  const D = await context.newPage();
  await D.goto(base);
  await expect(D.locator(sel.editorUp)).toBeVisible();
});
