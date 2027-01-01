// Nothing is lost or doubled: Reset All resets every tab but keeps compiler paths, a new
// terminal from a fresh page is one terminal, test-case edits survive a quick reload, and
// so do the folders open in Files and the open files (with their test case and STDIN).
import fs from 'node:fs';
import path from 'node:path';

import type { Settings, State, StdinTexts } from '../src/api/types';
import { expect, extraPython, test } from './fixtures';
import { clickTree, ioMode, openFile, sel } from './helpers';

const savedStdin = async (api: { call<T>(method: string, path: string): Promise<T> }, folder: string) =>
  (await api.call<StdinTexts>('GET', `/api/v1/stdin?folder=${encodeURIComponent(folder)}`)).texts;

test('Reset All resets every tab, terminal included, and keeps compiler paths and picked versions', async ({ api, launch }) => {
  const before = await api.call<Settings>('GET', '/api/v1/settings');
  await api.settings((s) => {
    s.editor.fontSize = before.editor.fontSize + 3;
    s.terminal.fontSize = before.terminal.fontSize + 5;
    s.terminal.scrollback = 1234;
    s.keybindings = { save: 'Mod+Alt+S' };
    s.languages.python = { ...s.languages.python, flags: '-X dev', paths: [extraPython()], skip: ['/opt/skip-me'], program: extraPython() };
  });
  const page = await launch();
  await page.keyboard.press('Control+Comma');
  await page.locator('.settings-tabs [role="tab"]', { hasText: 'General' }).click();
  await page.locator('.settings-modal').getByText('Reset All…').click();
  await page.locator('.dialog .btn', { hasText: 'Reset All' }).click();

  await expect
    .poll(async () => {
      const s = await api.call<Settings>('GET', '/api/v1/settings');
      return {
        fontSize: s.editor.fontSize,
        terminal: [s.terminal.fontSize, s.terminal.scrollback],
        keybindings: s.keybindings,
        flags: s.languages.python?.flags,
        paths: s.languages.python?.paths,
        skip: s.languages.python?.skip,
        program: s.languages.python?.program,
      };
    })
    .toEqual({
      fontSize: before.editor.fontSize,
      terminal: [before.terminal.fontSize, before.terminal.scrollback],
      keybindings: {},
      flags: expect.not.stringContaining('-X dev'),
      paths: [extraPython()],
      skip: ['/opt/skip-me'],
      program: extraPython(),
    });
});

test('a new terminal from a fresh page is one terminal', async ({ api, launch }) => {
  const st = await api.call<{ terminal: object }>('GET', '/api/v1/state');
  await api.call('PATCH', '/api/v1/state', { terminal: { ...st.terminal, open: false, tabs: [], active: 0, maximized: false } });
  const page = await launch();
  await page.keyboard.press('Control+Shift+Backquote');
  await expect(page.locator('.terminal.open .xterm')).toBeVisible();
  await page.waitForTimeout(800); // a second terminal would have started by now
  await expect(page.locator('.terminal-tab')).toHaveCount(1);
  const list = await api.call<{ terminals: unknown[] }>('GET', '/api/v1/terminals');
  expect(list.terminals).toHaveLength(1);
});

test('test-case edits survive a reload right after typing', async ({ api, workspace, launch }) => {
  workspace.put('sum.py', 'print(sum(map(int, input().split())))\n');
  const page = await launch();
  await openFile(page, 'sum.py');
  await ioMode(page, 'tests');
  await page.locator('textarea.case-input').fill('1 2 3');
  await page.reload(); // before the pause after which edits are saved
  await expect
    .poll(async () => {
      const c = await api.call<{ cases: { input: string }[] }>('GET', `/api/v1/cases?path=${encodeURIComponent('sum.py')}`);
      return c.cases[0]?.input;
    })
    .toBe('1 2 3');
});

for (const engine of ['monaco', 'codemirror', 'ace'] as const) {
  test(`the editor's own colours reach the card and the terminal (${engine})`, async ({ api, workspace, launch }) => {
    workspace.put('a.py', 'print(1)\n');
    await api.settings((s) => {
      s.editor.engine = engine;
      s.editor.colorThemes = {}; // Default
      s.editor.theme = 'light';
    });
    const page = await launch();
    const editorBg = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--editor-bg').trim());
    await openFile(page, 'a.py');
    // Never see-through: the terminal would take the dark palette in the light theme.
    await expect.poll(editorBg).toMatch(/^(#|rgb\()/);
    expect(await editorBg()).not.toMatch(/rgba\(.*,\s*0\)$/);
  });
}

test('the file tree marks the active file as tabs change', async ({ workspace, app }) => {
  workspace.put('a.py', 'print(1)\n');
  workspace.put('b.py', 'print(2)\n');
  await app.reload();
  await openFile(app, 'a.py');
  await openFile(app, 'b.py');
  const active = app.locator('.tree-row.active .tree-name');
  await expect(active).toHaveText('b.py');
  await app.locator('.tab', { hasText: 'a.py' }).click();
  await expect(active).toHaveText('a.py');
  await app.locator('.tab', { hasText: 'a.py' }).locator('.tab-close').click();
  await expect(active).toHaveText('b.py');
});

test('About Milli: who made it and how it was built, in Settings and from Ctrl+K', async ({ api, app }) => {
  const about = await api.call<{ version: string; author: string; builtBy: string; issues: string }>('GET', '/api/v1/about');
  expect(about.author).toBe('Gaurav Aggarwal');
  expect(about.issues).toMatch(/github\.com\/walgaur\/milli-editor\/issues$/);
  await app.keyboard.press('Control+k');
  await app.keyboard.type('about milli');
  await app.keyboard.press('Enter');
  const block = app.locator('.settings-block', { hasText: 'About Milli' });
  await expect(block).toBeVisible();
  await expect(block.locator('dd').first()).toHaveText(about.version);
  await expect(block).toContainText(about.builtBy);
  await expect(block).toContainText('Gaurav Aggarwal');
  await expect(block.locator('a', { hasText: 'issues' })).toHaveAttribute('href', about.issues);

  // Copy diagnostics: what a bug report needs, on the clipboard.
  await app.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await block.getByRole('button', { name: 'Copy diagnostics' }).click();
  await expect(app.locator('.toast')).toContainText('Diagnostics copied');
  const copied = await app.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain(`Milli ${about.version}`);
  expect(copied).toMatch(/\nSystem: .*, kernel /);
  expect(copied).toMatch(/\nLanguages:\n {2}\w+: /);
});

test('the folders open in Files stay open after a reload; a folder gone since is dropped', async ({ api, workspace: ws, launch }) => {
  ws.put('a/b/deep.py', '');
  ws.put('c/mid.py', '');
  ws.put('d/shut.py', '');
  const page = await launch();
  const name = (n: string) => page.locator('.tree-name', { hasText: new RegExp(`^${n.replace('.', '\\.')}$`) });
  const saved = async () => (await api.call<State>('GET', '/api/v1/state')).expandedFolders?.[ws.dir] ?? [];

  for (const dir of ['a', 'b', 'c']) await clickTree(page, dir);
  await expect(name('deep.py')).toBeVisible();
  await expect.poll(saved).toEqual(['a', 'a/b', 'c']);
  await page.reload();
  await expect(name('deep.py')).toBeVisible();
  await expect(name('mid.py')).toBeVisible();
  await expect(name('shut.py')).toHaveCount(0);

  await clickTree(page, 'c'); // closed
  await expect.poll(saved).toEqual(['a', 'a/b']);
  fs.rmSync(path.join(ws.dir, 'a', 'b'), { recursive: true });
  await page.reload();
  await expect(name('a')).toBeVisible();
  await expect(name('b')).toHaveCount(0);
  await expect(name('mid.py')).toHaveCount(0);
  await expect.poll(saved).toEqual(['a']);
});

test('a reload brings back the open files, the one shown, its picked test case and STDIN', async ({ api, workspace: ws, launch }) => {
  for (const name of ['a.py', 'b.py', 'c.py']) ws.put(name, 'print(1)\n');
  ws.put('.milli/tests/b.py.toml', "[[case]]\ninput = '1'\n\n[[case]]\ninput = '2'\n\n[[case]]\ninput = '3'\n");
  const page = await launch();
  const tabNames = () => page.locator('.tab .tab-name').allTextContents();
  const saved = async () => (await api.call<State>('GET', '/api/v1/state')).openFiles?.[ws.dir];

  await openFile(page, 'a.py');
  await ioMode(page, 'input');
  await page.locator(sel.stdin).fill('5 7');
  await openFile(page, 'b.py');
  await ioMode(page, 'tests');
  await page.locator('.case-pill', { hasText: /^3$/ }).click();
  await openFile(page, 'c.py');
  await page.locator('.tab', { hasText: 'b.py' }).click();
  await expect
    .poll(async () => JSON.stringify(await saved()))
    .toBe(JSON.stringify({ files: [{ path: 'a.py' }, { path: 'b.py', case: 2 }, { path: 'c.py' }], active: 'b.py' }));
  await expect.poll(() => savedStdin(api, ws.dir)).toEqual({ 'a.py': '5 7' });

  await page.reload();
  await expect.poll(tabNames).toEqual(['a.py', 'b.py', 'c.py']);
  await expect(page.locator('.tab.active .tab-name')).toHaveText('b.py');
  await expect(page.locator('.case-pill.active')).toHaveText('3');
  await page.locator('.tab', { hasText: 'a.py' }).click();
  await ioMode(page, 'input');
  await expect(page.locator(sel.stdin)).toHaveValue('5 7');

  // A file gone since isn't brought back.
  fs.rmSync(path.join(ws.dir, 'c.py'));
  await page.reload();
  await expect.poll(tabNames).toEqual(['a.py', 'b.py']);
  await expect(page.locator('.tab.active .tab-name')).toHaveText('a.py');
});

test('every tab keeps its STDIN, up to 16 KB each; a longer one is red, not kept and not run', async ({ api, workspace: ws, launch }) => {
  const names = Array.from({ length: 18 }, (_, i) => `f${String(i).padStart(2, '0')}.py`);
  for (const name of names) ws.put(name, 'print(1)\n');
  const page = await launch();
  // Just under 16 KB, in a few long lines (typing thousands of newlines is slow in a test, not when pasted).
  const full = (name: string) => `${name.repeat(170)}\n`.repeat(16);

  // 18 × 16 KB: each file's text is saved on its own, so all of them are kept.
  for (const name of names) {
    await openFile(page, name);
    await ioMode(page, 'input');
    await page.locator(sel.stdin).fill(full(name));
  }
  await expect.poll(async () => Object.keys(await savedStdin(api, ws.dir)).sort()).toEqual(names);
  await page.locator('.tab', { hasText: 'f03.py' }).click();
  await page.reload();
  await expect(page.locator('.tab')).toHaveCount(18);
  await ioMode(page, 'input');
  await expect(page.locator(sel.stdin)).toHaveValue(full('f03.py'));
  await expect(page.locator('.stdin-input.over-limit')).toHaveCount(0);

  // Over 16 KB: red, its size shown; not saved (the last text that fit stays) and not run.
  await page.locator(sel.stdin).fill(`${full('f03.py')}${'x'.repeat(100)}\n`);
  await expect(page.locator('.stdin-input.over-limit')).toBeVisible();
  await expect(page.locator('.over-limit-size')).toHaveText('16.1 KB / 16 KB');
  await page.keyboard.press('Control+Enter');
  await expect(page.locator('.toast')).toContainText('over 16 KB');
  await page.waitForTimeout(600);
  expect((await savedStdin(api, ws.dir))['f03.py']).toBe(full('f03.py'));
  // Shorter again: kept.
  await page.locator(sel.stdin).fill('1 2\n');
  await expect(page.locator('.stdin-input.over-limit')).toHaveCount(0);
  await expect(page.locator('.over-limit-size')).toHaveText('');
  await expect.poll(async () => (await savedStdin(api, ws.dir))['f03.py']).toBe('1 2\n');

  // Closing a tab drops its text.
  await page.locator('.tab', { hasText: 'f00.py' }).click({ button: 'right' });
  await page.locator('.context-menu .menu-item', { hasText: /^Close$/ }).click();
  await expect.poll(async () => 'f00.py' in (await savedStdin(api, ws.dir))).toBe(false);
});

test("a test case's input or expected output over 16 KB is red and says so", async ({ workspace: ws, launch }) => {
  ws.put('a.py', 'print(input())\n');
  const page = await launch();
  await openFile(page, 'a.py');
  await ioMode(page, 'tests');
  const big = 'x'.repeat((16 << 10) + 1);
  await page.locator('.case-input').fill(big);
  await expect(page.locator('.case-input.over-limit')).toBeVisible();
  await expect(page.locator('.case-expected.over-limit')).toHaveCount(0);
  await expect(page.locator('.case-too-big')).toHaveText(
    "Over 16 KB: not run, and none of this file's cases are saved, until it's shorter.",
  );
  await page.locator('.case-input').fill('1');
  await page.locator('.case-expected').fill(big);
  await expect(page.locator('.case-expected.over-limit')).toBeVisible();
  await expect(page.locator('.case-input.over-limit')).toHaveCount(0);
  await page.locator('.case-expected').fill('1');
  await expect(page.locator('.case-too-big')).toBeHidden();
});

test('Files shown or hidden stays that way after a reload', async ({ app: page }) => {
  const files = page.locator('.explorer');
  await expect(files).toBeVisible();
  await page.locator('.top-btn[aria-label="Files"]').click();
  await expect(files).toBeHidden();
  await page.reload();
  await expect(page.locator(sel.editorUp)).toBeVisible();
  await expect(files).toBeHidden();
  await page.locator('.top-btn[aria-label="Files"]').click();
  await expect(files).toBeVisible();
  await page.reload();
  await expect(page.locator(sel.editorUp)).toBeVisible();
  await expect(files).toBeVisible();
});
