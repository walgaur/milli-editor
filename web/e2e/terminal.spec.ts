// The terminals: in the drop-down and in other panes, tabs and splits, survive reloads, follow the
// shell's folder, clickable paths, a flood of output, settings, and turning it off.
import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import type { Settings } from '../src/api/types';
import { type Api, expect, test } from './fixtures';
import {
  chord,
  clickTree,
  currentTabName,
  currentTerminalName,
  dropDown,
  openFile,
  openTerminal,
  runButton,
  sel,
  send,
  statusItem,
  terminalButton,
  terminalPanes,
  terminalScreen,
  terminalTabs,
  topButton,
} from './helpers';
import { server } from './servers';

interface Term {
  id: string;
  cwd: string;
  title: string;
}

const terminals = async (api: Api): Promise<Term[]> => (await api.call<{ terminals: Term[] }>('GET', '/api/v1/terminals')).terminals;
const focusInTerminal = (page: Page) => page.evaluate(() => !!document.activeElement?.closest('.terminal-part'));
const type = (page: Page, text: string) => page.keyboard.type(text, { delay: 2 });

async function fileText(dir: string, name: string, timeout = 5000): Promise<string> {
  let text = '';
  await expect
    .poll(
      () => {
        const p = path.join(dir, name);
        text = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
        return text !== '';
      },
      { timeout },
    )
    .toBe(true);
  return text.trim();
}

test('terminal, end to end', { tag: '@quick' }, async ({ api, workspace: ws, launch }) => {
  test.setTimeout(120_000);
  ws.put('main.cpp', '#include <cstdio>\nint main() {\n  puts("hi");\n}\n');
  fs.mkdirSync(path.join(ws.dir, 'sub'));
  await api.settings((s) => {
    s.terminal = { ...s.terminal, enabled: true, shell: 'bash --norc --noprofile', colorTheme: 'editor' };
  });
  const page = await launch();
  await clickTree(page, 'main.cpp');

  await test.step('Ctrl+` opens the drop-down, focused, with a shell in the open folder', async () => {
    await page.keyboard.press('Control+Backquote');
    await expect(terminalScreen(page)).toBeVisible();
    await expect.poll(() => focusInTerminal(page)).toBe(true);
    await expect.poll(async () => (await terminals(api)).map((t) => [t.cwd, t.title])).toEqual([[ws.dir, 'bash']]);
    await type(page, 'echo hello-$((6*7)) > out1.txt\n');
    expect(await fileText(ws.dir, 'out1.txt')).toBe('hello-42');
  });

  await test.step("shell keys aren't taken (Ctrl+P is the shell's, not Go to file)", async () => {
    await page.keyboard.press('Control+KeyP');
    await page.waitForTimeout(300);
    await expect(page.locator('.quick-open, .quickopen, .palette')).toHaveCount(0);
    await page.keyboard.press('Control+KeyU');
  });

  await test.step('Ctrl+` hides it and gives focus back; again shows the same shell', async () => {
    await page.keyboard.press('Control+Backquote');
    await expect(openTerminal(page)).toHaveCount(0);
    expect(await focusInTerminal(page)).toBe(false);
    await page.keyboard.press('Control+Backquote');
    await expect(openTerminal(page)).toHaveCount(1);
    expect(await terminals(api)).toHaveLength(1);
  });

  await test.step('folder and title follow the shell; the explorer marks the folder', async () => {
    await type(page, 'cd sub\n');
    await expect.poll(async () => (await terminals(api))[0].cwd).toBe(path.join(ws.dir, 'sub'));
    await expect(page.locator('.tree-row.term-here .tree-name')).toHaveText(['sub']);
    expect(await focusInTerminal(page)).toBe(true);
    await type(page, 'sleep 2\n');
    await expect(currentTerminalName(page)).toHaveText('sleep');
    await expect(currentTerminalName(page)).toHaveText('bash', { timeout: 6000 });
  });

  await test.step('split right and down, new tab', async () => {
    await chord(page, 'Control', 'Shift', 'Digit5');
    await expect(terminalPanes(page)).toHaveCount(2);
    await expect.poll(async () => (await terminals(api)).filter((t) => t.cwd === path.join(ws.dir, 'sub')).length).toBe(2);
    await terminalButton(page, 'Split down').click();
    await expect(terminalPanes(page)).toHaveCount(3);
    await type(page, 'echo third > ../out3.txt\n');
    expect(await fileText(ws.dir, 'out3.txt')).toBe('third');
    await chord(page, 'Control', 'Shift', 'Backquote');
    await expect(terminalTabs(page)).toHaveCount(4);
    await expect(terminalPanes(page)).toHaveCount(3);
    await expect.poll(async () => (await terminals(api)).length).toBe(4);
  });

  await test.step('a reload brings back the same shells, tabs and splits', async () => {
    const before = (await terminals(api)).map((t) => t.id).sort();
    await page.waitForTimeout(600); // saved
    await page.reload();
    await expect(terminalScreen(page)).toHaveCount(3);
    expect((await terminals(api)).map((t) => t.id).sort()).toEqual(before);
    await expect(terminalTabs(page)).toHaveCount(4);
    await expect(terminalPanes(page)).toHaveCount(3);
  });

  await test.step('a terminal whose shell exits closes, and its pane with its last one', async () => {
    for (const left of [3, 2]) {
      await terminalScreen(page).last().click();
      await type(page, 'exit\n');
      await expect.poll(async () => (await terminals(api)).length).toBe(left);
    }
    await expect(terminalPanes(page)).toHaveCount(2);
  });

  await test.step('a printed path opens in the editor at its line', async () => {
    await terminalScreen(page).first().click();
    await type(page, 'cd .. && stty size > size.txt && clear && echo main.cpp:3:5\n');
    const [rows, cols] = (await fileText(ws.dir, 'size.txt')).split(' ').map(Number);
    await page.waitForTimeout(500);
    const box = await terminalPanes(page).first().locator('.xterm-screen').boundingBox();
    if (!box) throw new Error('no terminal screen');
    const x = box.x + (box.width / cols) * 4.5;
    const y = box.y + (box.height / rows) * 0.5;
    await page.mouse.move(x, y);
    await page.waitForTimeout(300);
    await page.mouse.click(x, y);
    await expect(currentTabName(page)).toHaveText('main.cpp');
    await expect(statusItem(page, 'cursor')).toHaveText(/Ln 3, Col 5/);
  });

  await test.step('from the drop-down to a pane at the bottom, and back; maximize', async () => {
    if ((await openTerminal(page).count()) === 0) await page.keyboard.press('Control+Backquote');
    await expect(dropDown(page)).toHaveCount(1);
    await send(page, terminalTabs(page).first(), 'Bottom');
    await expect(page.locator('.dock > .pane .terminal-part')).toHaveCount(1);
    await terminalButton(page, 'Maximize').click();
    await expect(page.locator('.editor-area')).toBeHidden();
    await expect(dropDown(page)).toHaveCount(0);
    await terminalButton(page, 'Restore').click();
    await expect(page.locator('.editor-area')).toBeVisible();
    await send(page, page.locator('.dock > .pane .terminal-tab'), 'Drop-down');
    await expect(page.locator('.dock > .pane .terminal-part')).toHaveCount(0);
    await expect(dropDown(page)).toBeVisible();
  });

  await test.step('a flood of output: the page stays responsive, and the shell carries on', async () => {
    await terminalScreen(page).first().click();
    await type(page, 'seq 1 1500000; echo flooded > flood.txt\n');
    let worst = 0;
    const t0 = Date.now();
    while (Date.now() - t0 < 4000) {
      const s = Date.now();
      await page.evaluate(() => 1);
      worst = Math.max(worst, Date.now() - s);
      await page.waitForTimeout(50);
    }
    expect(await fileText(ws.dir, 'flood.txt', 30_000)).toBe('flooded');
    expect(worst, 'slowest page response during the flood (ms)').toBeLessThan(500);
  });

  await test.step('the Terminal settings tab; a colour theme', async () => {
    await page.keyboard.press('Control+Comma');
    await expect(page.locator('.settings-modal')).toBeVisible();
    await page.locator('.settings-tab', { hasText: /^Terminal$/ }).click();
    const labels = page.locator('.settings-pane[data-tab="terminal"] .settings-row .settings-label > span');
    await expect(labels.filter({ hasText: /^Mode$/ })).toHaveCount(0);
    await expect(labels.filter({ hasText: /^Color theme$/ })).toHaveCount(1);
    await expect(labels.filter({ hasText: /^Allow in browsers on other machines$/ })).toHaveCount(1);
    await page.locator('.settings-pane[data-tab="terminal"] select').first().selectOption('dracula');
    await expect
      .poll(async () => (await api.call<{ terminal: { colorTheme: string } }>('GET', '/api/v1/settings')).terminal.colorTheme)
      .toBe('dracula');
    await page.keyboard.press('Escape');
  });

  await test.step('turned off: terminals close, and Ctrl+` says why', async () => {
    await api.settings((s) => {
      s.terminal.enabled = false;
    });
    await expect.poll(async () => (await terminals(api)).length).toBe(0);
    await expect(openTerminal(page)).toHaveCount(0);
    await page.locator(sel.treeRow).first().focus();
    await page.keyboard.press('Control+Backquote');
    await expect(page.locator('.toast')).toContainText('turned off');
  });
});

test('terminal: light theme, phone width, and Use here keeps the shell', async ({ api, workspace: ws, launch, context }) => {
  await api.settings((s) => {
    s.editor.theme = 'light';
    s.terminal = { ...s.terminal, enabled: true, shell: 'bash --norc --noprofile', colorTheme: 'editor' };
  });
  const page = await launch();
  await page.keyboard.press('Control+Backquote');
  await expect(terminalScreen(page)).toBeVisible();
  await type(page, 'printf "\\e[31mred \\e[32mgreen \\e[34mblue\\e[0m plain\\n"; ls --color=always\n');

  await test.step('the terminal matches the light editor', async () => {
    await expect(terminalPanes(page)).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  });

  await test.step('the header fits at 400 px', async () => {
    await page.setViewportSize({ width: 400, height: 760 });
    await page.waitForTimeout(400);
    const over = await page.locator('.drop .pane-row').evaluate((h) => h.scrollWidth > h.clientWidth + 1);
    expect(over).toBe(false);
    await page.setViewportSize({ width: 1280, height: 800 });
  });

  await test.step('Use here: the new tab gets the same shell', async () => {
    await expect.poll(async () => (await terminals(api)).length).toBe(1);
    const [{ id }] = await terminals(api);
    const page2 = await context.newPage();
    const errors: string[] = [];
    page2.on('pageerror', (e) => errors.push(e.message));
    await page2.goto(server().link);
    await page2.getByRole('button', { name: /use here/i }).click();
    await expect(terminalScreen(page2)).toBeVisible({ timeout: 10_000 });
    expect((await terminals(api)).map((t) => t.id)).toEqual([id]);
    await terminalPanes(page2).click();
    await type(page2, 'echo moved > moved.txt\n');
    expect(await fileText(ws.dir, 'moved.txt')).toBe('moved');
    expect(errors).toEqual([]);
    await page2.close();
  });
});

test('terminal: its font size is separate from the editor font size', async ({ api, workspace: ws, launch }) => {
  ws.put('a.py', 'print(1)\n');
  const page = await launch();
  const sizes = async () => {
    const s = await api.call<Settings>('GET', '/api/v1/settings');
    return `editor ${s.editor.fontSize}, terminal ${s.terminal.fontSize}`;
  };
  expect(await sizes()).toBe('editor 14, terminal 14');

  // Zooming the editor (keys, then Ctrl+wheel) leaves the terminal alone.
  await openFile(page, 'a.py');
  await page.locator('.editor-host').click();
  await page.keyboard.press('Control+Equal');
  await page.keyboard.press('Control+Equal');
  await expect.poll(sizes).toBe('editor 16, terminal 14');
  await page.keyboard.press('Control+Backquote');
  await expect(terminalScreen(page)).toBeVisible();
  const editorBox = (await page.locator('.editor-host').boundingBox())!;
  await page.mouse.move(editorBox.x + editorBox.width / 2, editorBox.y + editorBox.height * 0.8); // below the drop-down
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, 60);
  await page.keyboard.up('Control');
  await expect.poll(sizes).toBe('editor 15, terminal 14');

  // Zooming the terminal (keys, then Ctrl+wheel) leaves the editor alone.
  await expect.poll(() => focusInTerminal(page)).toBe(true);
  await page.keyboard.press('Control+Minus');
  await expect.poll(sizes).toBe('editor 15, terminal 13');
  const termBox = (await terminalScreen(page).boundingBox())!;
  await page.mouse.move(termBox.x + termBox.width / 2, termBox.y + termBox.height / 2);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -120);
  await page.keyboard.up('Control');
  await expect.poll(sizes).toBe('editor 15, terminal 15');

  // Resetting one (Ctrl+0) doesn't touch the other.
  await page.keyboard.press('Control+Digit0');
  await expect.poll(sizes).toBe('editor 15, terminal 14');
});

test('the editor, the terminal and the app each have their own font', async ({ api, launch }) => {
  const fonts = (page: Page) =>
    page.evaluate(() => ({
      editor: getComputedStyle(document.documentElement).getPropertyValue('--font-code'),
      terminal: getComputedStyle(document.documentElement).getPropertyValue('--term-font'),
      app: getComputedStyle(document.body).fontFamily,
    }));
  await api.settings((s) => {
    s.editor.fontFamily = 'Editor Mono';
  });
  const page = await launch();
  await page.keyboard.press('Control+Backquote');
  await expect(terminalScreen(page)).toBeVisible();
  let f = await fonts(page);
  expect(f.editor).toContain('Editor Mono');
  expect(f.terminal).not.toContain('Editor Mono');
  expect(f.terminal).toMatch(/^ui-monospace/);
  expect(f.app).toMatch(/^"?Inter/);

  // The terminal's font: only the terminal changes.
  await api.settings((s) => {
    s.editor.fontFamily = 'Editor Mono';
    s.terminal.fontFamily = 'Term Mono';
  });
  await page.reload();
  await expect(terminalScreen(page)).toBeVisible();
  f = await fonts(page);
  expect(f.terminal).toMatch(/^"?Term Mono/);
  expect(f.editor).not.toContain('Term Mono');
  expect(f.app).toMatch(/^"?Inter/);

  // The app's font: neither code font changes.
  await api.settings((s) => {
    s.editor.uiFont = 'App Sans';
  });
  await page.reload();
  await expect(terminalScreen(page)).toBeVisible();
  f = await fonts(page);
  expect(f.app).toMatch(/^"?App Sans/);
  expect(f.editor).toContain('Editor Mono');
  expect(f.editor).not.toContain('App Sans');
  expect(f.terminal).toMatch(/^"?Term Mono/);
});

test('the drop-down slides in and out under the top bar, never over it', async ({ app: page }) => {
  const run = (await runButton(page).boundingBox())!;
  const topBarOnTop = () =>
    page.evaluate(([x, y]) => !!document.elementFromPoint(x, y)?.closest('.topbar'), [run.x + run.width / 2, run.y + run.height / 2]);
  // Slow the slide down so it can be checked halfway.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Animation.enable');
  await cdp.send('Animation.setPlaybackRate', { playbackRate: 0.05 });
  for (const step of ['open', 'close']) {
    await page.keyboard.press('Control+Backquote');
    for (let i = 0; i < 4; i++) {
      await page.waitForTimeout(400);
      expect(await topBarOnTop(), `${step}, ${i}`).toBe(true);
    }
    await page.waitForTimeout(2000);
  }
});

for (const where of ['Drop-down', 'Right'] as const) {
  test(`the top bar's terminal button shows and hides it (${where})`, async ({ app: page }) => {
    const button = topButton(page, 'Terminal');
    await button.click();
    await expect(terminalScreen(page)).toBeVisible();
    if (where === 'Right') await send(page, terminalTabs(page), where);
    await expect(dropDown(page)).toHaveCount(where === 'Right' ? 0 : 1);
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    await button.click();
    await expect(openTerminal(page)).toHaveCount(0);
    await expect(button).toHaveAttribute('aria-pressed', 'false');

    // Also after typing in it (the terminal has focus until the click).
    await button.click();
    await expect(terminalScreen(page)).toBeVisible();
    await expect.poll(() => focusInTerminal(page)).toBe(true);
    await button.click();
    await expect(openTerminal(page)).toHaveCount(0);

    // The same from Ctrl+K (pressed outside the terminal: in it, Ctrl+K goes to the shell).
    for (const shown of [true, false]) {
      await page.locator('.topbar .logo').click();
      await page.keyboard.press('Control+KeyK');
      await page.keyboard.type('show or hide the terminal');
      await page.keyboard.press('Enter');
      await expect(openTerminal(page)).toHaveCount(shown ? 1 : 0);
    }
  });
}

test('terminals can be renamed', async ({ app: page }) => {
  const tabs = terminalTabs(page);
  const names = () => tabs.locator('.panel-name').allTextContents();
  const box = page.locator(`.terminal-tab ${sel.renameBox}`);
  await page.keyboard.press('Control+Backquote');
  await expect(terminalScreen(page)).toBeVisible();
  await terminalButton(page, 'New terminal').click();
  await expect(tabs).toHaveCount(2);

  // Double-click (a tab that isn't in front), type, Enter: back in the shell.
  await tabs.nth(0).dblclick();
  await expect(box).toBeFocused();
  await box.fill('server');
  await box.press('Enter');
  await expect.poll(names).toEqual(['server', expect.any(String)]);
  await expect.poll(() => focusInTerminal(page)).toBe(true);

  // Right-click → Rename, then click elsewhere: saved, and the keyboard stays where it went.
  await tabs.nth(1).click({ button: 'right' });
  await page.locator('.menu-item', { hasText: 'Rename' }).click();
  await box.fill('logs');
  await page.locator(sel.stdin).click({ position: { x: 20, y: 100 }, force: true });
  await expect.poll(names).toEqual(['server', 'logs']);

  // Escape keeps the old name.
  await tabs.nth(0).dblclick();
  await box.fill('nope');
  await box.press('Escape');
  await expect.poll(names).toEqual(['server', 'logs']);

  // The names come back after a reload, and stay when a terminal goes elsewhere.
  await page.waitForTimeout(600); // saved
  await page.reload();
  await expect.poll(names).toEqual(['server', 'logs']);
  await send(page, tabs.nth(1), 'Bottom');
  await expect(page.locator('.dock > .pane .terminal-tab')).toHaveText('logs');

  // Back to the automatic name.
  await page.locator('.dock > .pane .terminal-tab').click({ button: 'right' });
  await page.locator('.menu-item', { hasText: 'Use the automatic name' }).click();
  await expect.poll(async () => (await names()).includes('logs')).toBe(false);
});

test('terminals in the drop-down and elsewhere: hidden and shown together, and all there after a reload', async ({ app: page, api }) => {
  await page.keyboard.press('Control+Backquote');
  await expect(terminalScreen(page)).toBeVisible();
  await terminalButton(page, 'New terminal').click();
  await expect(terminalTabs(page)).toHaveCount(2);
  await send(page, terminalTabs(page).nth(1), 'Bottom');
  await expect(terminalScreen(page)).toHaveCount(2);

  // The drop-down's height, dragged at its lower edge.
  const height = async () => Math.round((await dropDown(page).boundingBox())!.height);
  const edge = (await page.locator('.drop-edge').boundingBox())!;
  const start = await height();
  await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2);
  await page.mouse.down();
  await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2 + 70, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => Math.abs((await height()) - start - 70)).toBeLessThanOrEqual(1);
  const after = await height();

  await topButton(page, 'Terminal').click();
  await expect(openTerminal(page)).toHaveCount(0);
  await page.waitForTimeout(600); // saved
  await page.reload();
  await expect(page.locator(sel.editorArea)).toBeVisible();
  await expect(openTerminal(page)).toHaveCount(0);
  await topButton(page, 'Terminal').click();
  await expect(terminalScreen(page)).toHaveCount(2);
  await expect(page.locator('.dock > .pane .terminal-part')).toHaveCount(1);
  expect(await height()).toBe(after);
  expect(await terminals(api)).toHaveLength(2);
});

// Keys typed in the terminal's own boxes (find, a tab's name) aren't the shell's: Milli's
// shortcuts work there (Ctrl+P opens Go to file, not the browser's Print).
test('shortcuts work in the terminal find box', async ({ api, launch }) => {
  await api.settings((s) => {
    s.terminal.enabled = true;
  });
  const page = await launch();
  await page.keyboard.press('Control+Backquote');
  await expect(terminalScreen(page)).toBeVisible();
  await terminalButton(page, 'Find').click();
  await expect(page.locator('.terminal-search')).toBeFocused();
  await page.keyboard.press('Control+KeyP');
  await expect(page.locator('.qs-layer')).toHaveCount(1);
});

/** Opens the terminal with this shell; returns how many times the page has started one. */
async function openWith(shell: string, api: Api, launch: () => Promise<Page>): Promise<{ page: Page; starts: () => number }> {
  await api.settings((s) => {
    s.terminal = { ...s.terminal, enabled: true, shell };
  });
  const page = await launch();
  let starts = 0;
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/api/v1/terminals')) starts++;
  });
  // The terminal's part of the page loads slowly: a shell that ends soon is gone before it's connected to.
  await page.route('**/assets/*.js', async (route) => {
    await new Promise((r) => setTimeout(r, 500));
    await route.continue();
  });
  await page.keyboard.press('Control+Backquote');
  return { page, starts: () => starts };
}

test('a shell that ends at once: its own message, and no pane', async ({ api, launch }) => {
  const { page, starts } = await openWith('bash --no-such-option', api, launch);
  await expect(page.locator('.toast')).toContainText('--no-such-option: invalid option');
  await expect(openTerminal(page)).toHaveCount(0);
  await page.waitForTimeout(3000);
  expect(starts()).toBe(1);
});

test('a shell that ends a moment later is not started again and again', async ({ api, workspace: ws, launch }) => {
  const shell = path.join(ws.dir, 'slow-shell');
  fs.writeFileSync(shell, '#!/bin/sh\nsleep 0.1\n', { mode: 0o755 });
  const { page, starts } = await openWith(shell, api, launch);
  await expect(page.locator('.toast')).toContainText('ended as soon as it started', { timeout: 15_000 });
  await expect(openTerminal(page)).toHaveCount(0);
  await page.waitForTimeout(3000);
  expect(starts()).toBe(2);
  expect(await terminals(api)).toEqual([]);
});

test('a paste of more than 1 MB arrives whole', async ({ api, workspace: ws, launch }) => {
  const { page } = await openWith('bash --norc --noprofile', api, launch);
  await expect(terminalScreen(page)).toBeVisible();
  await expect.poll(async () => (await terminals(api)).length).toBe(1);
  await terminalScreen(page).click();
  await type(page, `stty -echo; echo ok > ready.txt; cat > pasted.txt\n`);
  await fileText(ws.dir, 'ready.txt');
  await page.waitForTimeout(300);
  const text = Array.from({ length: 150_000 }, (_, i) => `line ${i}\n`).join(''); // 1.7 MB
  await page.evaluate((t) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', t);
    document.activeElement?.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  }, text);
  const pasted = path.join(ws.dir, 'pasted.txt');
  await expect.poll(() => fs.statSync(pasted).size, { timeout: 20_000 }).toBeGreaterThanOrEqual(text.length - 4096);
  await page.keyboard.press('Control+d');
  await expect.poll(() => fs.readFileSync(pasted, 'utf8') === text).toBe(true);
});

// Browsers run a hidden tab's timers once a second or less, and the terminal draws in timers.
test('a program that prints a lot doesn’t wait for a hidden tab', async ({ api, workspace: ws, launch }) => {
  await api.settings((s) => {
    s.terminal = { ...s.terminal, enabled: true, shell: 'bash --norc --noprofile' };
  });
  const page = await launch();
  await page.keyboard.press('Control+Backquote');
  await expect(terminalScreen(page).first()).toBeVisible();
  await terminalScreen(page).first().click();
  // Playwright's tabs are never hidden: say it is, and slow its timers as a browser would.
  const hide = (on: boolean) =>
    page.evaluate((hidden) => {
      const w = window as typeof window & { realTimeout?: typeof setTimeout };
      w.realTimeout ??= window.setTimeout;
      const real = w.realTimeout;
      const slow = (f: () => void, ms = 0, ...rest: []) => real(f, Math.max(ms, 1000), ...rest);
      window.setTimeout = (hidden ? slow : real) as typeof setTimeout;
      Object.defineProperty(document, 'hidden', { value: hidden, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    }, on);
  await type(page, 'sleep 1; seq 1 2000000; echo flooded > flood.txt\n');
  await hide(true);
  expect(await fileText(ws.dir, 'flood.txt', 12_000)).toBe('flooded');

  // Seen again: once the recent output is drawn, typing works.
  await hide(false);
  await expect(async () => {
    await type(page, 'echo back > back.txt\n');
    expect(await fileText(ws.dir, 'back.txt', 1000)).toBe('back');
  }).toPass({ timeout: 20_000 });
});
