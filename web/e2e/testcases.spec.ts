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
  // Where they're kept is in the case's ⋯ menu, with a way to open the file.
  await page.locator('.case-more').click();
  await expect(page.locator('.context-menu')).toContainText('Saved in .milli/tests/sum.py.toml');
  await page.keyboard.press('Escape');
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
  await ioMode(page, 'tests');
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
  await expect(note).toHaveAttribute('placeholder', 'What does this case check?');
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

test('a case tab is coloured by its own last result: green passed, red failed', async ({ workspace, launch }) => {
  workspace.put('double.py', 'print(int(input()) * 2)\n');
  workspace.put('.milli/tests/double.py.toml', "[[case]]\ninput = '1'\nexpected = '2'\n\n[[case]]\ninput = '2'\nexpected = '5'\n");
  const page = await launch();
  await openFile(page, 'double.py');
  await ioMode(page, 'tests');
  const tab = (n: number) => page.locator('.case-tab', { hasText: `Case ${n}` });
  const result = (n: number) => tab(n).getAttribute('data-verdict');

  // Nothing has run: no colours.
  expect([await result(1), await result(2)]).toEqual(['none', 'none']);

  // Run all: case 1 passes (green), case 2 fails (red).
  await page.keyboard.press('Control+Enter');
  await expect(tab(1)).toHaveAttribute('data-verdict', 'pass');
  await expect(tab(2)).toHaveAttribute('data-verdict', 'fail');
  const colour = (n: number) => tab(n).evaluate((el) => getComputedStyle(el).color);
  expect(await colour(1)).not.toBe(await colour(2));
  await expect(page.locator('.case-summary')).toHaveText(/^1\/2 passed/);

  // A new case is neutral, and the summary says it hasn't run.
  await page.locator('.case-add').click();
  await expect(tab(3)).toHaveAttribute('data-verdict', 'none');
  await expect(page.locator('.case-summary')).toContainText('1 not run');

  // A result is the run's: editing the case afterwards doesn't change it. Case 2 failed
  // (4, not 5); typing the right expected output keeps it red until it runs again.
  await tab(2).click();
  await page.locator('.case-expected-view').click();
  await page.locator('textarea.case-expected').fill('4');
  await page.locator(input).click();
  await expect(tab(2)).toHaveAttribute('data-verdict', 'fail');
  await expect(page.locator('.case-changed')).toContainText('changed since it ran');
  await page.locator(input).fill('3');
  await expect(tab(2)).toHaveAttribute('data-verdict', 'fail');

  // ▶ Run runs only the selected case: only its result changes.
  await page.locator('.case-run').click();
  await expect(tab(2)).toHaveAttribute('data-verdict', 'fail'); // 6, not 4
  await expect(page.locator('.case-changed')).toHaveCount(0);
  await page.locator('.case-expected-view').click(); // a wrong answer shows the differences; a click edits
  await page.locator('textarea.case-expected').fill('6');
  await page.locator('.case-run').click();
  await expect(tab(2)).toHaveAttribute('data-verdict', 'pass');
  expect([await result(1), await result(3)]).toEqual(['pass', 'none']);
});

test('case tabs stay on one row and scroll sideways', async ({ workspace, launch }) => {
  workspace.put('a.py', 'print(1)\n');
  let file = '';
  for (let i = 1; i <= 14; i++) file += `[[case]]\ninput = '${i}'\n\n`;
  workspace.put('.milli/tests/a.py.toml', file);
  const page = await launch();
  await openFile(page, 'a.py');
  await ioMode(page, 'tests');
  const tops = await page.locator('.case-tab').evaluateAll((els) => new Set(els.map((e) => (e as HTMLElement).offsetTop)).size);
  expect(tops).toBe(1); // never stacked onto more rows
  const row = page.locator('.case-tabs');
  expect(await row.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  // The last case selected: scrolled into view.
  await page.locator('.case-add').click();
  await expect(page.locator('.case-tab.active')).toBeInViewport();
  expect(await row.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
});

test('Copy in the output header copies the output as shown', async ({ workspace, launch }) => {
  workspace.put('echo.py', 'import sys\nprint("out " + input())\nprint("err", file=sys.stderr)\n');
  workspace.put('.milli/tests/echo.py.toml', "[[case]]\ninput = 'case one'\n");
  const page = await launch();
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await openFile(page, 'echo.py');
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText());

  // Input mode: the program's output.
  await ioMode(page, 'input');
  await page.locator(sel.stdin).fill('typed');
  await page.keyboard.press('Control+Enter');
  await expect(page.locator('.iopanel')).toContainText('out typed');
  await page.locator('.io-view[data-mode="io"] .output-copy').click();
  await expect.poll(clipboard).toContain('out typed\n');
  expect(await clipboard()).toContain('err\n');

  // Tests: the selected case's output (once the first run has ended: its output can come
  // before it does, and a file runs once at a time).
  await expect(page.locator('.btn-run.running')).toHaveCount(0);
  await ioMode(page, 'tests');
  await page.keyboard.press('Control+Enter');
  await expect(page.locator('.case-tab').first()).not.toHaveAttribute('data-verdict', /none|queued|running/);
  await page.locator('.io-view[data-mode="io"] .output-copy').click();
  // stdout and stderr arrive in whatever order the program wrote them: both are there.
  await expect.poll(clipboard).toContain('out case one');
  expect(await clipboard()).toContain('err');
});

test('an empty expected output expects no output', async ({ workspace, launch }) => {
  workspace.put('maybe.py', 'n = int(input())\nif n:\n    print(n)\n');
  workspace.put('.milli/tests/maybe.py.toml', "[[case]]\ninput = '5'\n\n[[case]]\ninput = '0'\n");
  const page = await launch();
  await openFile(page, 'maybe.py');
  await ioMode(page, 'tests');
  await page.keyboard.press('Control+Enter');
  const tab = (n: number) => page.locator('.case-tab', { hasText: `Case ${n}` });
  await expect(tab(1)).toHaveAttribute('data-verdict', 'fail'); // printed 5, expected nothing
  await expect(tab(2)).toHaveAttribute('data-verdict', 'pass'); // printed nothing
  await expect(page.locator('.case-diff-summary')).not.toBeEmpty(); // says what differs
});

test('a wrong answer far down scrolls only the output to it, not the panel around it', async ({ workspace, launch }) => {
  workspace.put('many.py', 'for i in range(200):\n    print("x" * 300 if i == 150 else i)\n');
  const expected = Array.from({ length: 200 }, (_, i) => String(i)).join('\n');
  workspace.put('.milli/tests/many.py.toml', `[[case]]\nexpected = '''\n${expected}\n'''\n`);
  const page = await launch();
  await page.setViewportSize({ width: 900, height: 380 }); // a short window: a short Tests panel
  await openFile(page, 'many.py');
  await ioMode(page, 'tests');
  await page.keyboard.press('Control+Enter');
  await expect(page.locator('.case-tab').first()).toHaveAttribute('data-verdict', 'fail');
  // The output box scrolls to the first wrong line (line 151)...
  const lineInBox = () =>
    page.evaluate(() => {
      const box = document.querySelector('.cases-body')?.getBoundingClientRect();
      const line = document.querySelector('.case-lines.actual .case-line.first')?.getBoundingClientRect();
      return !!box && !!line && line.top >= box.top && line.top < box.bottom;
    });
  await expect.poll(lineInBox).toBe(true);
  // ...and nothing around it moves: the panel can't be scrolled back by hand (overflow: hidden).
  expect(await page.locator('aside.test-cases').evaluate((e) => e.scrollTop)).toBe(0);
  await expect(page.locator('.io-mode-btn[data-mode="tests"]')).toBeInViewport();
});

test('a short Tests panel still shows the case’s header and input, and the output’s verdict', async ({ workspace, launch }) => {
  workspace.put('echo.py', 'print(input())\n');
  workspace.put('.milli/tests/echo.py.toml', "[[case]]\ninput = 'seven'\nexpected = 'eight'\n");
  const page = await launch();
  await page.setViewportSize({ width: 900, height: 600 }); // the panel goes below the editor
  await openFile(page, 'echo.py');
  await ioMode(page, 'tests');
  await page.keyboard.press('Control+Enter');
  await expect(page.locator('.case-tab').first()).toHaveAttribute('data-verdict', 'fail');
  const inPanel = async (selector: string) => {
    const panel = (await page.locator('aside.iopanel').boundingBox())!;
    const box = await page.locator(selector).boundingBox();
    return !!box && box.height > 0 && box.y >= panel.y - 1 && box.y + box.height <= panel.y + panel.height + 1;
  };
  for (const s of ['.case-run', '.run-status.error', '.case-lines.actual .case-line.first'])
    expect([s, await inPanel(s)]).toEqual([s, true]);
  await expect(page.locator(input)).toBeInViewport();

  // Shorter still: the two headers (Run, and the verdict) stay.
  await page.setViewportSize({ width: 900, height: 380 });
  await expect.poll(() => inPanel('.run-status.error')).toBe(true);
  await expect.poll(() => inPanel('.case-run')).toBe(true);
});
