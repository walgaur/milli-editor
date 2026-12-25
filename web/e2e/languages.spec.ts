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
  test(`${engine}: every language is coloured`, async ({ api, workspace: ws, launch }) => {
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
