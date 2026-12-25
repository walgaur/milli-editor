// A folder with tens of thousands of files: Files draws only the rows on screen (a virtual
// list), so it opens and scrolls at once, and every file can still be reached and used.
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from './fixtures';
import { sel } from './helpers';

test('a folder of 20,000 files opens at once, scrolls to its end, and its files work', async ({ workspace: ws, launch }) => {
  const dir = path.join(ws.dir, 'inputs');
  fs.mkdirSync(dir);
  const name = (i: number) => `case-${String(i).padStart(5, '0')}.txt`;
  for (let i = 0; i < 20_000; i++) fs.writeFileSync(path.join(dir, name(i)), `${i}\n`);
  ws.put('main.py', 'print(1)\n');
  const page = await launch();

  const started = Date.now();
  await page.locator(sel.treeName, { hasText: /^inputs$/ }).click();
  await expect(page.locator(sel.treeName, { hasText: name(0) })).toBeVisible();
  expect(Date.now() - started, 'opening the folder (ms)').toBeLessThan(5000);
  // Only the rows on screen (and a few around) are drawn.
  expect(await page.locator(sel.treeRow).count()).toBeLessThan(120);

  // The scrollbar knows the whole list: the end is reachable, and its last file opens.
  const tree = page.locator('.tree');
  await tree.evaluate((t) => {
    t.scrollTop = t.scrollHeight;
  });
  const last = page.locator(sel.treeName, { hasText: name(19_999) });
  await expect(last).toBeVisible();
  await last.click();
  await expect(page.locator('.tab.active .tab-name')).toHaveText(name(19_999));
  expect(await page.locator(sel.treeRow).count()).toBeLessThan(120);

  // Rename one far down: its box is drawn, takes what's typed, and the file is renamed.
  await last.click({ button: 'right' });
  await page.locator('.context-menu .menu-item', { hasText: /^Rename$/ }).click();
  await expect(page.locator('.tree-input')).toBeFocused();
  await page.keyboard.press('Control+a');
  await page.keyboard.type('last.txt');
  await page.keyboard.press('Enter');
  await expect.poll(() => fs.existsSync(path.join(dir, 'last.txt'))).toBe(true);

  // Back to the top: the first rows are drawn again.
  await tree.evaluate((t) => {
    t.scrollTop = 0;
  });
  await expect(page.locator(sel.treeName, { hasText: /^inputs$/ })).toBeVisible();
  await expect(page.locator(sel.treeName, { hasText: name(0) })).toBeVisible();
});
