// Editing a file in each engine, a file changed on disk while it's edited, a program
// stopped when its tab closes, and a tab's menu.
import fs from 'node:fs';
import path from 'node:path';
import type { Locator } from '@playwright/test';
import type { RunList } from '../src/api/types';
import { expect, test } from './fixtures';
import {
  closeTab,
  currentTab,
  editorEnd,
  escapeRegExp,
  fileTab,
  hint,
  LINES,
  openFile,
  panel,
  panelPane,
  renameBox,
  sel,
  statusItem,
  tabNames,
  terminalScreen,
  unsavedTabs,
} from './helpers';

for (const engine of ['monaco', 'codemirror', 'ace'] as const) {
  test(`${engine}: type, save and run`, { tag: '@quick' }, async ({ api, workspace: ws, launch }) => {
    ws.put('seven.py', 'n = 1\nprint(n * 7)\n');
    await api.settings((s) => {
      s.editor.engine = engine;
      s.editor.autoSave = 'off';
    });
    const page = await launch();
    await openFile(page, 'seven.py');
    await page.locator('.editor-area').click({ position: { x: 300, y: 60 } });
    await page.keyboard.press('Control+Home');
    await page.keyboard.press('End');
    await page.keyboard.type('1'); // n = 11
    await expect(currentTab(page).and(unsavedTabs(page))).toHaveCount(1);
    await page.keyboard.press('Control+KeyS');
    await expect.poll(() => ws.read('seven.py')).toBe('n = 11\nprint(n * 7)\n');
    await expect(unsavedTabs(page)).toHaveCount(0);
    await page.keyboard.press('Control+Enter');
    await expect(panelPane(page, 'input')).toContainText('77');
  });
}

for (const engine of ['monaco', 'codemirror', 'ace'] as const) {
  test(`${engine}: brackets close by themselves, and Tab goes to the next tab stop`, async ({ api, workspace: ws, launch }) => {
    ws.put('a.py', 'x = 1\n\ny = 2\nz = 3\n');
    await api.settings((s) => {
      s.editor.engine = engine;
      s.editor.autoSave = 'off';
    });
    const page = await launch();
    await openFile(page, 'a.py');
    await editorEnd(page);
    await page.keyboard.press('Control+Home');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.type('f(1'); // the closing one is there already
    await page.keyboard.type(')'); // and typed over
    await page.keyboard.press('Tab');
    await page.keyboard.type('#');
    // Lines selected: they move in, and back out with Shift.
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Home');
    await page.keyboard.press('Shift+ArrowDown');
    await page.keyboard.press('Shift+End');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Control+KeyS');
    await expect.poll(() => ws.read('a.py')).toBe('x = 1\nf(1)    #\n    y = 2\n    z = 3\n');
  });
}

test('the cursor and the scroll stay, going to another file and back and changing the editor', async ({ api, workspace: ws, launch }) => {
  ws.put('a.py', Array.from({ length: 300 }, (_, i) => `line_${i + 1} = 1`).join('\n'));
  ws.put('b.py', 'b = 1\n');
  await api.settings((s) => {
    s.editor.engine = 'monaco';
  });
  const page = await launch();
  await openFile(page, 'b.py');
  await openFile(page, 'a.py');
  await statusItem(page, 'cursor').click();
  await page.keyboard.type('200');
  await page.keyboard.press('Enter');
  await page.keyboard.press('End');
  const cursor = statusItem(page, 'cursor');
  await expect(cursor).toHaveText('Ln 200, Col 13');
  // Scrolled a little further down than the cursor needs.
  await page.mouse.move(500, 400);
  await page.mouse.wheel(0, 200);
  /** The first line on screen. */
  const firstLine = () =>
    page.evaluate(() => {
      const top = document.querySelector('.editor-body')!.getBoundingClientRect().top;
      const on = [...document.querySelectorAll('.view-line, .cm-line, .ace_line')].filter(
        (l) => l.getBoundingClientRect().bottom > top + 8,
      );
      return Math.min(...on.map((l) => Number(l.textContent?.match(/line_(\d+)/)?.[1] ?? 999)));
    });
  await page.waitForTimeout(200);
  const before = await firstLine();
  expect(before).toBeGreaterThan(170);

  for (const engine of ['Monaco', 'CodeMirror', 'Ace', 'Monaco']) {
    if (!(await statusItem(page, 'engine').textContent())?.includes(engine)) {
      await statusItem(page, 'engine').click();
      await page.locator('.popup-item', { hasText: new RegExp(`^${engine}`) }).click();
      await expect(statusItem(page, 'engine')).toContainText(engine);
      await expect(cursor).toHaveText('Ln 200, Col 13');
    }
    await fileTab(page, 'b.py').click();
    await expect(cursor).toHaveText('Ln 1, Col 1');
    await fileTab(page, 'a.py').click();
    await expect(cursor).toHaveText('Ln 200, Col 13');
    await expect.poll(async () => Math.abs((await firstLine()) - before), { message: engine }).toBeLessThan(4);
  }
});

test('a file changed on disk while it is edited is never saved over without asking', async ({ api, workspace: ws, launch }) => {
  ws.put('c.py', 'n = 1\n');
  await api.settings((s) => {
    s.editor.autoSave = 'off';
  });
  const page = await launch();
  await openFile(page, 'c.py');
  await page.locator('.editor-area').click({ position: { x: 300, y: 60 } });
  await page.keyboard.press('Control+Home');
  await page.keyboard.press('End');
  await page.keyboard.type('2'); // n = 12, not saved
  ws.put('c.py', 'n = 3\n'); // changed elsewhere meanwhile
  const notice = page.locator('.notice-bar:not(.case-notice, .board-notice)');
  await expect(notice).toHaveAttribute('data-kind', 'external');

  // Saving anyway is refused and asked about; the disk keeps the other change.
  await page.keyboard.press('Control+KeyS');
  await expect(notice).toHaveAttribute('data-kind', 'conflict');
  expect(ws.read('c.py')).toBe('n = 3\n');

  await notice.getByRole('button', { name: 'Overwrite' }).click();
  await expect.poll(() => ws.read('c.py')).toBe('n = 12\n');
  await expect(notice).toBeHidden();
});

test('closing a tab stops its program', async ({ api, workspace: ws, launch }) => {
  ws.put('spin.py', 'import time\nwhile True:\n    time.sleep(0.1)\n');
  const page = await launch();
  await openFile(page, 'spin.py');
  await page.keyboard.press('Control+Enter');
  const running = async () => (await api.call<RunList>('GET', '/api/v1/runs')).runs.length;
  await expect.poll(running).toBe(1);
  await closeTab(page, 'spin.py');
  await expect.poll(running).toBe(0);
});

test("a tab's right-click menu is Milli's: rename; close others, to the right, all", async ({ workspace: ws, launch }) => {
  for (const name of ['a.py', 'b.py', 'c.py']) ws.put(name, 'print(1)\n');
  const page = await launch();
  for (const name of ['a.py', 'b.py', 'c.py']) await openFile(page, name);
  const names = () => tabNames(page);
  const pick = async (tab: string, item: string) => {
    await fileTab(page, tab).click({ button: 'right' });
    await page.locator('.context-menu .menu-item', { hasText: new RegExp(`^${item}$`) }).click();
  };

  // The last tab has nothing to its right.
  await fileTab(page, 'c.py').click({ button: 'right' });
  await expect(page.locator('.context-menu .menu-item')).toHaveText([
    'Maximize (Ctrl+Shift+M)',
    'Fold',
    'Close',
    'Close Others',
    'Close All',
    'Copy Path',
    'Copy Relative Path',
    'Open in File Manager',
    'Rename',
  ]);
  await page.keyboard.press('Escape');

  // Rename in place: Esc keeps the name; Enter renames the file (on disk too).
  await pick('c.py', 'Rename');
  const box = renameBox(page);
  await expect(box).toBeFocused();
  await expect(box).toHaveValue('c.py');
  await page.keyboard.type('nope');
  await page.keyboard.press('Escape');
  await expect(box).toHaveCount(0);
  await expect.poll(names).toEqual(['a.py', 'b.py', 'c.py']);
  await pick('c.py', 'Rename');
  await page.keyboard.type('renamed'); // over the selected name, the extension kept
  await page.keyboard.press('Enter');
  await expect.poll(names).toEqual(['a.py', 'b.py', 'renamed.py']);
  expect(fs.existsSync(path.join(ws.dir, 'renamed.py')) && !fs.existsSync(path.join(ws.dir, 'c.py'))).toBe(true);
  // A name already taken: the box stays, marked.
  await pick('renamed.py', 'Rename');
  await page.keyboard.type('a');
  await page.keyboard.press('Enter');
  await expect(page.locator(`${sel.renameBox}.invalid`)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect.poll(names).toEqual(['a.py', 'b.py', 'renamed.py']);

  await pick('a.py', 'Close to the Right');
  await expect.poll(names).toEqual(['a.py']);
  for (const name of ['b.py', 'renamed.py']) await openFile(page, name);
  await pick('b.py', 'Close Others');
  await expect.poll(names).toEqual(['b.py']);
  await pick('b.py', 'Close All');
  await expect.poll(names).toEqual([]);
});

test('the tab bar lines up: "+" and the new-file box are centred on the tabs', async ({ workspace: ws, launch }) => {
  ws.put('a.py', 'print(1)\n');
  const page = await launch();
  await openFile(page, 'a.py');
  const middle = async (selector: string) => {
    const box = await page.locator(selector).first().boundingBox();
    if (!box) throw new Error(`${selector} is not shown`);
    return box.y + box.height / 2;
  };
  // Polled: the bar may still be settling (fonts, the UI size) when first measured.
  const offset = async (selector: string) => Math.abs((await middle(selector)) - (await middle('.tab .tab-name')));
  await expect.poll(() => offset('.tab .tab-close')).toBeLessThanOrEqual(1);
  await expect.poll(() => offset(sel.newFile)).toBeLessThanOrEqual(1);
  await page.locator(sel.newFile).click();
  await expect.poll(() => offset('.tab-name-input:visible')).toBeLessThanOrEqual(1);
});

for (const [target, theme, final] of [
  ['ace', 'default', 'rgb(40, 44, 52)'], // One Dark
  ['codemirror', 'monokai', 'rgb(39, 40, 34)'],
  ['codemirror', 'default', 'rgb(30, 31, 36)'], // Milli's own dark: its sections' tone, as Monaco's Default
] as const) {
  test(`switching to ${target} (${theme}) gives the tabs its theme's colour straight away, nothing in between`, async ({
    api,
    workspace: ws,
    launch,
  }) => {
    ws.put('a.cpp', 'int main() {}\n');
    await api.settings((s) => {
      s.editor.engine = 'monaco';
      s.editor.theme = 'dark';
      s.editor.colorThemes = theme === 'default' ? {} : { [target]: theme };
    });
    const page = await launch();
    await openFile(page, 'a.cpp');
    const editorBg = () => page.evaluate(() => document.documentElement.style.getPropertyValue('--editor-bg'));
    await expect.poll(editorBg).not.toBe('');
    // Every background the editor card (and so the tabs) is given from here on.
    await page.evaluate(() => {
      const seen: string[] = [];
      (window as unknown as { seen: string[] }).seen = seen;
      new MutationObserver(() => seen.push(document.documentElement.style.getPropertyValue('--editor-bg'))).observe(
        document.documentElement,
        {
          attributes: true,
          attributeFilter: ['style'],
        },
      );
    });
    const before = await editorBg();
    await statusItem(page, 'engine').click();
    await page.locator('.popup-item', { hasText: new RegExp(`^${target === 'ace' ? 'Ace' : 'CodeMirror'}`) }).click();
    await expect.poll(editorBg).toBe(final);
    const seen = await page.evaluate(() => [...new Set((window as unknown as { seen: string[] }).seen)]);
    // Only the new colour ever shows (none in between); with both Defaults on the sections' tone, nothing changes at all.
    expect(seen.filter((c) => c !== before && c !== final)).toEqual([]);
  });
}

for (const [engine, dark, light] of [
  ['monaco', 'dark-plus', 'Light+'],
  ['codemirror', 'monokai', 'GitHub Light'],
  ['ace', 'monokai', 'Chrome'],
] as const) {
  test(`${engine}: Light/Dark changes the app only; the editor and its tabs keep the colour theme`, async ({
    api,
    workspace: ws,
    launch,
  }) => {
    ws.put('a.cpp', 'int main() {}\n');
    ws.put('b.cpp', 'int main() {}\n');
    await api.settings((s) => {
      s.editor.engine = engine;
      s.editor.theme = 'dark';
      s.editor.colorThemes = { [engine]: dark };
    });
    const page = await launch();
    await openFile(page, 'a.cpp');
    await openFile(page, 'b.cpp');
    // How light a colour is (0 black … 1 white), in whatever form the browser gives it.
    const lightness = (selector: string, prop: 'color' | 'backgroundColor') =>
      page
        .locator(selector)
        .first()
        .evaluate((el, p) => {
          const ctx = document.createElement('canvas').getContext('2d');
          if (!ctx) return -1;
          ctx.fillStyle = getComputedStyle(el)[p];
          ctx.fillRect(0, 0, 1, 1);
          const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
          return (r * 299 + g * 587 + b * 114) / 1000 / 255;
        }, prop);
    const mode = () => page.evaluate(() => document.documentElement.dataset.theme);
    const card = () => lightness('.editor-area', 'backgroundColor');
    const checkTabs = async (editorIsDark: boolean) => {
      for (const tab of ['.tab.active .tab-name', '.tab:not(.active) .tab-name']) {
        const text = expect.poll(() => lightness(tab, 'color'), { message: tab });
        if (editorIsDark) await text.toBeGreaterThan(0.5);
        else await text.toBeLessThan(0.5);
      }
    };

    await expect.poll(card).toBeLessThan(0.3);
    await checkTabs(true);

    // Light: the app goes light, the dark editor and its tabs stay as they are.
    await page.locator('.theme-toggle').click();
    await expect.poll(mode).toBe('light');
    await expect.poll(() => lightness('body', 'backgroundColor')).toBeGreaterThan(0.8);
    expect(await card()).toBeLessThan(0.3);
    await checkTabs(true);
    // The terminal matches the editor (its default theme), its tabs too.
    await page.keyboard.press('Control+Backquote');
    await expect(terminalScreen(page)).toBeVisible();
    await expect.poll(() => lightness('.terminal-tab .panel-name', 'color')).toBeGreaterThan(0.5);
    await page.keyboard.press('Control+Backquote');

    // No file open: the Start screen is on the editor card, so it's dark too, its text light.
    for (let i = 0; i < 2; i++) await closeTab(page);
    await expect(page.locator('.start-title')).toBeVisible();
    expect(await card()).toBeLessThan(0.3);
    await expect.poll(() => lightness('.start-title', 'color')).toBeGreaterThan(0.6);
    await page.reload();
    await expect(page.locator('.start-title')).toBeVisible();
    await expect.poll(card).toBeLessThan(0.3);
    await expect.poll(() => lightness('.start-title', 'color')).toBeGreaterThan(0.6);
    await openFile(page, 'a.cpp');
    await openFile(page, 'b.cpp');

    // A light editor theme in the light app, then the app back to dark: the editor stays light.
    await statusItem(page, 'colortheme').click();
    await page.locator('.popup-item', { hasText: new RegExp(`^${light.replace('+', '\\+')}$`) }).click();
    expect(await mode()).toBe('light');
    await expect.poll(card).toBeGreaterThan(0.8);
    await checkTabs(false);
    await page.locator('.theme-toggle').click();
    await expect.poll(mode).toBe('dark');
    await expect.poll(() => lightness('body', 'backgroundColor')).toBeLessThan(0.3);
    expect(await card()).toBeGreaterThan(0.8);
    await checkTabs(false);
  });
}

test('a long file name scrolls while hovered, in Files and on its tab; the hint has it in full', async ({ workspace: ws, launch }) => {
  const long = 'frequency-of-frequencies-with-a-much-longer-name-than-fits.cpp';
  ws.put(`cpp_toolkit/${long}`, 'int main() {}\n');
  ws.put('a.py', 'print(1)\n');
  const page = await launch();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.locator('.tree-name', { hasText: /^cpp_toolkit$/ }).click();
  await page.locator('.tree-name', { hasText: long }).click();
  const row = page.locator('.tree-row', { has: page.locator('.tree-name', { hasText: long }) });
  const tab = fileTab(page, long);
  await expect(tab).toBeVisible();

  for (const [where, el] of [
    ['Files', row],
    ['the tab', tab],
  ] as const) {
    await page.mouse.move(0, 0); // none where it has just clicked
    await el.hover();
    await expect(hint(page), where).toContainText(new RegExp(`^${escapeRegExp(long)}`));
    const name = el.locator('.tree-name, .tab-name');
    await expect(name, where).toHaveClass(/marquee/);
    // It moves: the text is somewhere else a moment later.
    const x = () => name.locator('.marquee-text').evaluate((t) => t.getBoundingClientRect().x);
    const first = await x();
    await expect.poll(x, { message: where }).not.toBe(first);
    await page.mouse.move(0, 0);
    await expect(name, where).not.toHaveClass(/marquee/);
  }

  // A name that fits doesn't move.
  const short = page.locator('.tree-row', { has: page.locator('.tree-name', { hasText: /^a\.py$/ }) });
  await short.hover();
  await page.waitForTimeout(300);
  await expect(short.locator('.tree-name')).not.toHaveClass(/marquee/);
});

for (const engine of ['monaco', 'codemirror', 'ace'] as const) {
  test(`${engine}: a middle click doesn’t paste into the code, wherever it is`, async ({ api, workspace: ws, launch }) => {
    await api.settings((s) => {
      s.editor.engine = engine;
    });
    ws.put('a.txt', 'chosen word\nsecond line\n');
    ws.put('b.txt', 'b\n');
    const page = await launch();
    await openFile(page, 'b.txt');
    await openFile(page, 'a.txt');
    const line = page.locator(LINES[engine]).first();
    await expect(line).toContainText('chosen');
    const at = async (what: Locator, dx: number) => {
      const box = await what.boundingBox();
      if (!box) throw new Error('not shown');
      return [box.x + dx, box.y + box.height / 2] as const;
    };
    // Linux keeps what was selected last for the middle click.
    await page.mouse.dblclick(...(await at(line, 20)));
    await page.waitForTimeout(200);
    const middle = async (x: number, y: number) => {
      await page.mouse.click(x, y, { button: 'middle' });
      await page.waitForTimeout(200);
    };
    await middle(...(await at(line, 60)));
    await middle(...(await at(page.locator('.statusbar'), 300)));
    await middle(...(await at(fileTab(page, 'b.txt'), 20)));
    await expect(fileTab(page, 'b.txt')).toHaveCount(0); // it still closes a tab
    await expect(unsavedTabs(page)).toHaveCount(0);

    // A text box is pasted into, as everywhere on Linux.
    await panel(page, 'input');
    await page.mouse.dblclick(...(await at(line, 20)));
    await page.waitForTimeout(200);
    await page.locator(sel.stdin).click({ button: 'middle' });
    await expect(page.locator(sel.stdin)).toHaveValue('chosen');
    await expect(unsavedTabs(page)).toHaveCount(0);
  });
}
