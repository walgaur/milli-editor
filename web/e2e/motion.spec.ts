// That things move, and that it changes nothing: while they do, all is where it belongs already,
// and nothing stays behind. The other tests have it off (playwright.config.ts).
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import {
  codePanes,
  currentTab,
  dividerLeftOf,
  dragTo,
  fileTab,
  openFile,
  panelPane,
  panelTab,
  runButton,
  runEnded,
  topButton,
} from './helpers';

test.use({ contextOptions: { reducedMotion: 'no-preference' } });

interface Moved {
  what: string;
  keys: string[];
}
interface Watched {
  __moved: Moved[];
  /** Movements stop when this part of them is over, so that they can be looked at. */
  __holdAt?: number;
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as Watched;
    w.__moved = [];
    const real = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      const one = real.call(this, frames, options);
      const { pseudoElement = '', duration } = options as KeyframeAnimationOptions;
      w.__moved.push({ what: `${this.className}${pseudoElement}`, keys: Object.keys(frames ?? {}) });
      if (w.__holdAt !== undefined) {
        one.pause();
        one.currentTime = Number(duration) * w.__holdAt;
      }
      return one;
    };
  });
});

/** What moved since this was asked last. */
const moved = (page: Page): Promise<Moved[]> => page.evaluate(() => (window as unknown as Watched).__moved.splice(0));
const hold = (page: Page, at: number | undefined): Promise<void> =>
  page.evaluate((to) => {
    (window as unknown as Watched).__holdAt = to;
    if (to === undefined) for (const one of document.getAnimations()) one.finish();
  }, at);
const box = async (page: Page, what: string) => (await page.locator(what).first().boundingBox())!;
const copies = '.pane-card, .drag-ghost, body > [inert]';

test('panes glide to a new layout, tabs to their new place, and nothing stays behind', { tag: '@quick' }, async ({
  app: page,
  workspace: ws,
}) => {
  for (const n of ['a.py', 'b.py']) ws.put(n, 'print(1)\n');
  await openFile(page, 'a.py');
  await openFile(page, 'b.py');
  await page.waitForTimeout(300);
  const before = await box(page, '.pane.editor-area');

  await test.step('a layout', async () => {
    await topButton(page, 'Layout').click();
    await hold(page, 0.3);
    await page.locator('.layout-menu').getByRole('button', { name: 'Below', exact: true }).click();
    await expect.poll(() => page.locator('.layout-pick[aria-pressed="true"]').getAttribute('aria-label')).toBe('Below');
    const half = await codePanes(page).evaluate((el) => ({
      size: [(el as HTMLElement).offsetWidth, (el as HTMLElement).offsetHeight],
      moving: el.getAnimations().length,
    }));
    expect(half.moving).toBe(1);
    await hold(page, undefined);
    const after = await box(page, '.pane.editor-area');
    expect(after.width).toBeGreaterThan(before.width + 200);
    expect(half.size).toEqual([after.width, after.height]); // laid out once, at its new size
    await page.keyboard.press('Escape');
    await expect(page.locator(copies)).toHaveCount(0);
  });

  await test.step('a tab dropped elsewhere', async () => {
    const a = (await fileTab(page, 'a.py').boundingBox())!;
    await moved(page);
    await dragTo(page, fileTab(page, 'b.py'), a.x + 4, a.y + 10);
    await page.mouse.up();
    await expect.poll(async () => (await fileTab(page, 'a.py').boundingBox())!.x).toBeGreaterThan(a.x + 20);
    expect((await moved(page)).map((m) => m.what)).toContain('drag-ghost');
    await expect(page.locator(copies)).toHaveCount(0);
  });

  await test.step('back by Escape', async () => {
    const at = (await fileTab(page, 'b.py').boundingBox())!;
    await dragTo(page, fileTab(page, 'b.py'), 700, 500);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect(page.locator(copies)).toHaveCount(0);
    expect(await fileTab(page, 'b.py').boundingBox()).toEqual(at);
  });

  await test.step('the whole window, and back', async () => {
    const was = await box(page, '.pane.editor-area');
    await page.keyboard.press('Control+Shift+M');
    await expect.poll(async () => (await box(page, '.pane.editor-area')).width).toBe(page.viewportSize()!.width - 16);
    await page.keyboard.press('Control+Shift+M');
    await expect.poll(() => box(page, '.pane.editor-area')).toEqual(was);
    await expect(page.locator(copies)).toHaveCount(0);
  });
});

test('nothing moves by hand, on loading or while typing', async ({ app: page, workspace: ws }) => {
  ws.put('a.py', 'print(1)\n');
  await openFile(page, 'a.py');
  await page.waitForTimeout(600); // saved
  await page.reload();
  await expect(currentTab(page)).toBeVisible();
  await page.waitForTimeout(400);
  const panes = (all: Moved[]): string[] => all.map((m) => m.what).filter((w) => /\b(pane|tab|divider|topbar)\b/.test(w));
  expect(panes(await moved(page))).toEqual([]);

  await codePanes(page).first().locator('.pane-body').click();
  await moved(page);
  await page.keyboard.type('x = 1');
  const edge = (await (await dividerLeftOf(page, panelPane(page, 'input'))).boundingBox())!;
  await page.mouse.move(edge.x + 3, edge.y + 200);
  await page.mouse.down();
  await page.mouse.move(edge.x - 90, edge.y + 200, { steps: 6 });
  await page.mouse.up();
  await page.setViewportSize({ width: 1200, height: 760 });
  await page.waitForTimeout(200);
  expect(panes(await moved(page))).toEqual([]);
});

test('Animations in Settings turns it all off', async ({ app: page, api }) => {
  await api.settings((s) => {
    s.editor.animations = false;
  });
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-still', '');
  await expect(currentTab(page).or(page.locator('.start'))).toBeVisible();
  await moved(page);
  await panelTab(page, 'tests').click();
  await topButton(page, 'Layout').click();
  await page.locator('.layout-menu').getByRole('button', { name: 'Below', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(page.locator('.layout-menu')).toHaveCount(0);
  expect(await moved(page)).toEqual([]);
});

test('a question of a hidden bar is asked at its button, not where the bar came from', async ({ app: page, workspace: ws }) => {
  ws.put('notes.xyz', 'hello\n');
  await openFile(page, 'notes.xyz');
  await page.keyboard.press('Alt+Shift+H');
  await page.waitForTimeout(300); // gone
  await page.keyboard.press('Control+Enter'); // which language?
  await expect(page.locator('.popup-menu')).toBeVisible();
  expect((await page.locator('.popup-menu').boundingBox())!.y).toBeGreaterThan(30);
});

test('a double-click on Run starts the program, and doesn’t stop it', async ({ app: page, workspace: ws }) => {
  ws.put('slow.py', 'import time\ntime.sleep(0.8)\nprint("to the end")\n');
  await openFile(page, 'slow.py');
  await runButton(page).dblclick();
  await expect(page.locator('.output-body', { hasText: 'to the end' }).first()).toBeVisible();
  await runEnded(page);
});
