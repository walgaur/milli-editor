// Nothing is lost or doubled: Reset All resets every tab but keeps compiler paths, a new
// terminal from a fresh page is one terminal, and test-case edits survive a quick reload.

import type { Settings } from '../src/api/types';
import { expect, extraPython, test } from './fixtures';
import { ioMode, openFile } from './helpers';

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
  await page.locator('.case-input-wrap textarea.case-input').fill('1 2 3');
  await page.reload(); // before the pause after which edits are saved
  await expect
    .poll(async () => {
      const c = await api.call<{ cases: { input: string }[] }>('GET', `/api/v1/cases?path=${encodeURIComponent('sum.py')}`);
      return c.cases[0]?.input;
    })
    .toBe('1 2 3');
});

for (const engine of ['monaco', 'codemirror', 'ace', 'prism'] as const) {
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
});
