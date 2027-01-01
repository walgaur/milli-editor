// The Layout menu: ready-made layouts, someone's own, and the table of places; the same in
// Settings and the command bar; the top bar hidden; and going from pane to pane with the keys.
// What goes where in each layout is tested in dock/presets.test.ts.
import type { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import {
  board,
  codePanes,
  command,
  dropDown,
  keyboardSeen,
  layoutNamed,
  openFile,
  openTerminal,
  panelPane,
  panelTab,
  panesNow,
  sel,
  send,
  tabNames,
  topButton,
} from './helpers';

const menu = (page: Page): Locator => page.locator('.layout-menu');
const place = (page: Page, panel: string, where: string): Locator => page.getByRole('button', { name: `${panel}: ${where}`, exact: true });
const bar = (page: Page): Locator => page.locator(sel.topbar);
const pressed = (page: Page): Promise<string[]> =>
  page.locator('.layout-pick[aria-pressed="true"]').evaluateAll((all) => all.map((b) => b.getAttribute('aria-label') ?? ''));
/** The panes by their tabs, wherever they are. */
const shape = async (page: Page): Promise<string[]> => (await panesNow(page)).map((p) => p.replace(/^.*?: /, '')).sort();
const top = async (page: Page): Promise<number> => (await codePanes(page).first().boundingBox())!.y;
const openMenu = (page: Page): Promise<void> => topButton(page, 'Layout').click();

test.beforeEach(async ({ app: page, workspace: ws }) => {
  for (const n of ['a.py', 'b.py']) ws.put(n, `print("${n}")\n`);
  await openFile(page, 'a.py');
  await openFile(page, 'b.py');
});

test('a ready-made layout puts everything in its place, and a reload keeps it', { tag: '@quick' }, async ({ app: page }) => {
  await openMenu(page);
  expect(await pressed(page)).toEqual(['Default']);
  const shapes = {
    Below: ['Files*', 'Input*', 'Tests* Console', 'a.py b.py*'],
    'Cases left': ['Result* Console', 'Tests* Input', 'a.py b.py*'],
    'Two files': ['Input*', 'Tests* Console', 'a.py*', 'b.py*'],
    // (From two panes into one: the current file comes first.)
    Board: ['Board*', 'Tests* Console Input', 'b.py* a.py'],
    Default: ['Console Input* Tests', 'Files*', 'b.py* a.py'],
  };
  for (const [name, panes] of Object.entries(shapes)) {
    await layoutNamed(page, name).click();
    await expect.poll(() => shape(page), name).toEqual(panes);
    expect(await pressed(page)).toEqual([name]);
  }
  // The menu stays for trying them out.
  await expect(menu(page)).toBeVisible();
  await expect(layoutNamed(page, 'Everything')).toHaveCount(0); // there's no room for it here

  await layoutNamed(page, 'Two files').click();
  await page.keyboard.press('Escape');
  await expect(menu(page)).toHaveCount(0);
  const before = await panesNow(page);
  await expect(page.locator('.row-file:visible').first()).toHaveText('b.py'); // what the panels are about
  await page.waitForTimeout(600); // it's saved
  await page.reload();
  await expect.poll(() => panesNow(page)).toEqual(before);
});

test('a wide window has room for everything, a terminal too', async ({ app: page }) => {
  await page.setViewportSize({ width: 2200, height: 1200 });
  await openMenu(page);
  await layoutNamed(page, 'Everything').click();
  await expect(openTerminal(page)).toBeVisible();
  await expect(board(page)).toBeVisible();
  expect(await pressed(page)).toEqual(['Everything']);
  await expect(codePanes(page)).toHaveCount(2);
  // Without a place for it, the terminal waits in the drop-down.
  await layoutNamed(page, 'Default').click();
  await expect(openTerminal(page)).toHaveCount(0);
  await page.keyboard.press('Escape');
  await topButton(page, 'Terminal').click();
  await expect(dropDown(page)).toBeVisible();
});

test("someone's own: saved, renamed, used, kept and removed", async ({ app: page }) => {
  await send(page, panelTab(page, 'console'), 'Bottom');
  const own = await shape(page);
  await openMenu(page);
  await page.locator('.layout-save').click();
  await expect(layoutNamed(page, 'Mine')).toHaveAttribute('aria-pressed', 'true');

  await test.step('a name that is taken is refused; Escape keeps the old one, and the menu', async () => {
    await page.getByRole('button', { name: 'Rename Mine' }).click();
    const name = menu(page).locator('.name-box');
    await name.fill('Board');
    await name.press('Enter');
    await expect(name).toHaveClass(/invalid/);
    await name.press('Escape');
    await expect(layoutNamed(page, 'Mine')).toBeVisible();
    await page.getByRole('button', { name: 'Rename Mine' }).click();
    await name.fill('Practice');
    await name.press('Enter');
    await expect(layoutNamed(page, 'Practice')).toBeVisible();
  });

  await layoutNamed(page, 'Board').click();
  await expect(board(page)).toBeVisible();
  await page.waitForTimeout(600);
  await page.reload();
  await openMenu(page);
  await layoutNamed(page, 'Practice').click();
  await expect.poll(() => shape(page)).toEqual(own);

  await page.locator('.layout-tile', { hasText: 'Practice' }).hover();
  await page.getByRole('button', { name: 'Remove Practice' }).click();
  await expect(layoutNamed(page, 'Practice')).toHaveCount(0);
  await page.locator('.toast-action', { hasText: 'Undo' }).click();
  await openMenu(page);
  await expect(layoutNamed(page, 'Practice')).toBeVisible();
});

test('the table says where each panel is, and puts it elsewhere', async ({ app: page }) => {
  await openMenu(page);
  await expect(place(page, 'Files', 'left')).toHaveAttribute('aria-pressed', 'true');
  await place(page, 'Console', 'bottom').click();
  await expect(place(page, 'Console', 'bottom')).toHaveAttribute('aria-pressed', 'true');
  await expect(place(page, 'Console', 'right')).toHaveAttribute('aria-pressed', 'false');
  const code = (await codePanes(page).boundingBox())!;
  expect((await panelPane(page, 'console').boundingBox())!.y).toBeGreaterThan(code.y + code.height);

  await place(page, 'Console', 'bottom').click(); // where it is: hides it
  await expect(panelTab(page, 'console')).toBeHidden();
  await place(page, 'Output', 'bottom').click();
  await expect(panelTab(page, 'output')).toBeVisible();
  await place(page, 'Output', 'bottom').click(); // back into Input
  await expect(panelPane(page, 'input').locator('.output-section')).toBeVisible();

  await place(page, 'Terminal', 'right').click(); // there was none
  await expect(openTerminal(page)).toBeVisible();
  await expect(place(page, 'Terminal', 'right')).toHaveAttribute('aria-pressed', 'true');
  await place(page, 'Terminal', 'drop-down').click();
  await expect(dropDown(page)).toBeVisible();

  // The arrow keys go to the button beside or below.
  await place(page, 'Files', 'left').focus();
  await page.keyboard.press('ArrowRight');
  await expect(place(page, 'Files', 'bottom')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(place(page, 'Console', 'bottom')).toBeFocused();
});

test('Settings and the command bar do the same', async ({ app: page }) => {
  await command(page, 'Layout: Below');
  await expect.poll(() => shape(page)).toEqual(['Files*', 'Input*', 'Tests* Console', 'a.py b.py*']);
  await command(page, 'Tests: floating');
  await expect(page.locator('.pane.floating:visible')).toHaveCount(1);
  await expect.poll(() => keyboardSeen(page)).toBe(true);
  await command(page, 'Hide the top bar');
  await expect(bar(page)).toBeHidden();

  await page.keyboard.press('Control+,');
  await page.locator('.settings-tab', { hasText: /^Layout$/ }).click();
  await page.getByRole('switch', { name: 'Top bar' }).click();
  await expect(bar(page)).toBeVisible();
  await place(page, 'Board', 'right').click();
  await expect(board(page)).toBeVisible();
  await page.locator('.modal-footer .btn', { hasText: 'Reset this tab' }).click();
  await page.locator('.modal .btn', { hasText: /^Reset$/ }).click();
  await expect(layoutNamed(page, 'Default')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => shape(page)).toEqual(['Console Input* Tests', 'Files*', 'a.py b.py*']);
});

test('the top bar hides, and comes back over the panes while the pointer is at the edge', { tag: '@quick' }, async ({ app: page }) => {
  const under = await top(page);
  await page.keyboard.press('Alt+Shift+H');
  await expect(bar(page)).toBeHidden();
  await expect.poll(() => top(page)).toBe(8);
  await expect.poll(() => keyboardSeen(page)).toBe(true);

  await test.step('it comes after a moment, over the panes, and goes again', async () => {
    await page.mouse.move(300, 300);
    await page.mouse.move(300, 3);
    await page.mouse.move(300, 300, { steps: 2 }); // only passing by
    await page.waitForTimeout(300);
    await expect(bar(page)).toBeHidden();
    await page.mouse.move(300, 3);
    await expect(bar(page)).toBeVisible();
    expect(await top(page)).toBe(8); // nothing moved
    await page.mouse.move(300, 30); // on it
    await page.waitForTimeout(400);
    await expect(bar(page)).toBeVisible();
    await page.mouse.move(300, 300);
    await expect(bar(page)).toBeHidden();
  });

  await test.step('it stays while its menu is open, and goes once that has closed', async () => {
    await page.mouse.move(300, 3);
    await openMenu(page);
    await page.mouse.move(300, 500);
    await page.waitForTimeout(500);
    await expect(bar(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(menu(page)).toHaveCount(0);
    await expect(bar(page)).toBeHidden();
    await expect.poll(() => keyboardSeen(page)).toBe(true);
  });

  await test.step('it goes at once with Escape, and with a press elsewhere', async () => {
    for (const away of [() => page.keyboard.press('Escape'), () => page.mouse.click(300, 500)]) {
      await page.mouse.move(300, 300);
      await page.mouse.move(300, 3);
      await expect(bar(page)).toBeVisible();
      await away();
      expect(await bar(page).isVisible()).toBe(false);
    }
  });

  await test.step('it does not come while something is selected or dragged', async () => {
    await page.mouse.move(400, 200);
    await page.mouse.down();
    await page.mouse.move(400, 3, { steps: 4 });
    await page.waitForTimeout(400);
    await expect(bar(page)).toBeHidden();
    await page.mouse.move(400, 200);
    await page.mouse.up();
  });

  await test.step('a time that runs shows in the status bar', async () => {
    const time = page.locator(`${sel.statusbar} .timer-time`);
    await expect(time).toBeHidden();
    await page.keyboard.press('Alt+Shift+T');
    await expect(time).toBeVisible();
    await time.click();
    const panel = (await page.locator('.timer-panel').boundingBox())!;
    expect(panel.y + panel.height).toBeLessThan((await time.boundingBox())!.y);
    await page.locator('.timer-reset').click();
    await expect(page.locator('.timer-panel')).toBeVisible(); // what it hangs on stays until it closes
    await page.keyboard.press('Escape');
    await expect(time).toHaveCount(0);
    await page.keyboard.press('Alt+Shift+T');
    await expect(time).toBeVisible();
  });

  await page.waitForTimeout(600);
  await page.reload();
  await expect(codePanes(page).first()).toBeVisible();
  await expect(bar(page)).toBeHidden();
  await page.locator('.bar-handle').click(); // shows it for good
  await expect.poll(() => top(page)).toBe(under);
  await page.mouse.move(300, 400);
  await page.waitForTimeout(400);
  await expect(bar(page)).toBeVisible();
  await expect(bar(page).locator('.timer-time')).toBeVisible(); // back in its place
});

test('a hidden bar comes out for a question of its own, and a narrow window always has it', async ({ app: page, workspace: ws }) => {
  ws.put('notes.xyz', 'hello\n');
  await openFile(page, 'notes.xyz');
  await page.keyboard.press('Alt+Shift+H');
  await page.keyboard.press('Control+Enter'); // which language?
  await expect(page.locator('.popup-menu')).toBeVisible();
  const languages = (await page.locator('.popup-menu').boundingBox())!;
  expect(languages.y).toBeGreaterThan(30);
  await page.keyboard.press('Escape');
  await expect(bar(page)).toBeHidden();
  await page.setViewportSize({ width: 700, height: 800 });
  await expect(bar(page)).toBeVisible();
});

test('F6 goes round the panes, and ends a maximized one', async ({ app: page }) => {
  await page.locator('.editor-area').click({ position: { x: 300, y: 200 } });
  const at = (): Promise<string> =>
    page.evaluate(() => document.activeElement?.closest('.pane')?.querySelector('[role=tab].front')?.textContent?.trim() ?? '');
  const seen: string[] = [];
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press('F6');
    seen.push(await at());
  }
  expect(seen).toEqual(['Input', 'Files', 'b.py']);
  await page.keyboard.press('Shift+F6');
  expect(await at()).toBe('Files');
  await page.keyboard.press('F6');
  await page.keyboard.press('Control+Shift+M');
  await expect(panelPane(page, 'files')).toHaveCount(0);
  await page.keyboard.press('F6');
  expect(await at()).toBe('Input');
  await expect(panelPane(page, 'files')).toHaveCount(1);
  expect(await tabNames(page)).toEqual(['a.py', 'b.py']);
});
