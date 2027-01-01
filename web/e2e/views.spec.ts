// One file in two views at once, for each engine: what's typed in one is in the other, each
// keeps its own cursor, and undo is the file's.
import fs from 'node:fs';
import path from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { build } from 'vite';

// In one worker: the page is built once.
test.describe.configure({ mode: 'default' });

const ORIGIN = 'http://views.test';
let dir = '';

test.beforeAll(async ({ browserName: _ }, info) => {
  dir = path.join(info.project.outputDir, 'views-page');
  await build({
    configFile: false,
    logLevel: 'error',
    root: path.join(import.meta.dirname, 'views'),
    build: { outDir: dir, emptyOutDir: true, target: 'es2022', minify: false, chunkSizeWarningLimit: 99_999 },
  });
});

type Engine = 'monaco' | 'codemirror' | 'ace';
type Side = 'a' | 'b';
const TEXT = 'one\ntwo\nthree\n';
/** What an engine draws the lines in. */
const LINES = '.view-lines, .cm-content, .ace_text-layer';

async function open(page: Page, engine: Engine): Promise<void> {
  await page.route(`${ORIGIN}/**`, async (route) => {
    const file = path.join(dir, new URL(route.request().url()).pathname);
    await (fs.existsSync(file) ? route.fulfill({ path: file }) : route.fulfill({ status: 404 }));
  });
  await page.goto(`${ORIGIN}/index.html`);
  await page.evaluate(([id, text]) => window.start(id as Engine, text), [engine, TEXT]);
}

const text = (page: Page) => page.evaluate(() => window.two.session.getValue());
const cursor = (page: Page, side: Side) => page.evaluate((s) => window.two[s].cursorPosition(), side);
const go = (page: Page, side: Side, line: number, column: number) =>
  page.evaluate(([s, l, c]) => window.two[s].goTo(l, c), [side, line, column] as const);
const focus = (page: Page, side: Side) => page.evaluate((s) => window.two[s].focus(), side);

/** Both views show the file's text. */
async function expectShown(page: Page, all: string): Promise<void> {
  expect(await text(page)).toBe(all);
  for (const side of ['a', 'b']) {
    const lines = all.split('\n').filter((l) => l !== '');
    for (const line of lines) await expect(page.locator(`#${side}`).locator(LINES)).toContainText(line);
    await expect
      .poll(async () => (await page.locator(`#${side}`).locator(LINES).innerText()).replace(/[\s\u00a0\u200b·¬]/g, ''))
      .toBe(all.replace(/\s/g, ''));
  }
}

for (const engine of ['monaco', 'codemirror', 'ace'] as const) {
  test.describe(engine, () => {
    test.beforeEach(({ page }) => open(page, engine));

    test("indents by the file's own size, set before it had a view", async ({ page }) => {
      await go(page, 'a', 4, 1);
      await page.keyboard.press('Tab');
      expect(await text(page)).toBe(`${TEXT}  `);
    });

    test('typing in either is in both, and undo is the same in both', async ({ page }) => {
      await go(page, 'b', 2, 2); // t|wo
      await go(page, 'a', 1, 4);
      const before = await page.evaluate(() => window.two.changes);
      await page.keyboard.type('X');
      await expectShown(page, 'oneX\ntwo\nthree\n');
      expect(await page.evaluate(() => window.two.changes)).toBe(before + 1);
      expect(await cursor(page, 'b')).toEqual({ line: 2, column: 2 });

      // A line added above the other cursor moves it along.
      await page.keyboard.press('Enter');
      expect(await cursor(page, 'b')).toEqual({ line: 3, column: 2 });

      await focus(page, 'b');
      await page.keyboard.type('Y');
      await expectShown(page, 'oneX\n\ntYwo\nthree\n');
      expect(await cursor(page, 'a')).toEqual({ line: 2, column: 1 });

      await focus(page, 'a');
      await page.keyboard.press('Control+KeyZ');
      await expectShown(page, 'oneX\n\ntwo\nthree\n');
      expect(await cursor(page, 'a')).toEqual({ line: 3, column: 2 });
      await focus(page, 'b');
      for (let i = 0; i < 3 && (await text(page)) !== TEXT; i++) await page.keyboard.press('Control+KeyZ');
      await expectShown(page, TEXT);

      for (let i = 0; i < 4; i++) await page.keyboard.press('Control+KeyY');
      await expectShown(page, 'oneX\n\ntYwo\nthree\n');

      // One of them goes: the other still has the whole history.
      await page.evaluate(() => {
        window.two.a.dispose();
        window.two.places.a.dispose();
      });
      await focus(page, 'b');
      for (let i = 0; i < 4; i++) await page.keyboard.press('Control+KeyZ');
      expect(await text(page)).toBe(TEXT);
    });

    test('a word typed is undone in one go, in either', async ({ page }) => {
      for (const side of ['a', 'b'] as const) {
        await go(page, side, 1, 4);
        await page.waitForTimeout(600); // a piece of typing of its own
        await page.keyboard.type('word', { delay: 20 });
        expect(await text(page)).toBe('oneword\ntwo\nthree\n');
        await page.keyboard.press('Control+KeyZ');
        expect(await text(page)).toBe(TEXT);
      }
    });

    test('a change in one view and at once one in the other are two steps', async ({ page }) => {
      await go(page, 'b', 2, 4);
      await go(page, 'a', 1, 4);
      await page.evaluate(() => {
        // In one go, so that no timer of the engine comes in between.
        window.two.a.runAction('copyLineDown');
        window.two.b.runAction('copyLineDown');
      });
      await expect.poll(() => text(page)).toBe('one\none\ntwo\ntwo\nthree\n');
      await page.keyboard.press('Control+KeyZ');
      expect(await text(page)).toBe('one\none\ntwo\nthree\n');
    });

    test('a tab in the back follows, and a new view opens where the first one is', async ({ page }) => {
      await go(page, 'a', 2, 1);
      await page.keyboard.type('new ');
      await page.evaluate(() => {
        const { b, places } = window.two;
        b.show(places.back);
      });
      await expectShown(page, 'one\nnew two\nthree\n');
      expect(await cursor(page, 'b')).toEqual({ line: 1, column: 1 });

      await page.evaluate(() => {
        const { b, places, session } = window.two;
        b.show(session.place(places.a));
      });
      await expectShown(page, 'one\nnew two\nthree\n');
      expect(await cursor(page, 'b')).toEqual({ line: 2, column: 5 });
      // A place is in one view at a time.
      await page.evaluate(() => window.two.b.show(window.two.places.a));
      expect(await cursor(page, 'a')).toBeNull();
      expect(await cursor(page, 'b')).toEqual({ line: 2, column: 5 });
    });

    test('a text put in from outside keeps every cursor, and can be undone', async ({ page }) => {
      await go(page, 'a', 2, 1);
      await go(page, 'b', 3, 1);
      await page.evaluate(() => window.two.session.replaceAll('one\ntwo\nTHREE\nfour\n'));
      await expectShown(page, 'one\ntwo\nTHREE\nfour\n');
      expect(await cursor(page, 'a')).toEqual({ line: 2, column: 1 });
      expect(await cursor(page, 'b')).toEqual({ line: 3, column: 1 });
      await focus(page, 'b');
      await page.keyboard.press('Control+KeyZ');
      await expectShown(page, TEXT);
    });

    test('the settings reach both views, and a tab in the back when it is shown', async ({ page }) => {
      const sizes = () =>
        page.evaluate(
          (lines) => ['#a', '#b'].map((side) => getComputedStyle(document.querySelector(side)!.querySelector(lines)!).fontSize),
          '.view-line, .cm-line, .ace_line',
        );
      await page.evaluate(() => window.fontSize(22));
      await expect.poll(sizes).toEqual(['22px', '22px']);
      await page.evaluate(() => window.two.b.show(window.two.places.back));
      await expect.poll(sizes).toEqual(['22px', '22px']);
    });
  });
}

test('codemirror: undo of a selection, and the browser’s own Undo, are the file’s too', async ({ page }) => {
  await open(page, 'codemirror');
  await go(page, 'a', 1, 4);
  await page.keyboard.type('X');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Control+KeyU');
  expect(await cursor(page, 'a')).not.toEqual({ line: 1, column: 3 });
  expect(await text(page)).toBe('oneX\ntwo\nthree\n');
  const browserUndo = (inputType: string) =>
    page
      .locator('#b .cm-content')
      .evaluate(
        (el, type) => el.dispatchEvent(new InputEvent('beforeinput', { inputType: type, bubbles: true, cancelable: true })),
        inputType,
      );
  await browserUndo('historyUndo');
  await expectShown(page, TEXT);
  await browserUndo('historyRedo');
  await expectShown(page, 'oneX\ntwo\nthree\n');
});
