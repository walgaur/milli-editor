// The dock: panes side by side, panels put where one likes, and that all of it is there again
// after a reload.
import type { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import {
  changesTab,
  chord,
  closeTab,
  currentTabName,
  dividerLeftOf,
  fileTab,
  openFile,
  panel,
  panelPane,
  panelTab,
  runButton,
  sel,
  stopButton,
  tabNames,
  topButton,
} from './helpers';

const codePanes = (page: Page): Locator => page.locator('.pane.editor-area:visible');

/** Picks where a tab goes, in its right-click menu. */
async function send(page: Page, tab: Locator, where: string): Promise<void> {
  await tab.click({ button: 'right' });
  await page.locator(`.menu-picture[aria-label="${where}"]`).click();
}

/** Every pane that can be seen: its tabs (the one in front marked), where it is and how big. */
const panesNow = (page: Page): Promise<string[]> =>
  page.locator('.pane:visible').evaluateAll((panes) =>
    panes
      .map((p) => {
        const r = p.getBoundingClientRect();
        const names = [...p.querySelectorAll('[role=tab]')].map(
          (t) => `${t.querySelector('.tab-name, .panel-name')?.textContent}${t.classList.contains('front') ? '*' : ''}`,
        );
        return `${[r.x, r.y, r.width, r.height].map(Math.round).join(' ')}: ${names.join(' ')}`;
      })
      .sort(),
  );

/** The keyboard is somewhere in the dock, in a pane that can be seen. */
const keyboardSeen = (page: Page): Promise<boolean> =>
  page.evaluate(() => {
    const at = document.activeElement;
    return !!at?.closest('.pane') && at.getClientRects().length > 0;
  });

async function dragBy(page: Page, handle: Locator, dx: number, dy = 0): Promise<void> {
  const b = (await handle.boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2 + dx, b.y + b.height / 2 + dy, { steps: 6 });
  await page.mouse.up();
}

test('panes, panels, sizes and tabs are there again after a reload', { tag: '@quick' }, async ({ app: page, workspace: ws }) => {
  for (const n of ['a.py', 'b.py', 'c.py']) ws.put(n, `# ${n}\n`);
  for (const n of ['a.py', 'b.py', 'c.py']) await openFile(page, n);
  await send(page, fileTab(page, 'b.py'), 'Split right');
  await expect(codePanes(page)).toHaveCount(2);
  await send(page, panelTab(page, 'tests'), 'Bottom');
  await dragBy(page, await dividerLeftOf(page, panelPane(page, 'input')), -60);
  await panel(page, 'console');
  const before = await panesNow(page);
  expect(before).toHaveLength(5);
  await expect(currentTabName(page)).toHaveText('b.py');
  await page.waitForTimeout(600); // saved
  await page.reload();
  await expect(codePanes(page)).toHaveCount(2);
  await expect.poll(() => panesNow(page)).toEqual(before);
  await expect(currentTabName(page)).toHaveText('b.py');
  await expect(codePanes(page).filter({ has: fileTab(page, 'c.py') })).toContainText('# c.py');
  await expect(codePanes(page).filter({ has: fileTab(page, 'b.py') })).toContainText('# b.py');
  await expect.poll(() => keyboardSeen(page)).toBe(true);
});

test('the layout of an older Milli is taken over', async ({ api, launch }) => {
  await api.call('PATCH', '/api/v1/state', { layout: '', explorerHidden: true, ioPanelWidth: 500, ioMode: 'console' });
  const page = await launch();
  await expect(panelTab(page, 'console')).toHaveClass(/front/);
  await expect(page.locator(sel.files)).toBeHidden();
  expect((await panelPane(page, 'console').boundingBox())!.width).toBe(500);
});

test('another folder keeps the panels where they are, and shows its own files', async ({ app: page, api, workspace: ws }) => {
  ws.put('a.py', '1\n');
  ws.put('sub/z.py', '2\n');
  await openFile(page, 'a.py');
  await send(page, panelTab(page, 'tests'), 'Left');
  const tests = async () => Math.round((await panelPane(page, 'tests').boundingBox())!.x);
  const at = await tests();
  await page.waitForTimeout(600);
  await api.call('PUT', '/api/v1/workspace', { path: `${ws.dir}/sub` });
  await page.reload();
  await expect(page.locator(sel.treeName, { hasText: 'z.py' })).toBeVisible();
  expect(await tabNames(page)).toEqual([]);
  expect(await tests()).toBe(at);
});

for (const engine of ['monaco', 'codemirror', 'ace'] as const) {
  test(`${engine}: Ctrl+\\ shows the file beside itself; what's typed is in both`, async ({ api, workspace: ws, launch }) => {
    ws.put('two.py', 'one\n');
    await api.settings((s) => {
      s.editor.engine = engine;
    });
    const page = await launch();
    await openFile(page, 'two.py');
    await expect(codePanes(page)).toContainText('one');
    await chord(page, 'Control', 'Backslash');
    await expect(codePanes(page)).toHaveCount(2);
    await page.keyboard.type('zwei');
    for (const at of [0, 1]) await expect(codePanes(page).nth(at)).toContainText('zwei');
    // One closed: the file stays open, with its edits, and nothing is asked.
    await closeTab(page);
    await expect(codePanes(page)).toHaveCount(1);
    await expect(codePanes(page)).toContainText('zwei');
    await expect.poll(() => keyboardSeen(page)).toBe(true);
    await page.keyboard.type('drei');
    await expect(codePanes(page)).toContainText('drei');
  });
}

test('the gaps between panes: dragged, with the arrow keys, double-clicked, and pushed until a pane folds', async ({ app: page }) => {
  const run = panelPane(page, 'input');
  const width = async (pane: Locator) => Math.round((await pane.boundingBox())!.width);
  const edge = await dividerLeftOf(page, run);
  const start = await width(run);
  await dragBy(page, edge, -100);
  await expect.poll(() => width(run)).toBe(start + 100);
  await edge.press('ArrowRight');
  await expect.poll(() => width(run)).toBe(start + 84);

  await edge.dblclick();
  await expect.poll(async () => Math.abs((await width(run)) - (await width(codePanes(page))))).toBeLessThanOrEqual(1);

  await dragBy(page, edge, 2000);
  await expect(run).toHaveAttribute('data-folded', 'upright');
  await dragBy(page, edge, -300);
  await expect(run).toHaveAttribute('data-folded', '');
});

test('the keyboard is always in a pane that can be seen', async ({ app: page, workspace: ws }) => {
  ws.git('init', '-q');
  for (const n of ['a.py', 'b.py']) ws.put(n, 'print(1)\n');
  ws.git('add', '-A');
  ws.git('commit', '-q', '-m', 'first');
  ws.put('a.py', 'print(2)\n');
  const seen = async (what: string) => expect.poll(() => keyboardSeen(page), { message: what }).toBe(true);
  await openFile(page, 'a.py');
  await openFile(page, 'b.py');
  await seen('a file opened');

  await page.keyboard.press('Control+Shift+M');
  await expect(page.locator('.pane:visible')).toHaveCount(1);
  await seen('a pane fills the window');
  await page.keyboard.press('Control+Shift+M');
  await expect(page.locator('.pane:visible')).toHaveCount(3);
  await seen('the others are back');

  await panel(page, 'input');
  await seen('a panel');
  await panelPane(page, 'input').getByRole('button', { name: 'Fold' }).click();
  await expect(panelPane(page, 'input')).toHaveAttribute('data-folded', 'upright');
  await seen('its pane folded');

  await panel(page, 'tests');
  await seen('opened again');
  await panelTab(page, 'tests').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Hide' }).click();
  await expect(panelTab(page, 'tests')).toHaveCount(0);
  await seen('a panel hidden');

  await fileTab(page, 'a.py').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Show Changes' }).click();
  await expect(page.locator('.diff-grid')).toBeVisible();
  await seen('changes');
  await page.keyboard.press('Escape');
  await expect(changesTab(page, 'a.py')).toHaveCount(0);
  await expect(currentTabName(page)).toHaveText('a.py');
  await seen('and back to the file');

  await closeTab(page);
  await closeTab(page);
  await expect(page.locator('.start-title')).toBeVisible();
  await topButton(page, 'Files').click();
  await expect(page.locator(sel.files)).toBeHidden();
  await topButton(page, 'Files').click();
  await expect(page.locator(sel.files)).toBeVisible();
});

test('Input and Tests both in view: one run fills both', { tag: '@quick' }, async ({ app: page, workspace: ws }) => {
  const output = panelPane(page, 'input');
  const verdicts = page.locator('.case-pill');
  ws.put('add.cpp', '#include <iostream>\nint main() { int n; std::cin >> n; std::cout << n + 1; }\n');
  ws.put('.milli/tests/add.cpp.toml', "[[case]]\ninput = '1'\nexpected = '2'\n\n[[case]]\ninput = '5'\nexpected = '7'\n");
  ws.put('slow.py', 'import time\ninput()\nprint("started", flush=True)\ntime.sleep(60)\n');
  await send(page, panelTab(page, 'tests'), 'Bottom');
  await openFile(page, 'add.cpp');
  await page.locator(sel.stdin).fill('41');
  await expect(verdicts).toHaveCount(2);

  await runButton(page).click();
  await expect(verdicts.nth(0)).toHaveAttribute('data-verdict', 'pass');
  await expect(verdicts.nth(1)).toHaveAttribute('data-verdict', 'fail');
  await expect(output).toContainText('42');

  await test.step('wide and low, a case has its result beside it; Input has Output beside it', async () => {
    const beside = async (one: string, other: string) => {
      const a = (await page.locator(one).boundingBox())!;
      const b = (await page.locator(other).boundingBox())!;
      return b.x >= a.x + a.width && Math.abs(a.y - b.y) < 8;
    };
    await expect.poll(() => beside('.case-card', '.case-result')).toBe(true);
    await expect(page.locator('.case-verdict')).toBeInViewport({ ratio: 1 });
    await send(page, panelTab(page, 'input'), 'Bottom');
    await expect.poll(() => beside('.stdin-section', '.output-section')).toBe(true);
    await send(page, panelTab(page, 'input'), 'Right');
    await expect.poll(() => beside('.stdin-section', '.output-section')).toBe(false);
  });

  await test.step('it does not compile: both say so', async () => {
    ws.put('add.cpp', 'int main() { return x; }\n');
    await expect(codePanes(page)).toContainText('return x');
    await runButton(page).click();
    await expect(output.locator('.output-section .run-status')).toHaveText('Compilation error');
    await expect(panelPane(page, 'tests')).toContainText(/compil/i);
  });

  await test.step('Stop ends all of it', async () => {
    await openFile(page, 'slow.py');
    await page.locator(sel.stdin).fill('x');
    await runButton(page).click();
    await expect(output).toContainText('started');
    await stopButton(page).click();
    await expect(stopButton(page)).toHaveCount(0);
    await expect(runButton(page)).toBeEnabled();
  });
});
