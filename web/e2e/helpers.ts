// Small page helpers shared by the specs. They name the UI in one place, so a redesign
// changes selectors here rather than in every test.
import { expect, type Page } from '@playwright/test';

export const sel = {
  editorUp: '.topbar',
  elsewhere: '.open-elsewhere',
  treeRow: '.tree-row',
  treeName: '.tree-name',
  tab: '.tab',
  tabName: '.tab-name',
  stdin: '.stdin-input:not(.case-input):not(.case-expected)',
  editorArea: '.editor-area',
};

/** Clicks a file or folder in the tree by its name. */
export async function clickTree(page: Page, name: string): Promise<void> {
  await page
    .locator(sel.treeRow)
    .filter({ has: page.locator(sel.treeName, { hasText: new RegExp(`^${escapeRegExp(name)}$`) }) })
    .first()
    .click();
}

/** Opens a file from the tree and waits for its tab. */
export async function openFile(page: Page, name: string): Promise<void> {
  await clickTree(page, name);
  await expect(page.locator(sel.tabName, { hasText: new RegExp(`^${escapeRegExp(name)}$`) })).toBeVisible();
}

/** Switches the run panel to Console, Input or Tests. */
export async function ioMode(page: Page, mode: 'console' | 'input' | 'tests'): Promise<void> {
  await page.locator(`.io-mode-btn[data-mode="${mode}"]`).click();
}

/** Presses a shortcut one key at a time, as a keyboard does. */
export async function chord(page: Page, ...keys: string[]): Promise<void> {
  const key = keys.pop() ?? '';
  for (const m of keys) await page.keyboard.down(m);
  await page.keyboard.press(key);
  for (const m of keys.reverse()) await page.keyboard.up(m);
}

/** Puts the cursor at the end of the open file. */
export async function editorEnd(page: Page): Promise<void> {
  await page.locator(sel.editorArea).click({ position: { x: 300, y: 60 } });
  await page.keyboard.press('Control+End');
}

export function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Draws a squiggle with the pen (Excalidraw's Draw tool) across the board. */
export async function scribble(page: Page, dy = 0): Promise<void> {
  const canvas = page.locator('.board .excalidraw canvas.interactive');
  await expect(canvas).toBeVisible();
  // Measured while the board slides in, it would be above the window.
  await page.locator('.board').evaluate((el) => Promise.all(el.getAnimations().map((x) => x.finished)).then(() => {}));
  await page.locator('.board .excalidraw').focus();
  await page.keyboard.press('7');
  const box = await canvas.boundingBox();
  if (!box) throw new Error('no canvas');
  const x = box.x + box.width / 2 - 120;
  const y = box.y + box.height / 2 + dy;
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) await page.mouse.move(x + i * 20, y + (i % 2 ? 18 : -18), { steps: 2 });
  await page.mouse.up();
}
