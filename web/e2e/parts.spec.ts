// Parts of the page load when first needed (the board, the terminal, an editor). One that
// can't be loaded never costs the page: it says so, and loads once it can be.
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { openFile, terminalScreen } from './helpers';
import { openTunnel } from './tunnel';

/** Counts the pages loaded from now on. */
function loads(page: Page): () => number {
  let n = 0;
  page.on('framenavigated', (f) => {
    if (f === page.mainFrame()) n++;
  });
  return () => n;
}

const toast = (page: Page, text: string) => page.locator('.toast', { hasText: text });

test('the board, first opened while Milli is away, loads once it is back', async ({ api, workspace: ws, launch }) => {
  test.setTimeout(60_000);
  ws.put('a.py', 'print(1)\n');
  const page = await launch();
  const tunnel = await openTunnel(api.origin);
  try {
    await page.goto(tunnel.url);
    await openFile(page, 'a.py');
    await expect(page.locator('.editor-host .monaco-editor')).toBeVisible();
    await page.waitForTimeout(1500); // everything the page loads is there
    const loaded = loads(page);

    tunnel.cut();
    await page.keyboard.press('Alt+Shift+KeyB');
    await expect(toast(page, "Couldn't load the board: Milli can't be reached")).toBeVisible();
    expect(loaded()).toBe(0);

    tunnel.restore();
    const canvas = page.locator('.board canvas.interactive');
    await expect(canvas).toBeVisible({ timeout: 30_000 });
    // With its styles: unstyled, the canvases would stack up below each other.
    await expect(canvas).toHaveCSS('position', 'absolute');
    expect(loaded()).toBe(0);
  } finally {
    tunnel.close();
  }
});

test('a board or terminal whose file fails loads when it is shown again', async ({ workspace: ws, launch }) => {
  ws.put('a.py', 'print(1)\n');
  const page = await launch();
  await openFile(page, 'a.py');
  const loaded = loads(page);
  const files = '**/assets/view-*.js'; // the board's and the terminal's
  await page.route(files, (r) => r.abort());
  await page.keyboard.press('Control+Backquote');
  await expect(page.locator('.terminal-loading')).toContainText("Couldn't load the terminal");
  await page.keyboard.press('Control+Backquote');
  await page.keyboard.press('Alt+Shift+KeyB');
  await expect(toast(page, "Couldn't load the board")).toBeVisible();
  await page.keyboard.press('Alt+Shift+KeyB');

  await page.unroute(files);
  await page.keyboard.press('Alt+Shift+KeyB');
  await expect(page.locator('.board canvas.interactive')).toBeVisible();
  await page.keyboard.press('Alt+Shift+KeyB');
  await page.keyboard.press('Control+Backquote');
  await expect(terminalScreen(page)).toBeVisible();
  expect(loaded()).toBe(0);
});

test('an editor that fails to load says so, without reloading the page over and over', async ({ workspace: ws, page, launch }) => {
  ws.put('a.py', 'print(1)\n');
  await page.route('**/assets/monaco-*.js', (r) => r.abort());
  const loaded = loads(page);
  await launch();
  await openFile(page, 'a.py');
  await expect(page.locator('.editor-placeholder')).toContainText("Couldn't load the Monaco editor");
  await page.waitForTimeout(2000);
  const before = loaded();
  expect(before).toBeLessThanOrEqual(2); // the link signs in and redirects

  await page.unroute('**/assets/monaco-*.js');
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); // back to the page
  await expect(page.locator('.editor-host .monaco-editor')).toBeVisible();
  expect(loaded()).toBe(before);
});
