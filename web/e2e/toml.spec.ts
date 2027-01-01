// Settings live in a readable settings.toml: changes in the page land there, hand edits are
// picked up, and a broken hand edit is reported and never overwritten.
import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import type { Settings } from '../src/api/types';
import { expect, test } from './fixtures';
import { sel } from './helpers';
import { server } from './servers';

const cfg = () => path.join(server().home, '.config', 'milli');
/** What Milli remembers is in the state folder, not with the settings. */
const stateDir = () => path.join(server().home, '.local', 'state', 'milli');
const read = (name: string) => {
  const p = path.join(name === 'state.toml' ? stateDir() : cfg(), name);
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : ''; // written on the first save
};
/** The editor's font size in settings.toml (the terminal has a font_size of its own). */
const editorSize = () => /^\[editor\]\n(?:(?!\[).*\n)*?font_size = (\d+)/m.exec(read('settings.toml'))?.[1];
const write = (name: string, text: string) => fs.writeFileSync(path.join(cfg(), name), text);
const toasts = (page: Page) => page.locator('.toast');

test('settings.toml', async ({ app: page, api }) => {
  await test.step('a change in the page lands in settings.toml', async () => {
    const size = (await api.call<Settings>('GET', '/api/v1/settings')).editor.fontSize;
    await page.keyboard.press('Control+Equal');
    await expect.poll(editorSize).toBe(String(size + 1));
    expect(read('settings.toml')).toMatch(/^# Milli settings/);
  });

  const zoomed = read('settings.toml');

  await test.step('a hand edit is picked up on reload', async () => {
    write(
      'settings.toml',
      zoomed
        .replace(/(\[editor\]\n(?:(?!\[).*\n)*?)font_size = \d+/, '$1font_size = 21')
        .replace(/word_wrap = false/, 'word_wrap = true # mine'),
    );
    await page.reload();
    const s = await api.call<Settings>('GET', '/api/v1/settings');
    expect(s.editor.fontSize).toBe(21);
    expect(s.editor.wordWrap).toBe(true);
    await expect(page.locator(sel.statusbar)).toContainText('21 px');
  });

  const good = read('settings.toml');

  await test.step('a mistake is reported with its line, and not overwritten', async () => {
    write('settings.toml', good.replace(/theme = '(\w+)'/, 'theme = $1'));
    await page.reload();
    await expect(toasts(page).filter({ hasText: /settings\.toml, line \d+ column \d+/ })).toHaveCount(1);
    await page.keyboard.press('Control+Minus');
    await expect(toasts(page).filter({ hasText: "Couldn't save settings: fix it first" })).toHaveCount(1);
    expect(read('settings.toml')).toMatch(/theme = \w+\n/);
  });

  await test.step("a value Milli can't read: its default is used, Settings says why nothing is saved", async () => {
    expect(good).toMatch(/\nformat = 1\n/);
    write('settings.toml', good.replace(/(\[editor\]\n(?:(?!\[).*\n)*?)font_size = \d+/, "$1font_size = 'big'"));
    await page.reload();
    await expect(page.locator(sel.statusbar)).toContainText('14 px'); // the default
    await page.keyboard.press('Control+Comma');
    await expect(page.locator('.settings-problem')).toContainText("values Milli can't read (editor.font_size)");
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+Equal');
    await expect(toasts(page).filter({ hasText: "Couldn't save settings: settings not saved" })).toHaveCount(1);
    expect(read('settings.toml')).toContain("font_size = 'big'");
  });

  await test.step('written by a newer Milli: read, and never saved over', async () => {
    write('settings.toml', good.replace(/\nformat = 1\n/, '\nformat = 99\nsomething_new = true\n'));
    await page.reload();
    await expect(page.locator(sel.statusbar)).toContainText('21 px');
    await page.keyboard.press('Control+Comma');
    await expect(page.locator('.settings-problem')).toContainText('written by a newer Milli (format 99)');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+Equal');
    await expect(toasts(page).filter({ hasText: 'newer Milli' })).toHaveCount(1);
    expect(read('settings.toml')).toContain('something_new = true');
  });

  await test.step('fixed: saving works again, and drops comments of your own', async () => {
    write('settings.toml', good);
    await page.reload();
    await page.keyboard.press('Control+Comma');
    await expect(page.locator('.settings-problem')).toBeHidden();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+Digit0');
    await expect.poll(editorSize).toBe('14');
    expect(read('settings.toml')).not.toContain('# mine');
  });

  await test.step('state.toml reads well too', async () => {
    expect(read('state.toml')).toMatch(/^# What Milli remembers/);
    expect(read('state.toml')).toMatch(/explorer_width = \d+/);
    // In the state folder, not with the settings (which may be synced with dotfiles).
    expect(fs.existsSync(path.join(cfg(), 'state.toml'))).toBe(false);
  });
});

// A hand edit made while the page is open isn't lost when the page then saves a change:
// the page re-applies its change on top of the file and says so.
test('a hand edit and a change in the page both stay', async ({ app: page, api }) => {
  const start = (await api.call<Settings>('GET', '/api/v1/settings')).editor.fontSize;
  await page.keyboard.press('Control+Equal'); // writes settings.toml
  await expect.poll(editorSize).toBe(String(start + 1));
  const size = start + 1;
  const wordWrap = (await api.call<Settings>('GET', '/api/v1/settings')).editor.wordWrap;
  write('settings.toml', read('settings.toml').replace(`word_wrap = ${wordWrap}`, `word_wrap = ${!wordWrap}`));

  await page.keyboard.press('Control+Equal'); // the page's copy is now out of date
  await expect.poll(editorSize).toBe(String(size + 1));
  expect(read('settings.toml')).toContain(`word_wrap = ${!wordWrap}`);
  await expect(toasts(page).filter({ hasText: 'changed on disk' })).toHaveCount(1);
});
