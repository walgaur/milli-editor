// The drawing board: Alt+Shift+B drops Excalidraw down from under the top bar, covering
// everything below it; drawing is saved into the open folder (.milli/board.excalidraw) and
// only then; its theme is its own; the terminal's drop-down and the board replace each
// other; with the temporary files it offers to open a folder.
import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { type Api, expect, test } from './fixtures';
import { openFile, scribble } from './helpers';

const FILE = path.join('.milli', 'board.excalidraw');

interface Scene {
  type: string;
  elements: { type: string; isDeleted?: boolean }[];
  appState: { theme?: string };
}

const layer = (page: Page) => page.locator('.board-layer');
const boardBtn = (page: Page) => page.locator('.topbar .top-btn[aria-label="Board"]');

function scene(dir: string): Scene | null {
  const p = path.join(dir, FILE);
  return fs.existsSync(p) ? (JSON.parse(fs.readFileSync(p, 'utf8')) as Scene) : null;
}

const drawn = (dir: string) => (scene(dir)?.elements ?? []).filter((e) => !e.isDeleted).map((e) => e.type);

async function setBoard(api: Api, open: boolean): Promise<void> {
  await api.call('PATCH', '/api/v1/state', { board: { open } });
}

test('board, end to end', { tag: '@quick' }, async ({ api, workspace: ws, launch }) => {
  test.setTimeout(120_000);
  await api.settings((s) => {
    s.terminal = { ...s.terminal, enabled: true, mode: 'dropdown', shell: 'bash --norc --noprofile' };
    s.editor = { ...s.editor, theme: 'dark' };
  });
  await setBoard(api, false);
  const page = await launch();

  await test.step('Alt+Shift+B drops it down, covering everything below the top bar; opening it writes nothing', async () => {
    await page.keyboard.press('Alt+Shift+KeyB');
    await expect(layer(page)).toHaveClass(/\bopen\b/);
    await expect(page.locator('.board .excalidraw')).toBeVisible();
    await expect(boardBtn(page)).toHaveAttribute('aria-pressed', 'true');
    const top = await page.locator('.topbar').boundingBox();
    const view = page.viewportSize();
    await expect
      .poll(async () => {
        const b = await page.locator('.board').boundingBox();
        return b && top && view ? [b.x, Math.round(b.y), b.width, Math.round(b.y + b.height)] : null;
      })
      .toEqual([0, Math.round((top?.y ?? 0) + (top?.height ?? 0)), view?.width, view?.height]);
    // Its fonts come from Milli itself.
    await expect.poll(() => page.evaluate(() => [...document.fonts].some((f) => f.family.includes('Excalifont')))).toBe(true);
    await page.waitForTimeout(1500);
    expect(fs.existsSync(path.join(ws.dir, FILE))).toBe(false);
  });

  await test.step("it has focus: Excalidraw's own keys work (7 picks the pen)", async () => {
    await expect.poll(() => page.evaluate(() => !!document.activeElement?.closest('.board .excalidraw'))).toBe(true);
    await page.keyboard.press('7');
    await expect(page.locator('.board [data-testid="toolbar-freedraw"]')).toBeChecked();
    await page.keyboard.press('1');
  });

  await test.step("the tools menu ends at the laser: Excalidraw's Mermaid import isn't in Milli", async () => {
    await page.locator('.board .App-toolbar__extra-tools-trigger').click();
    const menu = page.locator('.board .App-toolbar__extra-tools-dropdown');
    await expect(menu.locator('[data-testid="toolbar-laser"]')).toBeVisible();
    await expect(menu.locator('.dropdown-menu-item:visible')).toHaveCount(3);
    await expect(menu.getByText('Generate')).toBeHidden();
    await expect(menu.getByText('Mermaid')).toBeHidden();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
  });

  await test.step('drawing saves it into the folder, in the theme Milli had', async () => {
    await scribble(page);
    await expect.poll(() => drawn(ws.dir)).toEqual(['freedraw']);
    const s = scene(ws.dir);
    expect(s?.type).toBe('excalidraw');
    expect(s?.appState.theme).toBe('dark');
  });

  await test.step('the shortcut, with the board focused, hides it; so do its ⌃ and the top bar button', async () => {
    await page.locator('.board .excalidraw').focus();
    await page.keyboard.press('Alt+Shift+KeyB');
    await expect(layer(page)).not.toHaveClass(/\bopen\b/);
    await expect(boardBtn(page)).toHaveAttribute('aria-pressed', 'false');
    await boardBtn(page).click();
    await expect(layer(page)).toHaveClass(/\bopen\b/);
    await page.locator('.milli-board-btn[aria-label^="Hide the board"]').click();
    await expect(layer(page)).not.toHaveClass(/\bopen\b/);
    await boardBtn(page).click();
    await expect(layer(page)).toHaveClass(/\bopen\b/);
    await boardBtn(page).click();
    await expect(layer(page)).not.toHaveClass(/\bopen\b/);
    // Only the hide button is Milli's: no size button.
    await boardBtn(page).click();
    await expect(page.locator('.milli-board-btn')).toHaveCount(1);
    await page.keyboard.press('Alt+Shift+KeyB');
    await expect(layer(page)).not.toHaveClass(/\bopen\b/);
    await expect.poll(async () => (await api.call<{ board: { open: boolean } }>('GET', '/api/v1/state')).board.open).toBe(false);
  });

  await test.step('after a reload the drawing is still there, and the file is left as it was', async () => {
    const before = fs.readFileSync(path.join(ws.dir, FILE), 'utf8');
    await page.reload();
    await boardBtn(page).click();
    await expect(page.locator('.board .excalidraw')).toBeVisible();
    await page.waitForTimeout(1500);
    expect(fs.readFileSync(path.join(ws.dir, FILE), 'utf8')).toBe(before);
    await scribble(page, 80);
    await expect.poll(() => drawn(ws.dir)).toEqual(['freedraw', 'freedraw']);
  });

  await test.step("the board's light or dark is its own: Milli's and the editor's stay as they are", async () => {
    const milli = () =>
      page.evaluate(() => ({
        app: document.documentElement.dataset.theme ?? '',
        editor: document.documentElement.dataset.editorTheme ?? '',
        background: getComputedStyle(document.body).backgroundColor,
      }));
    const setting = async () => (await api.call<{ editor: { theme: string } }>('GET', '/api/v1/settings')).editor.theme;
    const before = await milli();
    // From Excalidraw's menu, and with its own shortcut.
    await page.locator('.board [data-testid="main-menu-trigger"]').click();
    await page.locator('.board .dropdown-menu-item', { hasText: 'Light mode' }).click();
    await expect.poll(() => scene(ws.dir)?.appState.theme).toBe('light');
    await expect(page.locator('.board .excalidraw')).not.toHaveClass(/theme--dark/);
    expect(await milli()).toEqual(before);
    expect(await setting()).toBe('dark');
    await page.locator('.board .excalidraw').focus();
    await page.keyboard.press('Shift+Alt+KeyD');
    await expect.poll(() => scene(ws.dir)?.appState.theme).toBe('dark');
    expect(await milli()).toEqual(before);
    expect(await setting()).toBe('dark');
    // And the other way: Milli going light (from the status bar) leaves the board dark.
    await page.locator('.board .excalidraw').focus();
    await page.keyboard.press('Alt+Shift+KeyB');
    await expect(layer(page)).not.toHaveClass(/\bopen\b/);
    await page.locator('.statusbar .theme-toggle').click();
    await expect.poll(setting).toBe('light');
    await expect.poll(async () => (await milli()).app).not.toBe(before.app);
    await boardBtn(page).click();
    await expect(page.locator('.board .excalidraw')).toHaveClass(/theme--dark/);
    await page.waitForTimeout(1000);
    expect(scene(ws.dir)?.appState.theme).toBe('dark');
    await page.locator('.board .excalidraw').focus();
    await page.keyboard.press('Alt+Shift+KeyB');
    await page.locator('.statusbar .theme-toggle').click();
    await expect.poll(setting).toBe('dark');
    await boardBtn(page).click();
  });

  await test.step("the terminal's drop-down and the board replace each other", async () => {
    await page.keyboard.press('Control+Backquote');
    await expect(page.locator('.terminal.open .xterm')).toBeVisible();
    await expect(layer(page)).not.toHaveClass(/\bopen\b/);
    await page.keyboard.press('Alt+Shift+KeyB');
    await expect(layer(page)).toHaveClass(/\bopen\b/);
    await expect(page.locator('.terminal.open')).toHaveCount(0);
  });

  await test.step('with the temporary files, it offers to open a folder', async () => {
    await page.locator('.milli-board-btn[aria-label^="Hide the board"]').click();
    await api.call('PUT', '/api/v1/workspace', { temporary: true });
    await page.reload();
    await boardBtn(page).click();
    await expect(page.locator('.board-empty')).toBeVisible();
    await expect(page.locator('.board-canvas')).toBeHidden();
    await page.locator('.board-open-folder').click();
    await expect(page.locator('.folder-dialog, [role="dialog"]').first()).toBeVisible();
  });
});

test('while the board is open the top bar’s island steps aside, and Ctrl+Enter still runs', async ({ api, workspace: ws, launch }) => {
  ws.put('hi.py', 'print("hi from the board")\n');
  await setBoard(api, false);
  const page = await launch();
  await openFile(page, 'hi.py');
  const island = page.locator('.topbar .island');
  await expect(island).toBeVisible();

  await page.keyboard.press('Alt+Shift+KeyB');
  await expect(layer(page)).toHaveClass(/\bopen\b/);
  await expect(island).toBeHidden();
  expect(await island.evaluate((el) => (el as HTMLElement).inert)).toBe(true);
  // The rest of the bar stays where it was, and works.
  await expect(page.locator('.topbar .top-left')).toBeVisible();
  await expect(boardBtn(page)).toBeVisible();
  const right = await page.locator('.topbar .top-right').boundingBox();
  expect(right && page.viewportSize() && Math.round(right.x + right.width)).toBeGreaterThan((page.viewportSize()?.width ?? 0) - 40);

  // Ctrl+Enter from the board runs the file; its output is there once the board is closed.
  await page.locator('.board .excalidraw').focus();
  await page.keyboard.press('Control+Enter');
  await boardBtn(page).click();
  await expect(island).toBeVisible();
  expect(await island.evaluate((el) => (el as HTMLElement).inert)).toBe(false);
  await expect(page.locator('.iopanel')).toContainText('hi from the board');
});

test('pasted text that looks like Mermaid is pasted as text (its import is left out)', async ({ api, workspace: ws, launch }) => {
  await setBoard(api, false);
  const page = await launch();
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await boardBtn(page).click();
  await expect(page.locator('.board .excalidraw canvas.interactive')).toBeVisible();
  await page.locator('.board .excalidraw').focus();
  await page.mouse.move(640, 400); // it pastes where the mouse is
  await page.evaluate(() => navigator.clipboard.writeText('graph TD\nA --> B'));
  await page.keyboard.press('Control+V');
  await expect.poll(() => (scene(ws.dir)?.elements ?? []).map((e) => (e as { text?: string }).text)).toEqual(['graph TD', 'A --> B']); // a text per line, as Excalidraw does
});

test('a drawing whose file changed outside Milli stays until the person picks', async ({ api, workspace: ws, launch }) => {
  test.setTimeout(90_000);
  await setBoard(api, false);
  const page = await launch();
  await boardBtn(page).click();
  await scribble(page);
  await expect.poll(() => drawn(ws.dir)).toEqual(['freedraw']);
  const pulled = (n: number): void => {
    const s = scene(ws.dir);
    if (!s) throw new Error('no board');
    const one = s.elements[0] as { id?: string };
    ws.put(FILE, JSON.stringify({ ...s, elements: Array.from({ length: n }, (_, i) => ({ ...one, id: `pulled-${n}-${i}` })) }, null, 2));
  };
  const notice = page.locator('.board-notice');
  await expect(notice).toBeHidden();

  // Mine: what was drawn (on top of the one shape) replaces what came.
  pulled(3);
  await scribble(page, 90);
  await expect(notice).toBeVisible();
  await page.waitForTimeout(1000);
  expect(drawn(ws.dir)).toHaveLength(3); // nothing saved over it yet
  await boardBtn(page).click(); // hidden and shown again, it still asks
  await expect(layer(page)).not.toHaveClass(/\bopen\b/);
  await boardBtn(page).click();
  await expect(notice).toBeVisible();
  await scribble(page, -90); // and drawing goes on meanwhile
  await notice.getByRole('button', { name: 'Keep Mine' }).click();
  await expect(notice).toBeHidden();
  await expect.poll(() => drawn(ws.dir)).toEqual(['freedraw', 'freedraw', 'freedraw']);
  expect(JSON.stringify(scene(ws.dir))).not.toContain('pulled-');
  await scribble(page, 140); // saved as before
  await expect.poll(() => drawn(ws.dir)).toHaveLength(4);

  // The one on disk: what was drawn since goes, and the next change is saved on top of it.
  pulled(2);
  await scribble(page, 60);
  await expect(notice).toBeVisible();
  await notice.getByRole('button', { name: 'Load from Disk' }).click();
  await expect(notice).toBeHidden();
  await page.waitForTimeout(1000);
  expect(drawn(ws.dir)).toHaveLength(2);
  await scribble(page, 30);
  await expect.poll(() => drawn(ws.dir)).toHaveLength(3);
  expect(JSON.stringify(scene(ws.dir))).toContain('pulled-2-0');

  // A save that arrived, but whose answer got lost (a bad connection), isn't a change from outside.
  let lost = 0;
  await page.route('**/api/v1/board', async (route) => {
    if (route.request().method() !== 'PUT' || lost > 0) return route.fallback();
    lost++;
    await route.fetch();
    await route.abort();
  });
  await scribble(page, 110);
  await expect.poll(() => lost).toBe(1);
  await expect.poll(() => drawn(ws.dir)).toHaveLength(4);
  await scribble(page, -60);
  await expect.poll(() => drawn(ws.dir)).toHaveLength(5);
  await expect(notice).toBeHidden();
});
