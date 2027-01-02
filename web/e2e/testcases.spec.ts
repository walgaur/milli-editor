// Test cases live in the open folder (.milli/tests/<file>.toml), so they go into git: they
// follow changes on disk, never overwrite one silently, say when they can't be read, and
// ones whose file is gone can be given to another file.
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from './fixtures';
import { currentTab, fileTab, openFile, panel, panelDot, panelPane, panelTab, runButton, runEnded, sel } from './helpers';

const casesFile = '.milli/tests/sum.py.toml';
const input = 'textarea.case-input';
const pill = (page: import('@playwright/test').Page, n: number) => page.locator('.case-pill', { hasText: new RegExp(`^${n}$`) });

test('saved in the folder, in .milli/tests, which Files doesn’t show', { tag: '@quick' }, async ({ workspace, launch }) => {
  workspace.put('sum.py', 'print(sum(map(int, input().split())))\n');
  const page = await launch();
  await openFile(page, 'sum.py');
  await panel(page, 'tests');
  await page.locator(input).fill('1 2\n');
  await expect
    .poll(() => fs.existsSync(path.join(workspace.dir, casesFile)) && workspace.read(casesFile))
    .toBe("format = 1\n\n[[case]]\ninput = '''\n1 2\n'''\n");
  // Where they're kept is in the case's ⋯ menu, with a way to open the file.
  await page.locator('.case-more').click();
  await expect(page.locator('.context-menu')).toContainText('Saved in .milli/tests/sum.py.toml');
  await page.keyboard.press('Escape');
  // No count on the Tests tab: it read 1 for a file without tests (GitHub issue #1).
  await expect(panelTab(page, 'tests')).toHaveText('Tests');
  await expect(page.locator(sel.treeName, { hasText: '.milli' })).toHaveCount(0);
});

test('Tests has the keyboard from the first press on its name', async ({ app: page, workspace }) => {
  workspace.put('sum.py', 'print(1)\n');
  let read = (): void => {};
  const asked = new Promise<void>((go) => {
    read = go;
  });
  await page.route('**/api/v1/cases?*', async (route) => {
    await asked;
    await route.continue();
  });
  await openFile(page, 'sum.py');
  await page.locator('.pane.editor-area .pane-body').click();
  await panelTab(page, 'tests').click();
  await expect(page.locator('.cases-view'), 'not in the code any more').toBeFocused();
  read();
  await expect(page.locator(input)).toBeFocused();

  // Its Run is switched off while it runs.
  await page.locator('.case-run').click();
  await expect(page.locator(input)).toBeFocused();
});

test('a change on disk (a git pull) shows in the panel', async ({ workspace, launch }) => {
  workspace.put('sum.py', 'print(1)\n');
  workspace.put(casesFile, "[[case]]\ninput = '1 2'\n");
  const page = await launch();
  await openFile(page, 'sum.py');
  await panel(page, 'tests');
  await expect(page.locator(input)).toHaveValue('1 2');
  workspace.put(casesFile, "[[case]]\ninput = '5 6'\n\n[[case]]\ninput = '7'\n");
  await expect(page.locator(input)).toHaveValue('5 6');
  await expect(page.locator('.case-pill')).toHaveCount(2);
});

test('edits made while the file changed on disk aren’t saved over it without asking', async ({ workspace, launch }) => {
  workspace.put('sum.py', 'print(1)\n');
  workspace.put(casesFile, "[[case]]\ninput = '1 2'\n");
  const page = await launch();
  await openFile(page, 'sum.py');
  await panel(page, 'tests');
  await expect(page.locator(input)).toHaveValue('1 2');
  await page.locator(input).fill('mine');
  workspace.put(casesFile, "[[case]]\ninput = 'theirs'\n"); // before the edit is saved
  const notice = page.locator('.case-notice');
  await expect(notice).toHaveAttribute('data-kind', 'changed');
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
  await panel(page, 'tests');
  const notice = page.locator('.case-notice');
  await expect(notice).toHaveAttribute('data-kind', 'unreadable');
  await notice.getByRole('button', { name: 'Open It' }).click();
  await expect(page.locator(sel.tabName, { hasText: 'sum.py.toml' })).toBeVisible();
  expect(workspace.read(casesFile)).toBe(conflicted);

  workspace.put(casesFile, "[[case]]\ninput = 'b'\n"); // fixed by hand
  await openFile(page, 'sum.py');
  await expect(page.locator(input)).toHaveValue('b');
  await expect(notice).toBeHidden();
});

test('cases that couldn’t be loaded are never replaced by a made-up one', async ({ api, workspace, launch }) => {
  workspace.put('sum.py', 'print(1)\n');
  workspace.put('other.py', 'print(2)\n');
  const three = "[[case]]\ninput = 'a'\n\n[[case]]\ninput = 'b'\n\n[[case]]\ninput = 'c'\n";
  workspace.put(casesFile, three);
  const page = await launch();
  await openFile(page, 'other.py');
  await openFile(page, 'sum.py');
  await panel(page, 'input');
  await page.locator(sel.stdin).fill('my stdin');
  await panel(page, 'tests');
  await pill(page, 2).click();
  await expect.poll(async () => JSON.stringify(await api.call('GET', '/api/v1/state'))).toContain('"case":1');

  const requests = '**/api/v1/cases?path=*';
  await page.route(requests, (r) => r.abort());
  await page.reload();
  const notice = page.locator('.case-notice');
  await expect(notice).toHaveAttribute('data-kind', 'failed');
  await expect(notice).toContainText("Couldn't load the test cases");
  await expect(page.locator(input)).toBeHidden();
  await notice.getByRole('button', { name: 'Try Again' }).click(); // still no answer
  await expect(notice).toBeVisible();
  await page.waitForTimeout(1000); // longer than a save waits
  expect(workspace.read(casesFile)).toBe(three);

  await page.unroute(requests);
  await notice.getByRole('button', { name: 'Try Again' }).click();
  await expect(notice).toBeHidden();
  await expect(page.locator(input)).toHaveValue('b'); // the one picked before the reload

  // Coming back to the file tries again too.
  await page.route(requests, (r) => r.abort());
  await page.reload();
  await expect(notice).toHaveAttribute('data-kind', 'failed');
  await page.unroute(requests);
  await fileTab(page, 'other.py').click();
  await fileTab(page, 'sum.py').click();
  await expect(page.locator(input)).toHaveValue('b');
  expect(workspace.read(casesFile)).toBe(three);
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
  await panel(page, 'tests');
  const note = page.locator('.case-note-input');
  const addNote = page.getByRole('button', { name: 'Add a note' });
  // No note: no box, just "+ Note" after the input and expected output.
  await expect(note).toBeHidden();
  await expect(addNote).toBeVisible();
  const order = await page.locator('.case-fields .case-field-label').allTextContents();
  expect(order.slice(0, 2)).toEqual(['Input', 'Expected output']);
  await addNote.click();
  await expect(note).toBeFocused();
  await expect(note).toHaveAttribute('aria-label', 'Note');
  await note.fill('ties keep\nthe input order');
  await expect
    .poll(() => fs.existsSync(path.join(workspace.dir, casesFile)) && workspace.read(casesFile))
    .toBe("format = 1\n\n[[case]]\nnote = '''\nties keep\nthe input order'''\n");
  await expect(page.locator('.case-pill.active')).toHaveAttribute('title', /ties keep\nthe input order$/);

  // Read back after a reload; a new case starts without one.
  await page.reload();
  await openFile(page, 'sum.py');
  await panel(page, 'tests');
  await expect(page.locator('.case-note-input')).toHaveValue('ties keep\nthe input order');
  await page.locator('.case-add').click();
  await expect(page.locator('.case-note-input')).toBeHidden();
  await expect(addNote).toBeVisible();
  // Opened and left empty: back to "+ Note".
  await addNote.click();
  await page.locator('textarea.case-input').click();
  await expect(page.locator('.case-note-input')).toBeHidden();
});

test('a case’s input and expected output take the editor’s line shortcuts', async ({ workspace, launch }) => {
  workspace.put('sum.py', 'print(1)\n');
  const page = await launch();
  await openFile(page, 'sum.py');
  await panel(page, 'tests');
  for (const box of [input, 'textarea.case-expected']) {
    await page.locator(box).fill('first\nsecond');
    await page.locator(box).evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(0, 0));
    await page.keyboard.press('Alt+ArrowDown'); // move line down
    await expect(page.locator(box)).toHaveValue('second\nfirst');
  }
});

test('a case’s pill is dotted with its own last result: green passed, red failed', async ({ workspace, launch }) => {
  workspace.put('double.py', 'print(int(input()) * 2)\n');
  workspace.put('.milli/tests/double.py.toml', "[[case]]\ninput = '1'\nexpected = '2'\n\n[[case]]\ninput = '2'\nexpected = '5'\n");
  const page = await launch();
  await openFile(page, 'double.py');
  await panel(page, 'tests');
  const result = (n: number) => pill(page, n).getAttribute('data-verdict');
  const testsDot = panelDot(page, 'tests');

  // Nothing has run: hollow dots, no count, no dot on the Tests tab.
  expect([await result(1), await result(2)]).toEqual(['none', 'none']);
  await expect(testsDot).toBeHidden();

  // Run all: case 1 passes (green), case 2 fails (red); the Tests tab says one failed.
  await page.keyboard.press('Control+Enter');
  await expect(pill(page, 1)).toHaveAttribute('data-verdict', 'pass');
  await expect(pill(page, 2)).toHaveAttribute('data-verdict', 'fail');
  const dot = (n: number) =>
    pill(page, n)
      .locator('.case-dot')
      .evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(await dot(1)).not.toBe(await dot(2));
  await expect(page.locator('.case-summary')).toHaveText(/^1 \/ 2/);
  await expect(testsDot).toHaveClass(/error/);

  // A new case hasn't run: a hollow dot.
  await page.locator('.case-add').click();
  await expect(pill(page, 3)).toHaveAttribute('data-verdict', 'none');

  // A result is the run's: editing the case afterwards doesn't change it. Case 2 failed
  // (4, not 5); typing the right expected output keeps it red, marked outdated, until it runs again.
  await pill(page, 2).click();
  await expect(page.locator('.case-verdict.bad')).toContainText('Wrong answer');
  await page.locator('textarea.case-expected').fill('4');
  await expect(pill(page, 2)).toHaveAttribute('data-verdict', 'fail');
  await expect(page.locator('.case-outdated')).toBeVisible();
  await page.locator(input).fill('3');
  await expect(pill(page, 2)).toHaveAttribute('data-verdict', 'fail');

  // Run runs only the selected case: only its result changes.
  await page.locator('.case-run').click();
  await expect(pill(page, 2)).toHaveAttribute('data-verdict', 'fail'); // 6, not 4
  await expect(page.locator('.case-outdated')).toHaveCount(0);
  // The difference: the expected line, then the program's.
  await expect(page.locator('.case-box.stdout .case-line.exp')).toHaveText(/4$/);
  await expect(page.locator('.case-box.stdout .case-line.got')).toHaveText(/6$/);
  await page.locator('textarea.case-expected').fill('6');
  await page.locator('.case-run').click();
  await expect(pill(page, 2)).toHaveAttribute('data-verdict', 'pass');
  await expect(page.locator('.case-verdict.ok')).toContainText('Passed');
  expect([await result(1), await result(3)]).toEqual(['pass', 'none']);
});

test('the pills stay on one row that scrolls sideways; the count shows them all', async ({ api, workspace, launch }) => {
  workspace.put('a.py', 'print(1)\n');
  let file = '';
  for (let i = 1; i <= 14; i++) file += `[[case]]\ninput = '${i}'\n\n`;
  workspace.put('.milli/tests/a.py.toml', file);
  const page = await launch();
  await openFile(page, 'a.py');
  await panel(page, 'tests');
  const rows = () => page.locator('.case-pill').evaluateAll((els) => new Set(els.map((e) => (e as HTMLElement).offsetTop)).size);
  expect(await rows()).toBe(1); // never stacked onto more rows
  const row = page.locator('.case-pills');
  expect(await row.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  // The last case selected: scrolled into view.
  await page.locator('.case-add').click();
  await expect(page.locator('.case-pill.active')).toBeInViewport();
  expect(await row.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);

  // The count shows them all, wrapped; again folds them back. Remembered.
  const summary = page.locator('.case-summary');
  await summary.click();
  await expect.poll(rows).toBeGreaterThan(1);
  await expect.poll(async () => (await api.call<{ casesAllShown: boolean }>('GET', '/api/v1/state')).casesAllShown).toBe(true);
  await summary.click();
  await expect.poll(rows).toBe(1);
  await expect.poll(async () => (await api.call<{ casesAllShown: boolean }>('GET', '/api/v1/state')).casesAllShown).toBe(false);
});

test('a case’s boxes start a few lines tall and drag taller, for every case and after a reload', async ({ api, workspace, launch }) => {
  workspace.put('a.py', 'print(1)\n');
  workspace.put('.milli/tests/a.py.toml', "[[case]]\ninput = ''\n\n[[case]]\ninput = '1'\n");
  await api.call('PATCH', '/api/v1/state', { caseHeights: { note: 0, input: 0, expected: 0 } });
  const page = await launch();
  await openFile(page, 'a.py');
  await panel(page, 'tests');
  const box = page.locator(input);
  const height = async () => (await box.boundingBox())?.height ?? 0;
  const lineHeight = await box.evaluate((el) => Number.parseFloat(getComputedStyle(el).lineHeight));
  // Empty, it's still three lines tall (not one).
  expect(await height()).toBeGreaterThanOrEqual(3 * lineHeight);
  const start = await height();

  // Its grip (the bottom-right corner) drags it taller.
  const b = await box.boundingBox();
  if (!b) throw new Error('no box');
  await page.mouse.move(b.x + b.width - 3, b.y + b.height - 3);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width - 3, b.y + b.height + 117, { steps: 6 });
  await page.mouse.up();
  await expect.poll(height).toBeGreaterThan(start + 100);
  const dragged = Math.round(await height());
  await expect
    .poll(async () => (await api.call<{ caseHeights: { input: number } }>('GET', '/api/v1/state')).caseHeights.input)
    .toBe(dragged);

  // Typing doesn't shrink it back; another case has the same height; so does a reload.
  await box.fill('1 2\n');
  expect(Math.round(await height())).toBe(dragged);
  await pill(page, 2).click();
  expect(Math.round(await height())).toBe(dragged);
  await page.reload();
  await openFile(page, 'a.py');
  await panel(page, 'tests');
  await expect.poll(async () => Math.round(await height())).toBe(dragged);
});

test('the case and its result share the panel: a handle between them, each folds, all remembered', async ({ api, workspace, launch }) => {
  workspace.put('say.py', 'print("got")\n');
  workspace.put('.milli/tests/say.py.toml', "[[case]]\nnote = 'says it'\ninput = '1'\nexpected = 'want'\n");
  await api.call('PATCH', '/api/v1/state', { casePanel: { cardHeight: 0, cardFolded: false, resultFolded: false } });
  const page = await launch();
  await page.setViewportSize({ width: 1280, height: 900 });
  await openFile(page, 'say.py');
  await panel(page, 'tests');
  const handle = page.locator('.case-split');
  const card = page.locator('.case-card');
  const result = page.locator('.case-result');
  const saved = async () =>
    (await api.call<{ casePanel: { cardHeight: number; cardFolded: boolean; resultFolded: boolean } }>('GET', '/api/v1/state')).casePanel;
  // No result yet: nothing to share.
  await expect(handle).toBeHidden();
  await page.keyboard.press('Control+Enter');
  await expect(page.locator('.case-verdict.bad')).toBeVisible();
  await expect(handle).toBeVisible();

  // The result fills the panel down to its bottom.
  const scroll = (await page.locator('.cases-scroll').boundingBox())!;
  const res = (await result.boundingBox())!;
  expect(Math.abs(res.y + res.height - (scroll.y + scroll.height - 14))).toBeLessThan(3);

  // Dragging the handle up gives the result more room; remembered, and kept after a reload.
  const before = (await card.boundingBox())!.height;
  const h = (await handle.boundingBox())!;
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  await page.mouse.move(h.x + h.width / 2, h.y - 120, { steps: 6 });
  await page.mouse.up();
  const dragged = Math.round((await card.boundingBox())!.height);
  expect(dragged).toBeLessThan(before - 100);
  await expect.poll(async () => (await saved()).cardHeight).toBe(dragged);
  await page.reload();
  await openFile(page, 'say.py');
  await panel(page, 'tests');
  await page.keyboard.press('Control+Enter');
  await expect(page.locator('.case-verdict.bad')).toBeVisible();
  await expect.poll(async () => Math.round((await card.boundingBox())!.height)).toBe(dragged);
  // A double-click gives the card back the height its boxes make.
  await handle.dblclick();
  await expect.poll(async () => (await saved()).cardHeight).toBe(0);

  // The card folds to one line: its number and note, ⋯ and Run (which still runs it).
  await page.getByRole('button', { name: 'Fold the case to one line' }).click();
  await expect(page.locator(input)).toBeHidden();
  await expect(page.locator('.case-folded-title')).toHaveText(/Case 1\s*says it/);
  expect((await card.boundingBox())!.height).toBeLessThan(60);
  await expect(handle).toBeHidden();
  await expect.poll(async () => (await saved()).cardFolded).toBe(true);
  await page.locator('.case-run').click();
  await expect(page.locator('.case-verdict.bad')).toBeVisible();
  await page.getByRole('button', { name: 'Show the case' }).click();
  await expect(page.locator(input)).toBeVisible();

  // The result folds to its verdict.
  await page.getByRole('button', { name: 'Fold the output' }).click();
  await expect(page.locator('.case-box.stdout')).toBeHidden();
  await expect(page.locator('.case-verdict.bad')).toBeVisible();
  await expect(handle).toBeHidden();
  await expect.poll(async () => (await saved()).resultFolded).toBe(true);
  await page.getByRole('button', { name: 'Show the output' }).click();
  await expect(page.locator('.case-box.stdout')).toBeVisible();
  await expect.poll(async () => (await saved()).resultFolded).toBe(false);
});

test('Run pressed while the cases are still loading runs them', async ({ workspace, launch }) => {
  workspace.put('echo.py', 'print(input())\n');
  workspace.put('.milli/tests/echo.py.toml', "[[case]]\ninput = 'one'\nexpected = 'one'\n");
  const page = await launch();
  await openFile(page, 'echo.py');
  await panel(page, 'tests');
  await page.keyboard.press('Control+Enter'); // at once: the cases are being read
  await expect(page.locator('.case-pill').first()).toHaveAttribute('data-verdict', 'pass');
});

test('Copy copies the output as shown', async ({ workspace, launch }) => {
  workspace.put('echo.py', 'import sys\nprint("out " + input())\nprint("err", file=sys.stderr)\n');
  workspace.put('.milli/tests/echo.py.toml', "[[case]]\ninput = 'case one'\n");
  const page = await launch();
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await openFile(page, 'echo.py');
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText());

  // Input mode: the program's output.
  await panel(page, 'input');
  await page.locator(sel.stdin).fill('typed');
  await page.keyboard.press('Control+Enter');
  await expect(panelPane(page, 'input')).toContainText('out typed');
  await page.locator('.output-section .output-copy').click();
  // Two pipes: "err" may come before the first line's end.
  await expect.poll(clipboard).toContain('out typed');
  await expect.poll(clipboard).toContain('err');

  // Tests: the selected case's output (once the first run has ended: its output can come
  // before it does, and a file runs once at a time).
  await runEnded(page);
  await panel(page, 'tests');
  await page.keyboard.press('Control+Enter');
  await expect(page.locator('.case-pill').first()).not.toHaveAttribute('data-verdict', /none|queued|running/);
  // Each stream in its own box, each with its own Copy.
  await page.locator('.case-box.stdout .case-copy').click();
  await expect.poll(clipboard).toBe('out case one\n');
  await page.locator('.case-box.stderr .case-copy').click();
  await expect.poll(clipboard).toBe('err\n');

  // The case's own fields have Copy too; an empty one's is off.
  await page.getByRole('button', { name: 'Copy the input' }).click();
  await expect.poll(clipboard).toBe('case one');
  await page.getByRole('button', { name: 'Add a note' }).click();
  await expect(page.getByRole('button', { name: 'Copy the note' })).toBeDisabled();
  await page.locator('.case-note-input').fill('why');
  await page.getByRole('button', { name: 'Copy the note' }).click();
  await expect.poll(clipboard).toBe('why');
});

test('an empty expected output expects no output', async ({ workspace, launch }) => {
  workspace.put('maybe.py', 'n = int(input())\nif n:\n    print(n)\n');
  workspace.put('.milli/tests/maybe.py.toml', "[[case]]\ninput = '5'\n\n[[case]]\ninput = '0'\n");
  const page = await launch();
  await openFile(page, 'maybe.py');
  await panel(page, 'tests');
  await page.keyboard.press('Control+Enter');
  await expect(pill(page, 1)).toHaveAttribute('data-verdict', 'fail'); // printed 5, expected nothing
  await expect(pill(page, 2)).toHaveAttribute('data-verdict', 'pass'); // printed nothing
  await pill(page, 1).click();
  await expect(page.locator('.case-box.stdout .case-line.got')).toHaveText(/5$/); // what it printed, marked
  await expect(page.locator('.case-box.stdout .case-line.exp')).toHaveCount(0); // nothing expected
});

test('a wrong answer far down scrolls only the output to it, not the panel around it', async ({ workspace, launch }) => {
  workspace.put('many.py', 'for i in range(200):\n    print("x" * 300 if i == 150 else i)\n');
  const expected = Array.from({ length: 200 }, (_, i) => String(i)).join('\n');
  workspace.put('.milli/tests/many.py.toml', `[[case]]\nexpected = '''\n${expected}\n'''\n`);
  const page = await launch();
  await page.setViewportSize({ width: 900, height: 380 }); // a short window: a short Tests panel
  await openFile(page, 'many.py');
  await panel(page, 'tests');
  await page.keyboard.press('Control+Enter');
  await expect(page.locator('.case-pill').first()).toHaveAttribute('data-verdict', 'fail');
  // The output box scrolls to the first wrong line (line 151)...
  const lineInBox = () =>
    page.evaluate(() => {
      const box = document.querySelector('.case-box.stdout .case-box-body')?.getBoundingClientRect();
      const line = document.querySelector('.case-diff .case-line.first')?.getBoundingClientRect();
      return !!box && !!line && line.top >= box.top && line.top < box.bottom;
    });
  await expect.poll(lineInBox).toBe(true);
  // ...and nothing around it moves: the panel can't be scrolled back by hand (overflow: hidden).
  expect(await page.locator('.cases-view').evaluate((e) => e.scrollTop)).toBe(0);
  await expect(panelTab(page, 'tests')).toBeInViewport();
});

test('in a short Tests panel, a run brings its verdict into view', async ({ workspace, launch }) => {
  workspace.put('echo.py', 'print(input())\n');
  workspace.put('.milli/tests/echo.py.toml', "[[case]]\ninput = 'seven'\nexpected = 'eight'\n");
  const page = await launch();
  const inPanel = async (selector: string) => {
    const panel = (await panelPane(page, 'input').boundingBox())!;
    const box = await page.locator(selector).boundingBox();
    return !!box && box.height > 0 && box.y >= panel.y - 1 && box.y + box.height <= panel.y + panel.height + 1;
  };
  // Beside the code; and below it, in a narrow window.
  for (const [width, height] of [
    [900, 600],
    [900, 380],
    [740, 600],
    [740, 380],
  ]) {
    await page.setViewportSize({ width, height });
    await openFile(page, 'echo.py');
    await panel(page, 'tests');
    await page.locator('.cases-scroll').evaluate((el) => (el.scrollTop = 0));
    await page.keyboard.press('Control+Enter');
    await expect(page.locator('.case-pill').first()).toHaveAttribute('data-verdict', 'fail');
    await expect.poll(() => inPanel('.case-verdict.bad')).toBe(true);
    // The case is still there, above it.
    await page.locator(input).scrollIntoViewIfNeeded();
    await expect(page.locator(input)).toBeInViewport();
  }
});

test('a case that runs past the time limit is stopped as "Time limit exceeded"; the next one still runs', async ({
  api,
  workspace,
  launch,
}) => {
  await api.settings((s) => {
    s.limits.timeLimitSec = 2; // starting Python on a busy computer can take a second
  });
  workspace.put('loop.py', "import sys\nif sys.stdin.read().strip() == 'loop':\n    while True:\n        pass\nprint('ok')\n");
  workspace.put('.milli/tests/loop.py.toml', "[[case]]\ninput = 'loop'\n\n[[case]]\ninput = 'quick'\nexpected = 'ok'\n");
  const page = await launch();
  await openFile(page, 'loop.py');
  await panel(page, 'tests');
  await page.keyboard.press('Control+Enter');
  await expect(pill(page, 1)).toHaveAttribute('data-verdict', 'error', { timeout: 15_000 });
  await expect(pill(page, 2)).toHaveAttribute('data-verdict', 'pass');
  await pill(page, 1).click();
  await expect(page.locator('.case-verdict')).toContainText('Time limit exceeded');
});

test('a compile error shows when one case is run again', async ({ workspace, launch }) => {
  workspace.put('hi.cpp', '#include <cstdio>\nint main() {\n  puts("hi");\n}\n');
  workspace.put('.milli/tests/hi.cpp.toml', "[[case]]\ninput = 'a'\nexpected = 'hi'\n\n[[case]]\ninput = 'b'\nexpected = 'hi'\n");
  const page = await launch();
  await openFile(page, 'hi.cpp');
  await panel(page, 'tests');
  await page.keyboard.press('Control+Enter');
  await expect(pill(page, 2)).toHaveAttribute('data-verdict', 'pass');

  await page.locator(sel.editorArea).click({ position: { x: 300, y: 60 } });
  await page.keyboard.press('Control+End');
  await page.keyboard.type('oops');
  await pill(page, 2).click();
  await page.locator('.case-run').click();
  await expect(page.locator('.case-verdict')).toContainText('Compilation error');
  await expect(page.locator('.case-box.compiler')).toContainText('oops');
  await expect(pill(page, 1)).toHaveAttribute('data-verdict', 'pass'); // from before
});

test('a click on a case or a file counts while the list around it changes', async ({ workspace, launch }) => {
  workspace.put('fast.py', 'print(input())\n');
  workspace.put('.milli/tests/fast.py.toml', Array.from({ length: 40 }, (_, i) => `[[case]]\ninput = '${i + 1}'\n`).join('\n'));
  for (let i = 0; i < 8; i++) workspace.put(`m${i}.txt`, 'x\n');
  const page = await launch();
  await openFile(page, 'fast.py');
  await panel(page, 'tests');
  await expect(page.locator('.case-pill')).toHaveCount(40);
  /** Pressed as long as a person's click, on something that changes meanwhile. */
  const press = async (target: import('@playwright/test').Locator): Promise<void> => {
    let box = await target.boundingBox();
    for (let i = 0; !box && i < 20; i++) box = await target.boundingBox(); // it was just being drawn again
    if (!box) throw new Error('not on screen');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(90);
    await page.mouse.up();
  };

  await page.keyboard.press('Control+Enter');
  await expect(page.locator('.case-pill[data-verdict="running"]')).toHaveCount(1);
  for (const n of [3, 1, 4, 2, 5]) {
    await press(pill(page, n));
    await expect(pill(page, n)).toHaveClass(/\bactive\b/, { timeout: 500 });
  }
  // The clicks were made during the run, not after it.
  await expect(page.locator('.case-pill[data-verdict="running"]')).toHaveCount(1);
  await runButton(page).click(); // stops it
  await expect(page.locator('.case-pill[data-verdict="running"]')).toHaveCount(0);

  // A build making files: the tree changes all the time.
  let made = 0;
  const build = setInterval(() => workspace.put(`z-out-${made++}.o`, 'x'), 60);
  try {
    for (let i = 0; i < 8; i++) {
      await press(page.locator(sel.treeRow).filter({ has: page.locator(sel.treeName, { hasText: new RegExp(`^m${i}\\.txt$`) }) }));
      await expect(currentTab(page)).toContainText(`m${i}.txt`, { timeout: 1000 });
    }
  } finally {
    clearInterval(build);
  }
  // And nothing is left undrawn: the last file made shows.
  await page.locator('.tree').evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await expect(page.locator(sel.treeName, { hasText: 'z-out-9.o' })).toBeVisible();
});

test('a deleted case can be put back', async ({ workspace, launch }) => {
  workspace.put('sum.py', 'print(1)\n');
  workspace.put(casesFile, "[[case]]\ninput = 'one'\n\n[[case]]\ninput = 'two'\n\n[[case]]\ninput = 'three'\n");
  const page = await launch();
  await openFile(page, 'sum.py');
  await panel(page, 'tests');
  await pill(page, 2).click({ button: 'right' });
  await page.locator('.context-menu').getByText('Delete Case').click();
  await expect(page.locator('.case-pill')).toHaveCount(2);
  await expect.poll(() => workspace.read(casesFile)).not.toContain('two');
  const note = page.locator('.toast', { hasText: 'Case 2 deleted' });
  await note.getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('.case-pill')).toHaveCount(3);
  await expect(pill(page, 2)).toHaveClass(/\bactive\b/);
  await expect(page.locator(input)).toHaveValue('two');
  await expect(note).toHaveCount(0);
  await expect.poll(() => workspace.read(casesFile)).toMatch(/one.*two.*three/s);

  // Left alone, the offer goes by itself.
  await page.locator('.case-more').click();
  await page.locator('.context-menu').getByText('Delete Case').click();
  await expect(note).toBeVisible();
  await page.mouse.move(5, 5);
  await expect(note).toHaveCount(0, { timeout: 12_000 });
  await expect(page.locator('.case-pill')).toHaveCount(2);
});
