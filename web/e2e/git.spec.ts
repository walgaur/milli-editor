// Git changes: markers in the tree, Show Changes (side by side or inline, against the last
// commit, including unsaved edits), and nothing at all when turned off or outside a repo.
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { changesTab, clickTree, escapeRegExp, fileTab, sel, statusItem, tabNames, unsavedTabs } from './helpers';

/** name → "git classes|badge" for every visible tree row. */
const rowInfo = (page: Page): Promise<Record<string, string>> =>
  page.evaluate((s) => {
    const out: Record<string, string> = {};
    for (const r of document.querySelectorAll(s.treeRow)) {
      const name = r.querySelector(s.treeName)?.textContent ?? '';
      const cls = [...r.classList].filter((c) => c.startsWith('git-')).join(' ');
      out[name] = `${cls}|${r.querySelector('.git-badge')?.textContent ?? '-'}`;
    }
    return out;
  }, sel);

async function openMenu(page: Page, name: string): Promise<void> {
  const row = page.locator(sel.treeRow).filter({ has: page.locator(sel.treeName, { hasText: new RegExp(`^${escapeRegExp(name)}$`) }) });
  await row.click({ button: 'right' });
}

const menuItems = (page: Page) => page.locator('.context-menu-item, .menu-item, [role="menuitem"]');

async function menuFor(page: Page, name: string): Promise<string[]> {
  await openMenu(page, name);
  await expect(menuItems(page).first()).toBeVisible();
  const items = (await menuItems(page).allTextContents()).map((t) => t.trim());
  await page.keyboard.press('Escape');
  await expect(menuItems(page)).toHaveCount(0);
  return items;
}

async function showChanges(page: Page, name: string): Promise<void> {
  await openMenu(page, name);
  await menuItems(page)
    .filter({ hasText: /^\s*Show Changes\s*$/ })
    .click();
  await expect(page.locator('.diff-view:not([hidden]) .diff-grid, .diff-view:not([hidden]) .diff-message').first()).toBeVisible();
}

const visibleDiff = (page: Page) => page.locator('.diff-view:not([hidden])');

test('git changes: markers and Show Changes', async ({ app: page, api, workspace: ws }) => {
  const long = Array.from({ length: 60 }, (_, i) => `// line ${i + 1}`).join('\n');
  ws.put('main.cpp', `#include <cstdio>\n${long}\nint main() {\n  puts("hi");\n  return 0;\n}\n`);
  ws.put('notes.txt', 'notes\n');
  ws.put('src/a.py', 'print(1)\n');
  ws.put('docs/readme.md', '# readme\n');
  ws.git('init', '-q');
  ws.git('add', '-A');
  ws.git('commit', '-q', '-m', 'first');
  ws.put('main.cpp', `#include <cstdio>\n${long}\nint main() {\n  puts("hello");\n  int x = 42;\n  return 0;\n}\n`);
  ws.put('new.py', 'print("new")\nprint("two")\n');
  ws.put('fresh/x.c', 'int x;\n');
  ws.put('src/a.py', 'print(2)\n');
  await api.settings((s) => {
    s.editor.gitChanges = true;
  });
  await page.reload();

  await test.step('markers on files and folders', async () => {
    await expect.poll(async () => (await rowInfo(page))['main.cpp']).toBe('git-M|M');
    const rows = await rowInfo(page);
    expect(rows['new.py']).toBe('git-U|U');
    expect(rows['notes.txt']).toBe('|-');
    expect(rows.src).toBe('git-dir|');
    expect(rows.fresh).toBe('git-U|');
    expect(rows.docs).toBe('|-');
    await clickTree(page, 'src');
    await expect.poll(async () => (await rowInfo(page))['a.py']).toBe('git-M|M');
  });

  await test.step('Show Changes only for changed files', async () => {
    expect(await menuFor(page, 'main.cpp')).toContain('Show Changes');
    expect(await menuFor(page, 'notes.txt')).not.toContain('Show Changes');
  });

  await test.step('side by side (on a wide window), with counts, marks and folds', async () => {
    await page.setViewportSize({ width: 1920, height: 900 });
    await showChanges(page, 'main.cpp');
    await expect(page.locator('.diff-grid.split')).toBeVisible();
    // A tab of its own, after the file's.
    expect(await tabNames(page)).toEqual(['main.cpp', 'main.cpp']);
    await expect(changesTab(page, 'main.cpp')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.diff-stats')).toHaveText('+2−1');
    await expect(page.locator('.diff-text.del')).toHaveText(['  puts("hi");']);
    await expect(page.locator('.diff-text.add')).toHaveText(['  puts("hello");', '  int x = 42;']);
    await expect(page.locator('.diff-text mark')).toHaveText(['i', 'ello']);
    await expect(page.locator('.diff-fold')).toHaveCount(1);
    await expect(page.locator('.diff-fold')).toContainText('unchanged lines');
    await page.locator('.diff-fold').click();
    await expect(page.locator('.diff-fold')).toHaveCount(0);
    expect(await page.locator('.diff-text.same').count()).toBeGreaterThan(60);
  });

  await test.step('inline; beside the code; clicking a line goes there', async () => {
    await page.locator('.diff-layout-btn', { hasText: 'Inline' }).click();
    await expect(page.locator('.diff-grid.inline')).toBeVisible();
    await changesTab(page, 'main.cpp').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Split right' }).click();
    await expect(page.locator('.pane.editor-area')).toHaveCount(2);
    await page.locator('.diff-text.add', { hasText: 'int x' }).click();
    await expect(visibleDiff(page)).toHaveCount(1);
    await expect(statusItem(page, 'cursor')).toHaveText(/^Ln 64,/);
  });

  await test.step('typing in the editor shows in the diff; inline is remembered; Esc closes', async () => {
    await page.keyboard.type('// typed, not saved\n');
    await expect(page.locator('.diff-text.add', { hasText: 'typed, not saved' })).toHaveCount(1);
    await page.locator('.diff-body').focus();
    await page.keyboard.press('Escape');
    await expect(page.locator('.pane.editor-area')).toHaveCount(1);
    await showChanges(page, 'main.cpp');
    await expect(page.locator('.diff-grid.inline')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(visibleDiff(page)).toHaveCount(0);
  });

  await test.step("a changed file's tab offers Show Changes too", async () => {
    await fileTab(page, 'main.cpp').click({ button: 'right' });
    await page.locator('.context-menu .menu-item', { hasText: /^Show Changes$/ }).click();
    await expect(visibleDiff(page).locator('.diff-grid')).toBeVisible();
    await expect(page.locator('.diff-body')).toBeFocused(); // loaded: Esc is the diff's
    await page.keyboard.press('Escape');
    await expect(visibleDiff(page)).toHaveCount(0);
  });

  await test.step('a new file is all added', async () => {
    await showChanges(page, 'new.py');
    await expect(page.locator('.diff-text.add')).toHaveCount(2);
    await expect(page.locator('.diff-text.del')).toHaveCount(0);
    await page.keyboard.press('Escape');
  });

  await test.step('without room for two columns, one column', async () => {
    await showChanges(page, 'main.cpp');
    await page.locator('.diff-layout-btn', { hasText: 'Side by side' }).click();
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 1000, height: 800 });
    await showChanges(page, 'main.cpp');
    await expect(page.locator('.diff-view.narrow .diff-grid.inline')).toBeVisible();
    await page.keyboard.press('Escape');
  });

  await test.step('a commit made outside Milli clears the markers; a change on disk marks again', async () => {
    await page.keyboard.press('Control+s');
    await expect(unsavedTabs(page)).toHaveCount(0);
    ws.git('add', '-A');
    ws.git('commit', '-q', '-m', 'second');
    await expect
      .poll(async () => {
        const r = await rowInfo(page);
        return [r['main.cpp'], r['new.py'], r.src];
      })
      .toEqual(['|-', '|-', '|-']);
    ws.put('notes.txt', 'notes\nmore\n');
    await expect.poll(async () => (await rowInfo(page))['notes.txt']).toBe('git-M|M');
  });

  await test.step('only the line endings changed: it says so', async () => {
    ws.put('notes.txt', ws.git('show', 'HEAD:notes.txt').replaceAll('\n', '\r\n'));
    await expect.poll(async () => (await rowInfo(page))['notes.txt']).toBe('git-M|M');
    await showChanges(page, 'notes.txt');
    await expect(visibleDiff(page).locator('.diff-message')).toHaveText('Only the line endings changed, from LF to CRLF.');
    await page.keyboard.press('Escape');
  });

  await test.step('turned off: no markers, no Show Changes', async () => {
    await api.settings((s) => {
      s.editor.gitChanges = false;
    });
    await page.reload();
    await expect(page.locator(sel.treeName).first()).toBeVisible();
    await page.waitForTimeout(1000); // markers would have arrived by now
    expect((await rowInfo(page))['notes.txt']).toBe('|-');
    expect(await menuFor(page, 'notes.txt')).not.toContain('Show Changes');
  });
});

test('a folder that is not a repository gets no markers', async ({ app: page, workspace: ws }) => {
  ws.put('a.txt', 'a\n');
  await page.reload();
  await expect(page.locator(sel.treeName, { hasText: 'a.txt' })).toBeVisible();
  await page.waitForTimeout(1000);
  expect((await rowInfo(page))['a.txt']).toBe('|-');
});
