// Only one page holds the editor at a time; "Use here" moves the session with its unsaved
// work; pages without the editor can't change files.

import { expect, test } from './fixtures';
import { currentTabName, editorEnd, fileTab, openFile, panel, sel, unsavedTabs } from './helpers';
import { server } from './servers';

test('one editor at a time, and "Use here" moves the session', async ({ app: A, workspace, context, browser }) => {
  workspace.put('a.cpp', 'int main() {}\n');
  workspace.put('b.py', 'print(1)\n');
  workspace.put('c.txt', 'notes\n');
  workspace.put('.milli/tests/b.py.toml', "[[case]]\ninput = '1'\n\n[[case]]\ninput = '2'\n");
  await A.reload();
  await expect(A.locator(sel.topbar)).toBeVisible();

  await openFile(A, 'a.cpp');
  await openFile(A, 'b.py');
  await panel(A, 'tests');
  await A.locator('.case-pill', { hasText: /^2$/ }).click();
  await openFile(A, 'a.cpp');
  await editorEnd(A);
  await A.keyboard.type('\n// typed in A');
  await expect(unsavedTabs(A)).toBeVisible();
  await panel(A, 'input');
  await A.locator(sel.stdin).fill('5\n1 2 3 4 5');

  const base = server().link;

  // A second tab in the same browser is refused.
  const B = await context.newPage();
  await B.goto(base);
  await expect(B.locator(sel.elsewhere)).toBeVisible();
  await expect(B.locator(sel.topbar)).toHaveCount(0);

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
  await expect(A.locator(sel.topbar)).toBeVisible();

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
  await expect(B.locator(sel.topbar)).toBeVisible();
  await expect(A.locator(sel.elsewhere)).toBeVisible();
  await expect(B.locator(sel.tabName)).toHaveText(['a.cpp', 'b.py']);
  await expect(unsavedTabs(B).locator(sel.tabName)).toHaveText(['a.cpp']);
  await expect(currentTabName(B)).toHaveText('a.cpp');
  await expect(B.locator(sel.stdin)).toHaveValue('5\n1 2 3 4 5');
  expect(B.url()).not.toContain('here');
  await fileTab(B, 'b.py').click();
  await panel(B, 'tests');
  await expect(B.locator('.case-pill.active')).toHaveText('2');
  await fileTab(B, 'a.cpp').click();
  await panel(B, 'input');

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
  await expect(B.locator(sel.topbar)).toBeVisible();
  await B.close({ runBeforeUnload: true });
  const D = await context.newPage();
  await D.goto(base);
  await expect(D.locator(sel.topbar)).toBeVisible();
});

// The hand-over can fail (Milli restarts, the network): the text is still in the old tab, which
// says so and can send it again.
test('unsaved edits that couldn’t be moved can be sent again', async ({ app: A, workspace, context }) => {
  workspace.put('a.txt', 'one\n');
  await A.reload();
  await openFile(A, 'a.txt');
  await editorEnd(A);
  await A.keyboard.type('typed in A');
  await expect(unsavedTabs(A)).toBeVisible();
  await A.route('**/handoff', (route) => route.abort());

  const B = await context.newPage();
  await B.goto(server().link);
  await B.locator(`${sel.elsewhere} .btn`).click();
  await expect(B.locator(sel.topbar)).toBeVisible();
  const again = A.getByRole('button', { name: 'Try again' });
  await expect(again).toBeFocused();
  await again.click(); // still no luck
  await expect(again).toBeFocused();
  await expect(A.locator('.open-elsewhere-note')).toContainText("couldn't be moved");
  await expect(unsavedTabs(B)).toHaveCount(0);

  await A.unroute('**/handoff');
  await again.click();
  await expect(again).toHaveCount(0);
  await expect(A.locator('.open-elsewhere-note')).toHaveCount(0);
  await expect(unsavedTabs(B).locator(sel.tabName)).toHaveText(['a.txt']);
  await B.keyboard.press('Control+s');
  await expect.poll(() => workspace.read('a.txt')).toContain('typed in A');

  // Nothing is only in the old tab any more: closing it doesn't warn.
  const dialogs: string[] = [];
  A.on('dialog', (d) => dialogs.push(d.type()));
  await A.close({ runBeforeUnload: true });
  expect(dialogs).toEqual([]);
});
