// The status bar: right-click it to choose which items show; the choice is a setting, the
// same one Settings → General shows.
import type { Settings } from '../src/api/types';
import { expect, test } from './fixtures';
import { openFile } from './helpers';
import { openTunnel } from './tunnel';

test('choose what the status bar shows', async ({ app: page, api }) => {
  const engine = page.locator('.statusbar .status-engine');
  await expect(engine).toBeVisible();

  await page.locator('.statusbar').click({ button: 'right', position: { x: 600, y: 10 } });
  const item = page.locator('.context-menu .menu-item', { hasText: /^Editor engine$/ });
  await expect(item).toHaveAttribute('aria-checked', 'true');
  await item.click();
  await expect(engine).toBeHidden();
  await expect.poll(async () => (await api.call<Settings>('GET', '/api/v1/settings')).editor.statusBarHidden).toEqual(['engine']);

  // Settings → General shows the same choice, and turns it back on.
  await page.keyboard.press('Control+Comma');
  await page.locator('.settings-tab', { hasText: /^General$/ }).click();
  const box = page.locator('.status-choice', { hasText: 'Editor engine' }).locator('input');
  await expect(box).not.toBeChecked();
  await box.check();
  await page.keyboard.press('Escape');
  await expect(engine).toBeVisible();

  // System usage is in the same menu.
  await page.locator('.statusbar').click({ button: 'right', position: { x: 600, y: 10 } });
  await page.locator('.context-menu .menu-item', { hasText: /^System usage$/ }).click();
  await expect.poll(async () => (await api.call<Settings>('GET', '/api/v1/settings')).editor.showSystemUsage).toBe(false);
});

// Hiding the browser tab pauses system usage without closing the page's event stream, so a
// file changed on disk meanwhile still shows when the tab comes back.
test('hiding the tab keeps the event stream: changes made meanwhile still arrive', async ({ api, workspace: ws, launch }) => {
  await api.settings((s) => {
    s.editor.showSystemUsage = true;
  });
  ws.put('note.txt', 'before\n');
  const page = await launch();
  let streams = 0;
  page.on('request', (r) => {
    if (r.url().includes('/api/v1/events')) streams++;
  });
  await openFile(page, 'note.txt');
  await expect(page.locator('.editor-area')).toContainText('before');

  const setVisibility = (state: 'hidden' | 'visible') =>
    page.evaluate((s) => {
      Object.defineProperty(document, 'visibilityState', { value: s, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    }, state);
  await setVisibility('hidden');
  ws.put('note.txt', 'after\n');
  await setVisibility('visible');
  await expect(page.locator('.editor-area')).toContainText('after');
  expect(streams).toBe(0); // the stream opened before was kept, not opened again
});

// Tooltips and hints name the shortcuts as set in Settings → Keyboard, not fixed text.
test('shortcut labels follow the bindings', async ({ api, launch }) => {
  await api.settings((s) => {
    s.keybindings = { toggleTerminal: 'Alt+T', run: 'Mod+R' };
  });
  const page = await launch();
  await expect(page.locator('.top-btn[aria-label="Terminal"]')).toHaveAttribute('title', 'Terminal (Alt+T)');
  await expect(page.locator('.btn-run .run-key')).toHaveText('Ctrl+R');
  await api.settings((s) => {
    s.keybindings = {};
  });
  await page.reload();
  await expect(page.locator('.top-btn[aria-label="Terminal"]')).toHaveAttribute('title', 'Terminal (Ctrl+`)');
  await expect(page.locator('.btn-run .run-key')).toHaveText('Ctrl ↵');
});

// Every terminal setting is found from the command bar, like the others.
test('Ctrl+K finds the terminal settings', async ({ app: page, api }) => {
  const input = page.getByRole('combobox', { name: 'Search files, actions and settings' });
  await page.keyboard.press('Control+KeyK');
  for (const label of [
    'Terminal scrollback',
    'Terminal cursor',
    'Terminal mode',
    'Copy on select',
    'Terminal color theme',
    'Terminal shell',
  ]) {
    await input.fill(label);
    await expect(page.locator('.qs-row .qs-label').first()).toContainText(label);
  }
  // A switch changes the setting right there.
  await input.fill('copy on select');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await api.call<Settings>('GET', '/api/v1/settings')).terminal.copyOnSelect).toBe(true);
});

test('says Disconnected while Milli is away, but not for a short drop', async ({ api, launch }) => {
  const page = await launch();
  const tunnel = await openTunnel(api.origin);
  try {
    await page.goto(tunnel.url);
    const sign = page.locator('.statusbar .status-disconnected');
    await expect(page.locator('.statusbar')).toBeVisible();
    await page.waitForTimeout(1500); // everything the page loads is there
    await expect(sign).toHaveCount(0);

    // As when Milli restarts: back before the page says anything.
    await page.evaluate(() => {
      const w = window as unknown as { shown: boolean };
      w.shown = false;
      new MutationObserver(() => {
        if (document.querySelector('.status-disconnected')) w.shown = true;
      }).observe(document.querySelector('.statusbar') as Element, { childList: true, subtree: true });
    });
    const back = page.waitForResponse((r) => r.url().includes('/api/v1/events'));
    tunnel.cut();
    await page.waitForTimeout(500);
    tunnel.restore();
    await back;
    await page.waitForTimeout(2500);
    expect(await page.evaluate(() => (window as unknown as { shown: boolean }).shown)).toBe(false);

    tunnel.cut();
    await expect(sign).toBeVisible();
    await expect(sign).toHaveText('Disconnected');
    tunnel.restore();
    await expect(sign).toHaveCount(0);
  } finally {
    tunnel.close();
  }
});
