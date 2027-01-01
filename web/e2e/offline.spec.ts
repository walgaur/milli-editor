// Work done while Milli can't be reached: nothing of it is lost once it can be again.
import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import type { StdinTexts } from '../src/api/types';
import { expect, test } from './fixtures';
import { editorEnd, ioMode, openFile, scribble, sel } from './helpers';
import { openTunnel } from './tunnel';

/** Whether the browser would ask before leaving the page. */
const warns = (page: Page) =>
  page.evaluate(() => {
    const e = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(e);
    return e.defaultPrevented;
  });

test('what is typed and drawn while the connection is down is saved once it is back', async ({ api, workspace: ws, launch }) => {
  test.setTimeout(90_000);
  await api.settings((s) => {
    s.editor.autoSave = 'delay';
  });
  ws.put('a.py', 'print(1)\n');
  ws.put('.milli/tests/a.py.toml', "[[case]]\ninput = 'old'\n");
  const page = await launch();
  const tunnel = await openTunnel(api.origin);
  const drawing = (): number => {
    const p = path.join(ws.dir, '.milli/board.excalidraw');
    return fs.existsSync(p) ? (JSON.parse(fs.readFileSync(p, 'utf8')) as { elements: unknown[] }).elements.length : 0;
  };
  try {
    await page.goto(tunnel.url);
    await openFile(page, 'a.py');
    await page.keyboard.press('Alt+Shift+KeyB');
    await scribble(page, -60);
    await expect.poll(drawing).toBe(1);
    await page.keyboard.press('Alt+Shift+KeyB');
    await ioMode(page, 'tests');
    await expect(page.locator('textarea.case-input')).toHaveValue('old');
    await page.waitForTimeout(1500); // everything the page loads is there
    expect(await warns(page)).toBe(false);

    tunnel.cut();
    await page.locator('textarea.case-input').fill('new');
    await ioMode(page, 'input');
    await page.locator(sel.stdin).fill('typed');
    await expect(page.locator('.toast', { hasText: 'STDIN' })).toBeVisible(); // it goes after some seconds
    await editorEnd(page);
    await page.keyboard.type('print(2)');
    await page.keyboard.press('Alt+Shift+KeyB');
    await scribble(page, 60);
    await page.waitForTimeout(2000); // every save was tried, and failed
    expect(await warns(page)).toBe(true);
    expect([drawing(), ws.read('a.py'), ws.read('.milli/tests/a.py.toml')]).toEqual([1, 'print(1)\n', expect.stringContaining('old')]);

    tunnel.restore();
    await expect.poll(drawing, { timeout: 20_000 }).toBe(2);
    await expect.poll(() => ws.read('a.py')).toContain('print(2)');
    await expect.poll(() => ws.read('.milli/tests/a.py.toml')).toContain('new');
    const stdin = () => api.call<StdinTexts>('GET', `/api/v1/stdin?folder=${encodeURIComponent(ws.dir)}`);
    await expect.poll(async () => (await stdin()).texts['a.py']).toBe('typed');
    expect(await warns(page)).toBe(false);
  } finally {
    tunnel.close();
  }
});

test('a test case over the limit says on every case that none are saved', async ({ workspace: ws, launch }) => {
  ws.put('a.py', 'print(1)\n');
  ws.put('.milli/tests/a.py.toml', "[[case]]\ninput = 'one'\n\n[[case]]\ninput = 'two'\n");
  const page = await launch();
  await openFile(page, 'a.py');
  await ioMode(page, 'tests');
  const input = page.locator('textarea.case-input');
  const message = page.locator('.case-too-big');
  await expect(input).toHaveValue('one');
  await expect(message).toBeHidden();
  await input.fill('x'.repeat(17_000));
  await expect(message).toContainText("none of this file's cases are saved");
  await page.locator('.case-pill', { hasText: /^2$/ }).click();
  await input.fill('edited');
  await expect(message).toHaveText('Not saved: case 1 is over 16 KB.');
  expect(await warns(page)).toBe(true);

  await page.locator('.case-pill', { hasText: /^1$/ }).click();
  await input.fill('short');
  await expect(message).toBeHidden();
  await expect.poll(() => ws.read('.milli/tests/a.py.toml')).toMatch(/short[\s\S]*edited/);
  expect(await warns(page)).toBe(false);
});
