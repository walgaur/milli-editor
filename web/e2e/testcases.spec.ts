// Test cases live in the open folder (.milli/tests/<file>.toml), so they go into git: they
// follow changes on disk, never overwrite one silently, say when they can't be read, and
// ones whose file is gone can be given to another file.
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from './fixtures';
import { ioMode, openFile, sel } from './helpers';

const casesFile = '.milli/tests/sum.py.toml';
const input = '.case-input-wrap textarea.case-input';

test('saved in the folder, in .milli/tests, which Files doesn’t show', async ({ workspace, launch }) => {
  workspace.put('sum.py', 'print(sum(map(int, input().split())))\n');
  const page = await launch();
  await openFile(page, 'sum.py');
  await ioMode(page, 'tests');
  await page.locator(input).fill('1 2\n');
  await expect
    .poll(() => fs.existsSync(path.join(workspace.dir, casesFile)) && workspace.read(casesFile))
    .toBe("[[case]]\ninput = '''\n1 2\n'''\n");
  await expect(page.locator('.case-where')).toHaveText('Saved in .milli/tests');
  // No count on the Tests tab: it read 1 for a file without tests (GitHub issue #1).
  await expect(page.locator('.io-mode-btn[data-mode="tests"]')).toHaveText('Tests');
  await expect(page.locator(sel.treeName, { hasText: '.milli' })).toHaveCount(0);
});

test('a change on disk (a git pull) shows in the panel', async ({ workspace, launch }) => {
  workspace.put('sum.py', 'print(1)\n');
  workspace.put(casesFile, "[[case]]\ninput = '1 2'\n");
  const page = await launch();
  await openFile(page, 'sum.py');
  await ioMode(page, 'tests');
  await expect(page.locator(input)).toHaveValue('1 2');
  workspace.put(casesFile, "[[case]]\ninput = '5 6'\n\n[[case]]\ninput = '7'\n");
  await expect(page.locator(input)).toHaveValue('5 6');
  await expect(page.locator('.case-tab')).toHaveCount(2);
});

test('edits made while the file changed on disk aren’t saved over it without asking', async ({ workspace, launch }) => {
  workspace.put('sum.py', 'print(1)\n');
  workspace.put(casesFile, "[[case]]\ninput = '1 2'\n");
  const page = await launch();
  await openFile(page, 'sum.py');
  await ioMode(page, 'tests');
  await expect(page.locator(input)).toHaveValue('1 2');
  await page.locator(input).fill('mine');
  workspace.put(casesFile, "[[case]]\ninput = 'theirs'\n"); // before the edit is saved
  const notice = page.locator('.case-notice');
  await expect(notice).toContainText('changed on disk');
  expect(workspace.read(casesFile)).toContain('theirs');
  await notice.getByRole('button', { name: 'Keep Mine' }).click();
  await expect.poll(() => workspace.read(casesFile)).toContain("input = 'mine'");
  await expect(notice).toBeHidden();
});

test('a file that can’t be read (a merge conflict) is reported and left alone', async ({ workspace, launch }) => {
  workspace.put('sum.py', 'print(1)\n');
  const conflicted = "[[case]]\n<<<<<<< HEAD\ninput = 'a'\n=======\ninput = 'b'\n>>>>>>> main\n";
  workspace.put(casesFile, conflicted);
  const page = await launch();
  await openFile(page, 'sum.py');
  await ioMode(page, 'tests');
  const notice = page.locator('.case-notice');
  await expect(notice).toContainText('merge conflict');
  await notice.getByRole('button', { name: 'Open It' }).click();
  await expect(page.locator(sel.tabName, { hasText: 'sum.py.toml' })).toBeVisible();
  expect(workspace.read(casesFile)).toBe(conflicted);

  workspace.put(casesFile, "[[case]]\ninput = 'b'\n"); // fixed by hand
  await openFile(page, 'sum.py');
  await expect(page.locator(input)).toHaveValue('b');
  await expect(notice).toBeHidden();
});

test('test cases whose file is gone are given to another file from Settings', async ({ workspace, launch }) => {
  workspace.put('new.py', 'print(1)\n');
  workspace.put('.milli/tests/old.py.toml', "[[case]]\ninput = 'kept'\n");
  const page = await launch();
  await page.keyboard.press('Control+Comma');
  await page.locator('.settings-tabs [role="tab"]', { hasText: 'Running' }).click();
  const row = page.locator('.orphan-row', { hasText: 'old.py' });
  await expect(row).toContainText('1 test case');
  await row.getByRole('button', { name: 'Move to a File…' }).click();
  await row.locator('.orphan-target').fill('new.py');
  await row.getByRole('button', { name: 'Move' }).click();
  await expect(page.locator('.orphan-empty')).toBeVisible();
  expect(workspace.read('.milli/tests/new.py.toml')).toContain("input = 'kept'");
  expect(fs.existsSync(path.join(workspace.dir, '.milli/tests/old.py.toml'))).toBe(false);
});

test('a note says what a case checks: saved with the case, shown on its tab', async ({ workspace, launch }) => {
  workspace.put('sum.py', 'print(1)\n');
  const page = await launch();
  await openFile(page, 'sum.py');
  await ioMode(page, 'tests');
  const note = page.locator('.case-note-input');
  await expect(note).toHaveAttribute('placeholder', 'Add a note…');
  await note.fill('ties keep\nthe input order');
  await expect
    .poll(() => fs.existsSync(path.join(workspace.dir, casesFile)) && workspace.read(casesFile))
    .toBe("[[case]]\nnote = '''\nties keep\nthe input order'''\n");
  await expect(page.locator('.case-tab.active')).toHaveAttribute('title', /ties keep\nthe input order$/);

  // Read back after a reload; a new case starts without one.
  await page.reload();
  await openFile(page, 'sum.py');
  await ioMode(page, 'tests');
  await expect(page.locator('.case-note-input')).toHaveValue('ties keep\nthe input order');
  await page.locator('.case-add').click();
  await expect(page.locator('.case-note-input')).toHaveValue('');
});

test('the line between Input and Expected output can be dragged', async ({ api, workspace, launch }) => {
  workspace.put('sum.py', 'print(1)\n');
  const page = await launch();
  await openFile(page, 'sum.py');
  await ioMode(page, 'tests');
  const inputCol = page.locator('.case-io > .case-col').first();
  const ioBox = await page.locator('.case-io').boundingBox();
  const before = (await inputCol.boundingBox())?.width ?? 0;
  const handle = await page.locator('.case-split').boundingBox();
  if (!ioBox || !handle) throw new Error('no case columns');
  expect(Math.abs(before - ioBox.width / 2)).toBeLessThan(2); // half each at first

  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + handle.width / 2 - ioBox.width * 0.2, handle.y + handle.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await inputCol.boundingBox())?.width ?? 0).toBeLessThan(before - ioBox.width * 0.15);
  await expect.poll(async () => (await api.call<{ caseSplit: number }>('GET', '/api/v1/state')).caseSplit).toBe(30);

  await page.locator('.case-split').dblclick();
  await expect.poll(async () => (await api.call<{ caseSplit: number }>('GET', '/api/v1/state')).caseSplit).toBe(50);
});
