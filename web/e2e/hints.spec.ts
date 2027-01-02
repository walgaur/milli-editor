// Milli's own hints in place of the browser's tooltips (util/hints.ts).
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { clickTree, closeTab, fileTab, hint, openFile, openTerminal, panel, runButton, sel, topButton } from './helpers';

/** Somewhere without a hint. */
const away = (page: Page) => page.locator(sel.topbar).hover({ position: { x: 420, y: 3 } });

test('pointing at a button shows its name and shortcut, and never the browser tooltip', async ({ workspace: ws, launch }) => {
  ws.put('a.py', 'print(1)\n');
  const page = await launch();
  await openFile(page, 'a.py');
  const terminal = topButton(page, 'Terminal');
  const board = topButton(page, 'Board');

  await test.step('after a moment, with the shortcut as a key', async () => {
    await terminal.hover();
    await expect(hint(page)).toHaveCount(0);
    await expect(hint(page)).toHaveText('TerminalCtrl+`');
    await expect(hint(page).locator('kbd')).toHaveText('Ctrl+`');
    await expect(terminal).toHaveAttribute('title', '');
  });

  await test.step('the next button shows its own at once, and the first has its title back', async () => {
    await board.hover();
    expect(await hint(page).textContent()).toBe('BoardAlt+Shift+B');
    await expect(terminal).toHaveAttribute('title', 'Terminal (Ctrl+`)');
    await away(page);
    await expect(hint(page)).toHaveCount(0);
    await expect(board).toHaveAttribute('title', 'Board (Alt+Shift+B)');
  });

  await test.step('a key and a press put it away, until the pointer comes back', async () => {
    await page.waitForTimeout(400);
    await board.hover();
    await expect(hint(page)).toHaveCount(1);
    await page.keyboard.press('Shift');
    await expect(hint(page)).toHaveCount(0);
    await away(page);
    const files = topButton(page, 'Files');
    await files.hover();
    await expect(hint(page)).toHaveText('Files');
    await files.click();
    await expect(hint(page)).toHaveCount(0);
    await page.waitForTimeout(700);
    await expect(hint(page)).toHaveCount(0);
    await files.click();
  });

  await test.step('inside another element with a title: its own, not the one around it', async () => {
    await away(page);
    const tab = fileTab(page, 'a.py');
    await tab.hover({ position: { x: 12, y: 12 } });
    await expect(hint(page)).toContainText('a.py');
    await tab.locator('.tab-close').hover();
    await expect(hint(page)).toHaveText('Close');
  });

  await test.step('one that goes takes its hint along, and what comes in its place shows its own', async () => {
    await away(page);
    await fileTab(page, 'a.py').hover({ position: { x: 12, y: 12 } });
    await expect(hint(page)).toHaveCount(1);
    await page.evaluate(() => document.querySelector('.tab')?.remove());
    await expect(hint(page)).toHaveText('New file');
  });

  await test.step('none over a menu that its button has just opened', async () => {
    const folders = page.locator('.ws-switcher');
    await topButton(page, 'Files').hover();
    await expect(hint(page)).toHaveText('Files');
    await folders.evaluate((el) => el.setAttribute('aria-expanded', 'true'));
    await folders.hover();
    await expect(hint(page)).toHaveCount(0);
  });
});

test('a title that changes under the pointer changes its hint', async ({ launch }) => {
  const page = await launch();
  const button = topButton(page, 'Settings');
  const title = (text: string) => button.evaluate((el, t) => el.setAttribute('title', t), text);
  await button.hover();
  await expect(hint(page)).toHaveText('SettingsCtrl+,');
  await title('Two\nlines');
  await expect(hint(page)).toHaveText('Two\nlines');
  await expect(button).toHaveAttribute('title', '');
  await title('');
  await expect(hint(page)).toHaveCount(0);
  await title('Three');
  await away(page);
  await expect(button).toHaveAttribute('title', 'Three');
});

test('a disabled button can say why', async ({ launch }) => {
  const page = await launch();
  await topButton(page, 'Settings').evaluate((el) => {
    el.toggleAttribute('disabled', true);
    el.setAttribute('title', 'Not now');
  });
  await topButton(page, 'Settings').hover({ force: true });
  await expect(hint(page)).toHaveText('Not now');
});

test('hints stay inside the window', async ({ launch }) => {
  const page = await launch();
  for (const at of ['.statusbar .status-icon-btn', '.topbar .top-btn']) {
    const el = page.locator(at).last();
    await el.hover();
    await expect(hint(page)).toHaveCount(1);
    const box = await hint(page).boundingBox();
    const size = page.viewportSize();
    expect(box && size && box.x >= 0 && box.y >= 0 && box.x + box.width <= size.width && box.y + box.height <= size.height, at).toBe(true);
    await away(page);
  }
});

test('beside a row of Files, not over the next ones', async ({ workspace: ws, launch }) => {
  for (const name of ['a.py', 'b.py', 'c.py']) ws.put(name, 'print(1)\n');
  const page = await launch();
  const row = page.locator(sel.treeRow).first();
  await row.hover();
  await expect(hint(page)).toContainText('a.py');
  const [at, its] = [await row.boundingBox(), await hint(page).boundingBox()];
  expect(at && its && its.x >= at.x + at.width).toBe(true);
});

// While a button is pointed at its title is blank: it can't be the button's only name.
test('every button with only an icon has a name besides its title', async ({ workspace: ws, launch }) => {
  ws.put('a.py', 'print(1)\n');
  ws.put('d/b.cpp', 'int main() {}\n');
  const page = await launch();
  const nameless = () =>
    page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>('button, [role=button], [role=tab]')]
        .filter((b) => b.title && !b.textContent?.trim() && !b.getAttribute('aria-label'))
        .map((b) => `${b.className}: ${b.title}`),
    );
  await clickTree(page, 'd');
  await openFile(page, 'b.cpp');
  await openFile(page, 'a.py');
  await closeTab(page, 'a.py');
  await panel(page, 'tests');
  await runButton(page).click();
  await expect(page.locator('.case-verdict')).toBeVisible();
  await page.keyboard.press('Control+Backquote');
  await expect(openTerminal(page)).toBeVisible();
  expect(await nameless()).toEqual([]);
  await page.keyboard.press('Control+Backquote');
  await panel(page, 'input');
  expect(await nameless()).toEqual([]);
  await page.keyboard.press('Control+Comma');
  for (const tab of await page.locator('.settings-tab').all()) {
    await tab.click();
    expect(await nameless()).toEqual([]);
  }
});
