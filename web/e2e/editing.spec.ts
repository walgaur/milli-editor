// Editing a file in each engine, a file changed on disk while it's edited, and a program
// stopped when its tab closes.
import type { RunList, Settings } from '../src/api/types';
import { expect, test } from './fixtures';
import { openFile } from './helpers';

for (const engine of ['monaco', 'codemirror', 'ace'] as const) {
  test(`${engine}: type, save and run`, async ({ api, workspace: ws, launch }) => {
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
    await expect(page.locator('.tab.active.unsaved')).toHaveCount(1);
    await page.keyboard.press('Control+KeyS');
    await expect.poll(() => ws.read('seven.py')).toBe('n = 11\nprint(n * 7)\n');
    await expect(page.locator('.tab.unsaved')).toHaveCount(0);
    await page.keyboard.press('Control+Enter');
    await expect(page.locator('.iopanel')).toContainText('77');
  });
}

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
  const notice = page.locator('.notice-bar:not(.case-notice)');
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
  await page.locator('.tab', { hasText: 'spin.py' }).locator('.tab-close').click();
  await expect.poll(running).toBe(0);
});

for (const [target, theme, final] of [
  ['ace', 'default', 'rgb(40, 44, 52)'], // One Dark
  ['codemirror', 'monokai', 'rgb(39, 40, 34)'],
  ['codemirror', 'default', 'rgb(21, 22, 26)'], // Milli's own dark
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
      s.editor.colorThemes = theme === 'default' ? {} : { [target]: { dark: theme, light: '' } };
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
    await page.locator('.status-engine').click();
    await page.locator('.popup-item', { hasText: new RegExp(`^${target === 'ace' ? 'Ace' : 'CodeMirror'}`) }).click();
    await expect.poll(editorBg).toBe(final);
    const seen = await page.evaluate(() => [...new Set((window as unknown as { seen: string[] }).seen)]);
    expect(seen.filter((c) => c !== before)).toEqual([final]);
  });
}

test('the editor and the app are light or dark together: Light/Dark switches theme, and a theme switches Light/Dark', async ({
  api,
  workspace: ws,
  launch,
}) => {
  ws.put('a.cpp', 'int main() {}\n');
  await api.settings((s) => {
    s.editor.engine = 'monaco';
    s.editor.theme = 'dark';
    s.editor.colorThemes = { monaco: { dark: 'dark-plus', light: 'light-plus' } };
  });
  const page = await launch();
  await openFile(page, 'a.cpp');
  // How light the editor card and the tab text are (0 black … 1 white), and the app's mode.
  const lightness = (selector: string, prop: 'color' | 'backgroundColor') =>
    page.locator(selector).evaluate((el, p) => {
      const [r, g, b] = (getComputedStyle(el)[p].match(/[\d.]+/g) ?? []).map(Number);
      return (r * 299 + g * 587 + b * 114) / 1000 / 255;
    }, prop);
  const mode = () => page.evaluate(() => document.documentElement.dataset.theme);
  const colours = page.locator('.status-colortheme');

  await expect(colours).toContainText('Dark+');
  await expect.poll(() => lightness('.editor-area', 'backgroundColor')).toBeLessThan(0.3);
  expect(await lightness('.tab.active .tab-name', 'color')).toBeGreaterThan(0.6);

  // Light: the app and the editor's light theme together.
  await page.locator('.theme-toggle').click();
  await expect.poll(mode).toBe('light');
  await expect(colours).toContainText('Light+');
  await expect.poll(() => lightness('.editor-area', 'backgroundColor')).toBeGreaterThan(0.8);
  expect(await lightness('.tab.active .tab-name', 'color')).toBeLessThan(0.4);

  // Picking a dark theme while light: it becomes the dark one, and the app goes dark.
  await colours.click();
  await page.locator('.popup-item', { hasText: /^Dark Modern$/ }).click();
  await expect.poll(mode).toBe('dark');
  await expect(colours).toContainText('Dark Modern');
  await expect
    .poll(async () => (await api.call<Settings>('GET', '/api/v1/settings')).editor.colorThemes.monaco)
    .toEqual({ dark: 'dark-modern', light: 'light-plus' });
});

test('with Monaco the whole app takes the VS Code theme’s colours; the other engines keep Milli’s', async ({
  api,
  workspace: ws,
  launch,
}) => {
  ws.put('a.cpp', 'int main() {}\n');
  await api.settings((s) => {
    s.editor.engine = 'monaco';
    s.editor.theme = 'dark';
    s.editor.colorThemes = { monaco: { dark: 'dark-modern', light: 'light-plus' } };
  });
  const page = await launch();
  await openFile(page, 'a.cpp');
  const surface = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--surface').trim().toLowerCase());
  const accent = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim());
  const ownAccent = await accent();

  await expect.poll(surface).toBe('#181818'); // Dark Modern's side bar
  // Light+ sets no side bar colour: VS Code's default for light themes.
  await page.locator('.theme-toggle').click();
  await expect.poll(surface).toBe('#f3f3f3');
  expect(await accent()).toBe(ownAccent); // the accent stays yours

  // CodeMirror: Milli's own light palette again.
  await page.locator('.status-engine').click();
  await page.locator('.popup-item', { hasText: /^CodeMirror/ }).click();
  await expect.poll(surface).toMatch(/^#fff(fff)?$/);
});
