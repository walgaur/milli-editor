// The terminal after a reload or a lost connection: nothing is typed at the prompt by itself,
// and a pane comes back with its shell.
import net from 'node:net';
import type { Page } from '@playwright/test';
import { type Api, expect, test } from './fixtures';

const shells = async (api: Api): Promise<string[]> =>
  (await api.call<{ terminals: { id: string }[] }>('GET', '/api/v1/terminals')).terminals.map((t) => t.id);

async function oneTerminal(api: Api): Promise<void> {
  await api.settings((s) => {
    s.terminal = { ...s.terminal, enabled: true, mode: 'dropdown', shell: 'bash --norc --noprofile' };
  });
  const st = await api.call<{ terminal: object }>('GET', '/api/v1/state');
  await api.call('PATCH', '/api/v1/state', { terminal: { ...st.terminal, open: false, tabs: [], active: 0, maximized: false } });
}

const screen = (page: Page) => page.locator('.terminal.open .xterm');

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
  // Milli behind a tunnel that can be cut.
  const milli = new URL(api.origin);
  const open = new Set<net.Socket>();
  let cut = false;
  const tunnel = net.createServer((from) => {
    if (cut) return from.destroy();
    const to = net.connect(Number(milli.port), '127.0.0.1');
    for (const s of [from, to]) {
      open.add(s);
      s.on('error', () => {}).on('close', () => {
        open.delete(s);
        from.destroy();
        to.destroy();
      });
    }
    from.pipe(to).pipe(from);
  });
  await new Promise<void>((ready) => tunnel.listen(0, '127.0.0.1', ready));
  try {
    await page.goto(`http://${milli.hostname}:${(tunnel.address() as net.AddressInfo).port}/`);
    await expect(page.locator('.topbar')).toBeVisible();
    await page.keyboard.press('Control+Backquote');
    await expect(screen(page)).toBeVisible();
    await expect.poll(async () => (await shells(api)).length).toBe(1);
    const before = await shells(api);
    await page.waitForTimeout(2000); // everything the page loads is there
    // It's the same page all along, not one that reloaded.
    await page.evaluate(() => Object.assign(window, { same: true }));

    cut = true;
    for (const s of open) s.destroy();
    await page.waitForTimeout(3500);
    cut = false;
    await page.waitForTimeout(1500);
    await expect(page.locator('.terminal-pane .xterm')).toBeVisible({ timeout: 15_000 });
    expect(await shells(api)).toEqual(before);
    expect(await page.evaluate(() => 'same' in window)).toBe(true);
  } finally {
    for (const s of open) s.destroy();
    tunnel.close();
  }
});
