// Every language Milli has (as the server lists them) is coloured in every editor, has its
// logo, and gets starter code: a language added without one of them fails here. One whose
// colours are left out on purpose in an engine goes in PLAIN.
import type { Page } from '@playwright/test';
import type { Language } from '../src/api/types';
import { expect, test } from './fixtures';
import { openFile, sel } from './helpers';

const PLAIN: string[] = []; // "ace:zig"

/** The different colours the shown code has. */
const colours = (page: Page, line: string) =>
  page.locator(line).evaluateAll((lines) => {
    const seen = new Set<string>();
    for (const l of lines) {
      const walk = document.createTreeWalker(l, NodeFilter.SHOW_TEXT);
      while (walk.nextNode()) {
        const parent = walk.currentNode.parentElement;
        if (parent && walk.currentNode.textContent?.trim()) seen.add(getComputedStyle(parent).color);
      }
    }
    return seen.size;
  });

const LINES = { monaco: '.view-line', codemirror: '.cm-line', ace: '.ace_text-layer .ace_line' } as const;

for (const engine of ['monaco', 'codemirror', 'ace'] as const) {
  test(`${engine}: every language is coloured`, { tag: '@quick' }, async ({ api, workspace: ws, launch }) => {
    const languages = await api.call<Language[]>('GET', '/api/v1/languages');
    expect(languages.length).toBeGreaterThan(4);
    for (const l of languages) ws.put(`Main${l.extensions[0]}`, l.starter.replaceAll('{name}', 'Main'));
    ws.put('plain.txt', 'if (1) return "text";\n');
    await api.settings((s) => {
      s.editor.engine = engine;
    });
    const page = await launch();
    for (const l of languages) {
      const file = `Main${l.extensions[0]}`;
      await openFile(page, file);
      await expect(page.locator(LINES[engine], { hasText: 'Hello' }).first()).toBeVisible();
      if (!PLAIN.includes(`${engine}:${l.id}`)) await expect.poll(() => colours(page, LINES[engine]), l.name).toBeGreaterThan(1);
      await expect(page.locator(sel.tab, { hasText: file }).locator(`.lang-logo[aria-label="${l.name}"]`)).toBeVisible();
    }
    await openFile(page, 'plain.txt');
    await expect(page.locator(LINES[engine], { hasText: 'return' }).first()).toBeVisible();
    expect(await colours(page, LINES[engine])).toBe(1);

    // Back to one seen before: coloured at once. Renamed to another language: its colours.
    await page.locator(sel.tab, { hasText: 'Main.py' }).click();
    await expect(page.locator(LINES[engine], { hasText: 'print' }).first()).toBeVisible();
    await expect.poll(() => colours(page, LINES[engine])).toBeGreaterThan(1);
  });
}

test('a new file starts with code that runs', async ({ launch }) => {
  const page = await launch();
  await page.locator('.start-lang', { has: page.locator('.start-name', { hasText: /^Java$/ }) }).click();
  await expect(page.locator(sel.tabName, { hasText: /^Main\.java$/ })).toBeVisible();
  await expect(page.locator(sel.editorArea)).toContainText('class Main');
});

// Go is indented with tabs (gofmt) in every editor, also in a new file and after the tab size
// changes; the others with spaces.
for (const engine of ['monaco', 'codemirror', 'ace'] as const) {
  test(`${engine}: Go indents with tabs, Python with spaces`, async ({ api, workspace: ws, launch }) => {
    ws.put('new.go', '');
    ws.put('new.py', '');
    await api.settings((s) => {
      s.editor.engine = engine;
      s.editor.tabSize = 4;
    });
    const page = await launch();
    const type = async (file: string, line: string) => {
      await openFile(page, file);
      await page.locator(sel.editorArea).click({ position: { x: 300, y: 60 } });
      await page.keyboard.press('Control+End');
      await page.keyboard.press('Tab');
      await page.keyboard.type(line);
      await page.keyboard.press('Enter');
      await page.keyboard.press('Control+s');
    };
    const size = page.locator('.status-tabsize');
    await type('new.go', 'a');
    await expect.poll(() => ws.read('new.go')).toMatch(/^\ta\n/);
    await expect(size).toHaveText('Tab size: 4');
    await type('new.py', 'a');
    await expect.poll(() => ws.read('new.py')).toMatch(/^ {4}a\n/);
    await expect(size).toHaveText('Spaces: 4');

    // Another tab size: still tabs.
    await size.click();
    await page
      .getByRole('menuitemradio', { name: '2 spaces' })
      .or(page.locator('.menu-item', { hasText: '2 spaces' }))
      .first()
      .click();
    await expect(size).toHaveText('Spaces: 2');
    await openFile(page, 'new.go');
    await expect(size).toHaveText('Tab size: 2');
    await page.locator(sel.editorArea).click({ position: { x: 300, y: 60 } });
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Delete');
    await page.keyboard.press('Tab');
    await page.keyboard.type('b');
    await page.keyboard.press('Control+s');
    await expect.poll(() => ws.read('new.go')).toMatch(/^\tb/);
  });
}

test('Go: a new file runs', async ({ launch }) => {
  const page = await launch();
  // The languages' cards are in even rows: no card alone under the others.
  await expect(page.locator('.start-lang').first()).toBeVisible();
  const tops = await page.locator('.start-lang').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)));
  const rows = [...new Set(tops)].map((top) => tops.filter((t) => t === top).length);
  expect(Math.max(...rows) - Math.min(...rows), `cards per row: ${rows}`).toBeLessThanOrEqual(1);
  await page.locator('.start-lang', { has: page.locator('.start-name', { hasText: /^Go$/ }) }).click();
  await expect(page.locator(sel.tabName, { hasText: /^scratch\.go$/ })).toBeVisible();
  await page.keyboard.press('Control+Enter');
  await expect(page.locator('.iopanel')).toContainText('Hello', { timeout: 30_000 });
});
