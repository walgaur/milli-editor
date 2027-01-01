// The terminal after a reload or a lost connection: nothing is typed at the prompt by itself,
// and a pane comes back with its shell.
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { type Api, expect, test } from './fixtures';
import { sel, terminalScreen } from './helpers';
import { openTunnel } from './tunnel';

const shells = async (api: Api): Promise<string[]> =>
  (await api.call<{ terminals: { id: string }[] }>('GET', '/api/v1/terminals')).terminals.map((t) => t.id);

async function oneTerminal(api: Api): Promise<void> {
  await api.settings((s) => {
    s.terminal = { ...s.terminal, enabled: true, mode: 'dropdown', shell: 'bash --norc --noprofile' };
  });
  const st = await api.call<{ terminal: object }>('GET', '/api/v1/state');
  await api.call('PATCH', '/api/v1/state', { terminal: { ...st.terminal, open: false, tabs: [], active: 0, maximized: false } });
}

const screen = (page: Page) => terminalScreen(page);

/** What the page sends to shells as if it was typed. */
function typedBy(page: Page): string[] {
  const typed: string[] = [];
  page.on('websocket', (ws) => {
    ws.on('framesent', ({ payload }) => {
      if (typeof payload !== 'string') typed.push(payload.toString('latin1'));
    });
  });
  return typed;
}

test('a reload does not answer old questions from programs again', async ({ api, launch }) => {
  await oneTerminal(api);
  const page = await launch();
  const typed = typedBy(page);
  await page.keyboard.press('Control+Backquote');
  await expect(screen(page)).toBeVisible();
  // As vim does when it starts: where is the cursor, what terminal is this? It reads the answers.
  await page.keyboard.type("stty -echo -icanon; printf '\\033[6n\\033[>c'; sleep 1; read -t 0.2 -n 99; stty sane; echo asked\n");
  await expect.poll(() => typed.join('')).toMatch(/\[\d+;\d+R.*\[>/s);
  await page.waitForTimeout(1500);

  for (let i = 0; i < 2; i++) {
    typed.length = 0;
    await page.reload();
    await expect(screen(page)).toBeVisible();
    await page.waitForTimeout(1000);
    expect(typed.join('')).toBe('');
  }
  // Typing works as before.
  await screen(page).click();
  await page.keyboard.type('x');
  await expect.poll(() => typed.join('')).toBe('x');
});

test('a pane comes back after the connection was lost for a while', async ({ api, launch }) => {
  await oneTerminal(api);
  const page = await launch();
  const tunnel = await openTunnel(api.origin);
  try {
    await page.goto(tunnel.url);
    await expect(page.locator(sel.topbar)).toBeVisible();
    await page.keyboard.press('Control+Backquote');
    await expect(screen(page)).toBeVisible();
    await expect.poll(async () => (await shells(api)).length).toBe(1);
    const before = await shells(api);
    await page.waitForTimeout(2000); // everything the page loads is there
    // It's the same page all along, not one that reloaded.
    await page.evaluate(() => Object.assign(window, { same: true }));

    tunnel.cut();
    await page.waitForTimeout(3500);
    tunnel.restore();
    await page.waitForTimeout(1500);
    await expect(terminalScreen(page)).toBeVisible({ timeout: 15_000 });
    expect(await shells(api)).toEqual(before);
    expect(await page.evaluate(() => 'same' in window)).toBe(true);
  } finally {
    tunnel.close();
  }
});

test('a connection that died without a word, as in a sleeping laptop, is opened again', async ({ api, workspace, launch }) => {
  await oneTerminal(api);
  const page = await launch();
  const tunnel = await openTunnel(api.origin);
  try {
    await page.clock.install();
    await page.goto(tunnel.url);
    await expect(page.locator(sel.topbar)).toBeVisible();
    await page.keyboard.press('Control+Backquote');
    await expect(screen(page)).toBeVisible();
    await expect.poll(async () => (await shells(api)).length).toBe(1);
    const before = await shells(api);
    await page.waitForTimeout(1500); // everything the page loads is there

    const opened: string[] = [];
    page.on('request', (r) => {
      if (r.url().includes('/api/v1/events')) opened.push('events');
    });
    page.on('websocket', () => opened.push('terminal'));
    tunnel.freeze();
    // A short sleep: nothing to do.
    await page.clock.fastForward(20_000);
    await page.waitForTimeout(500);
    expect(opened).toEqual([]);
    // A long one. The page checks twice before it gives the connection up.
    await page.clock.fastForward(60_000);
    await page.clock.fastForward(5_000);
    await expect.poll(() => [...opened].sort()).toEqual(['events', 'terminal']);
    // The same shell is back, and answers.
    await screen(page).click();
    await page.keyboard.type(`echo back > '${workspace.dir}/back.txt'\n`);
    await expect.poll(() => fs.readFile(path.join(workspace.dir, 'back.txt'), 'utf8').catch(() => '')).toBe('back\n');
    expect(await shells(api)).toEqual(before);
  } finally {
    tunnel.close();
  }
});
