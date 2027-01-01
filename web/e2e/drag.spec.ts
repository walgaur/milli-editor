// Dragging: each place a tab can be dropped on, floating windows, and that the keyboard is where
// the tab went. The rules in numbers are tested in dock/aim.test.ts.
import fs from 'node:fs';
import type { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import {
  codePanes,
  dragTo,
  dropOn,
  fileTab,
  keyboardSeen,
  openFile,
  openTerminal,
  panel,
  panelPane,
  panelTab,
  panesNow,
  runButton,
  sel,
  send,
  stopButton,
  tabNames,
} from './helpers';

const mark = (page: Page): Locator => page.locator('.drop-mark:visible');
const windows = (page: Page): Locator => page.locator('.pane.floating:visible');
const treeFile = (page: Page, name: string): Locator => page.locator(`.tree-row[data-path="${name}"]`);
const outputTitle = (page: Page): Locator => page.locator('.output-section .io-toggle');
const box = async (one: Locator) => (await one.boundingBox())!;
const tabsOf = (pane: Locator): Promise<string[]> => pane.locator('[role=tab] :is(.tab-name, .panel-name)').allTextContents();

test.beforeEach(async ({ app: page, workspace: ws }) => {
  for (const n of ['a.py', 'b.py', 'c.py']) ws.put(n, `print("${n}")\n`);
  await openFile(page, 'a.py');
  await openFile(page, 'b.py');
});

test('a tab goes between others, into a pane, beside it, or along a side of the page', { tag: '@quick' }, async ({ app: page }) => {
  await test.step('between the tabs of a row', async () => {
    const a = await box(fileTab(page, 'a.py'));
    await dragTo(page, panelTab(page, 'console'), a.x + a.width + 10, a.y + 10);
    await expect(mark(page)).toHaveCount(0); // the tabs make room instead
    await expect.poll(async () => (await box(fileTab(page, 'b.py'))).x).toBeGreaterThan(a.x + a.width + 60);
    await page.mouse.up();
    expect(await tabsOf(panelPane(page, 'console'))).toEqual(['a.py', 'Console', 'b.py']);
    await expect.poll(() => keyboardSeen(page)).toBe(true);
  });

  await test.step('into the middle of a pane', async () => {
    await dropOn(page, panelTab(page, 'console'), panelPane(page, 'input'), 0.5, 0.5);
    expect(await tabsOf(panelPane(page, 'input'))).toEqual(['Input', 'Tests', 'Console']);
  });

  await test.step('beside a pane: the outline says where', async () => {
    const code = await box(codePanes(page));
    await dragTo(page, panelTab(page, 'tests'), code.x + code.width / 2, code.y + code.height * 0.9);
    const outline = await box(mark(page));
    expect(Math.round(outline.y + outline.height)).toBe(Math.round(code.y + code.height));
    expect(outline.width).toBe(code.width);
    await page.mouse.up();
    const tests = await box(panelPane(page, 'tests'));
    expect(tests.width).toBe(code.width);
    expect(Math.abs(tests.height - outline.height)).toBeLessThan(2);
  });

  await test.step('along a whole side', async () => {
    const view = page.viewportSize()!;
    await dragTo(page, panelTab(page, 'tests'), view.width - 1, view.height / 2);
    await page.mouse.up();
    const tests = await box(panelPane(page, 'tests'));
    expect(tests.x + tests.width).toBe(view.width - 8);
    expect(tests.x).toBeGreaterThan((await box(panelPane(page, 'input'))).x);
  });

  await test.step('there again after a reload', async () => {
    const before = await panesNow(page);
    await page.waitForTimeout(600); // saved
    await page.reload();
    await expect.poll(() => panesNow(page)).toEqual(before);
  });
});

test('nothing happens on the top bar, outside the window, on its own pane, or with Esc', async ({ app: page }) => {
  const before = await panesNow(page);
  const input = panelTab(page, 'input');
  for (const [x, y] of [
    [700, 20],
    [700, -40],
    [-30, 300],
  ]) {
    await dragTo(page, input, x, y);
    await expect(mark(page)).toHaveCount(0);
    await page.mouse.up();
    expect(await panesNow(page)).toEqual(before);
  }
  await dropOn(page, input, panelPane(page, 'input'), 0.5, 0.5);
  expect(await panesNow(page)).toEqual(before);

  const code = await box(codePanes(page));
  await dragTo(page, input, code.x + code.width / 2, code.y + code.height / 2);
  await expect(mark(page)).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(mark(page)).toHaveCount(0);
  await expect(page.locator('.drag-ghost')).toHaveCount(0);
  await page.mouse.up();
  expect(await panesNow(page)).toEqual(before);
  // The keyboard works again.
  await panel(page, 'input');
  await page.keyboard.type('7');
  await expect(page.locator(sel.stdin)).toHaveValue('7');
});

test('Output and a result are pulled out, and go back', async ({ app: page }) => {
  await page.locator(sel.stdin).fill('x');
  await dropOn(page, outputTitle(page), codePanes(page), 0.5, 0.9);
  const output = panelPane(page, 'output');
  await expect(output).toHaveCount(1);
  await expect(panelPane(page, 'input').locator('.output-section')).toHaveCount(0);
  await runButton(page).click();
  await expect(output).toContainText('b.py');
  await page.waitForTimeout(600);
  await page.reload();
  await expect(panelPane(page, 'output')).toHaveCount(1);
  await expect(page.locator(sel.stdin)).toHaveValue('x');

  await test.step('dropped on Input, they are one panel again', async () => {
    await dropOn(page, panelTab(page, 'output'), panelPane(page, 'input'), 0.5, 0.5);
    await expect(panelTab(page, 'output')).toHaveCount(0);
    await expect(panelPane(page, 'input').locator('.output-section')).toBeVisible();
  });

  await test.step('a result by its verdict, and back by its menu', async () => {
    await panel(page, 'tests');
    await page.locator('.case-run').click();
    await expect(page.locator('.case-verdict')).toBeVisible();
    await dropOn(page, page.locator('.case-verdict-title'), codePanes(page), 0.9, 0.5);
    await expect(panelPane(page, 'result').locator('.case-verdict')).toBeVisible();
    await expect(panelPane(page, 'tests').locator('.case-verdict')).toHaveCount(0);
    await page.locator('.case-run').click();
    await expect(panelPane(page, 'result').locator('.case-verdict')).toBeVisible();
    await panelTab(page, 'result').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Back into Tests' }).click();
    await expect(panelPane(page, 'tests').locator('.case-verdict')).toBeVisible();
  });

  await test.step('without dragging: a right-click on its heading', async () => {
    await panel(page, 'input');
    await send(page, outputTitle(page), 'Bottom');
    await expect(panelPane(page, 'output')).toHaveCount(1);
  });
});

test('a file is dragged out of Files: a tab there, or a second view', async ({ app: page }) => {
  await dropOn(page, treeFile(page, 'c.py'), codePanes(page), 0.9, 0.5);
  await expect(codePanes(page)).toHaveCount(2);
  await expect(codePanes(page).last()).toContainText('c.py');
  await expect.poll(() => keyboardSeen(page)).toBe(true);
  await page.keyboard.type('#here');
  await expect(codePanes(page).last()).toContainText('#here');

  await dropOn(page, treeFile(page, 'b.py'), codePanes(page).last(), 0.5, 0.5);
  expect((await tabNames(page)).sort()).toEqual(['a.py', 'b.py', 'b.py', 'c.py']);
  // Only pressed, it opens as ever.
  await openFile(page, 'c.py');
  await expect(codePanes(page).last().locator('.tab.front')).toHaveText(/c\.py/);
});

test('floating windows: made with Shift, moved, resized, on top of each other, put back, closed', async ({ app: page }) => {
  const window = (name: 'tests' | 'input'): Locator => page.locator('.pane.floating', { has: panelTab(page, name) });
  await dragTo(page, panelTab(page, 'tests'), 500, 300);
  await page.keyboard.down('Shift');
  await expect(page.locator('.drop-mark.free')).toBeVisible();
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await expect(windows(page)).toHaveCount(1);
  await send(page, panelTab(page, 'input'), 'Floating');
  await expect(windows(page)).toHaveCount(2);
  const isOnTop = async (name: 'tests' | 'input') => {
    const z = (one: Locator) => one.evaluate((el) => Number(getComputedStyle(el).zIndex));
    return (await z(window(name))) > (await z(window(name === 'tests' ? 'input' : 'tests')));
  };
  expect(await isOnTop('input')).toBe(true);

  await test.step('moved by its heading, over everything', async () => {
    const was = await box(window('tests'));
    const tab = await box(panelTab(page, 'tests'));
    await dragTo(page, panelTab(page, 'tests'), tab.x + 30 + 60, tab.y + tab.height / 2 + 100);
    await page.mouse.up();
    const now = await box(window('tests'));
    expect([now.width, now.height]).toEqual([was.width, was.height]);
    expect(Math.abs(now.x - was.x - 60)).toBeLessThan(6);
    expect(Math.abs(now.y - was.y - 100)).toBeLessThan(6);
    expect(await isOnTop('tests')).toBe(true);
  });

  await test.step('resized by a corner and an edge', async () => {
    const was = await box(window('tests'));
    for (const [x, y, dx, dy] of [
      [was.x + was.width + 1, was.y + was.height + 1, 30, -20],
      [was.x - 2, was.y + 100, -40, 0],
    ]) {
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dx, y + dy, { steps: 4 });
      await page.mouse.up();
    }
    expect(await box(window('tests'))).toEqual({ x: was.x - 40, y: was.y, width: was.width + 70, height: was.height - 20 });
  });

  await test.step('all there after a reload, and in a smaller window', async () => {
    const before = await panesNow(page);
    await page.waitForTimeout(600);
    await page.reload();
    await expect.poll(() => panesNow(page)).toEqual(before);
    await page.setViewportSize({ width: 1000, height: 600 });
    for (const name of ['tests', 'input'] as const) await expect(panelTab(page, name)).toBeInViewport({ ratio: 1 });
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect.poll(() => panesNow(page)).toEqual(before);
  });

  await test.step('put back, and closed', async () => {
    await window('tests').getByRole('button', { name: 'Put back' }).click();
    await expect(windows(page)).toHaveCount(1);
    expect(await tabsOf(panelPane(page, 'console'))).toEqual(['Console', 'Tests']);
    await window('input').getByRole('button', { name: 'Close' }).click();
    await expect(windows(page)).toHaveCount(0);
    await expect.poll(() => keyboardSeen(page)).toBe(true);
  });

  await test.step('a file in a window is the current one, and runs', async () => {
    await send(page, fileTab(page, 'b.py'), 'Float');
    await expect(windows(page)).toContainText('print("b.py")');
    await page.keyboard.type('#');
    await expect(windows(page)).toContainText('#print("b.py")');
    await windows(page).getByRole('button', { name: 'Put back' }).click();
    expect(await tabNames(page)).toEqual(['a.py', 'b.py']);
  });
});

test('a terminal is dragged out of the drop-down and back into it; the shell goes on', async ({ app: page, api, workspace: ws }) => {
  await api.settings((s) => {
    s.terminal.shell = 'bash --norc --noprofile';
  });
  /** Typed again until the shell is there to take it. */
  const says = async (command: string, file: string, text: string) =>
    expect(async () => {
      await page.keyboard.type(`${command} > ${file}\n`);
      await expect.poll(() => (fs.existsSync(`${ws.dir}/${file}`) ? ws.read(file) : ''), { timeout: 800 }).toBe(text);
    }).toPass({ timeout: 15_000 });
  const inDrop = page.locator('.drop .terminal-tab');
  await page.keyboard.press('Control+Backquote');
  await expect(openTerminal(page)).toBeVisible();
  await says('x=5; echo $x', 'first', '5\n');
  await page.keyboard.press('Control+Shift+Backquote');
  await expect(inDrop).toHaveCount(2);

  const code = await box(codePanes(page));
  await dragTo(page, inDrop.first(), code.x + code.width / 2, code.y + code.height * 0.95);
  await page.mouse.up();
  await expect(inDrop).toHaveCount(1);
  await expect(openTerminal(page)).toHaveCount(2);
  await says('echo is-$x', 'second', 'is-5\n');

  await dropOn(page, page.locator('.dock > .pane .terminal-tab'), page.locator('.drop .pane'), 0.5, 0.5);
  await expect(inDrop).toHaveCount(2);
  await says('echo still-$x', 'third', 'still-5\n');
});

test('a drag while a program prints', async ({ app: page, workspace: ws }) => {
  ws.put('loop.py', 'import time\nfor i in range(600):\n    print("line", i, flush=True)\n    time.sleep(0.01)\n');
  await openFile(page, 'loop.py');
  await panel(page, 'console');
  await runButton(page).click();
  await expect(panelPane(page, 'console')).toContainText('line 3');
  const code = await box(codePanes(page));
  await dragTo(page, panelTab(page, 'console'), code.x + code.width / 2, code.y + code.height * 0.5);
  await page.mouse.move(code.x + code.width / 2, code.y + code.height * 0.95, { steps: 20 });
  await expect(mark(page)).toBeVisible();
  await page.mouse.up();
  const console_ = panelPane(page, 'console');
  expect((await box(console_)).width).toBe(code.width);
  const last = async () => Number([...(await console_.innerText()).matchAll(/line (\d+)/g)].at(-1)?.[1] ?? 0);
  const then = await last();
  await expect.poll(last).toBeGreaterThan(then);
  await stopButton(page).click();
});
