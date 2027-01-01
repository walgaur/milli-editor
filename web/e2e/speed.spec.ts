// How fast the page is, in numbers to compare with another build's: nothing here fails for
// being slow. Left out of the normal run; `scripts/speed.sh` runs it for two builds in turns
// (numbers from different moments of a busy computer say little). Each test prints its
// numbers, and adds them to the file MILLI_SPEED names.
import fs from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { currentTab, currentTabName, dragTo, editorEnd, fileTab, openFile, sel, send, terminalTabs, topButton } from './helpers';
import { server } from './servers';

const ENGINES = ['monaco', 'codemirror', 'ace'] as const;
const file = (name: string, lines: number): string =>
  Array.from({ length: lines }, (_, i) => `int ${name}_${i}(int x) { return x * ${i} + 1; } // line ${i}`).join('\n');

/** What something takes when nothing else gets in the way: a quarter of the times were shorter. */
const typical = (all: number[]): number => [...all].sort((a, b) => a - b)[Math.floor(all.length / 4)];
const worst = (all: number[], part = 1): number => [...all].sort((a, b) => a - b)[Math.ceil(all.length * part) - 1];

function report(what: string, value: number, unit = 'ms'): void {
  console.log(`speed: ${what}: ${value.toFixed(1)} ${unit}`);
  const out = process.env.MILLI_SPEED ?? '';
  if (path.isAbsolute(out)) fs.appendFileSync(out, `${what}\t${value.toFixed(2)}\t${unit}\n`);
}

/** In every page from its start: __seen(text) is when a line of code with `text` was first drawn. */
async function watchCode(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __seen: (text: string) => Promise<number> };
    w.__seen = (text) =>
      new Promise((resolve) => {
        const look = (): void => {
          const lines = document.querySelectorAll('.view-line, .cm-line, .ace_line');
          // Drawn in this frame: over once the next one starts.
          if ([...lines].some((l) => l.textContent?.includes(text))) requestAnimationFrame((t) => resolve(t));
          else requestAnimationFrame(look);
        };
        look();
      });
  });
}

const seen = (page: Page, text: string): Promise<number> =>
  page.evaluate((t) => (window as unknown as { __seen: (text: string) => Promise<number> }).__seen(t), text);

/**
 * What the page has worked since it started, in ms: its scripts, styles and layout. Not the
 * drawing, which is slow in a browser without a screen and goes on when nothing happens.
 */
async function workMeter(page: Page): Promise<() => Promise<number>> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  return async () => {
    const { metrics } = await cdp.send('Performance.getMetrics');
    const own = ['ScriptDuration', 'RecalcStyleDuration', 'LayoutDuration'];
    return metrics.reduce((sum, m) => (own.includes(m.name) ? sum + m.value * 1000 : sum), 0);
  };
}

test.describe.configure({ mode: 'serial' });

test('the size of what loads first', { tag: '@speed' }, async () => {
  const dir = server().webDir;
  const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  const entry = html.match(/<script type="module"[^>]*src="\/?([^"]+\.js)"/)?.[1] ?? '';
  const packed = path.join(dir, `${entry}.gz`); // scripts/compress-page.sh
  const size = fs.existsSync(packed) ? fs.statSync(packed).size : gzipSync(fs.readFileSync(path.join(dir, entry))).length;
  report('first script, compressed', size / 1024, 'KB');
});

for (const engine of ENGINES) {
  test(`${engine}: loading, changing files, typing`, { tag: '@speed' }, async ({ api, workspace: ws, launch, page: blank }) => {
    await api.settings((s) => {
      s.editor.engine = engine;
    });
    ws.put('one.cpp', file('one', 400));
    ws.put('two.cpp', file('two', 400));
    ws.put('long.cpp', file('long', 5200));
    await watchCode(blank);
    const page = await launch();
    await openFile(page, 'two.cpp');
    await openFile(page, 'one.cpp');
    await seen(page, 'one_0');
    await page.waitForTimeout(700); // what's open is saved

    const loads: number[] = [];
    for (let i = 0; i < 5; i++) {
      await page.reload({ waitUntil: 'commit' });
      loads.push(await seen(page, 'one_0'));
      await page.waitForTimeout(100);
    }
    report(`${engine}: loading the page until the code shows`, typical(loads));

    const changes: number[] = [];
    for (let i = 0; i < 7; i++) {
      const [name, text] = i % 2 ? ['one.cpp', 'one_0'] : ['two.cpp', 'two_0'];
      const box = (await fileTab(page, name).boundingBox())!;
      await page.mouse.move(box.x + 40, box.y + box.height / 2);
      await page.waitForTimeout(60);
      await page.evaluate(() => {
        addEventListener('pointerdown', (e) => ((window as unknown as { __down: number }).__down = e.timeStamp), {
          capture: true,
          once: true,
        });
      });
      const shown = seen(page, text);
      await page.mouse.down();
      await page.waitForTimeout(70); // as long as a click takes
      await page.mouse.up();
      changes.push((await shown) - (await page.evaluate(() => (window as unknown as { __down: number }).__down)));
      await expect(currentTabName(page)).toHaveText(name);
    }
    report(`${engine}: pressing a file's tab until it shows`, typical(changes));

    for (const [name, lines] of [
      ['one.cpp', 400],
      ['long.cpp', 5200],
    ] as const) {
      await openFile(page, name);
      await editorEnd(page);
      await page.waitForTimeout(lines > 1000 ? 2000 : 800); // highlighted
      const work = await workMeter(page);
      const rounds: number[] = [];
      for (let round = 0; round < 5; round++) {
        const before = await work();
        for (let i = 0; i < 20; i++) {
          await page.keyboard.press('a');
          await page.waitForTimeout(10);
        }
        rounds.push(((await work()) - before) / 20);
        await page.keyboard.press('Enter');
        await page.waitForTimeout(200);
      }
      report(`${engine}: work for a key, ${lines} lines`, typical(rounds));
    }
  });
}

/** Notes how long each frame takes, until framesCounted. */
async function countFrames(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __frames: number[]; __on: boolean };
    w.__frames = [];
    w.__on = true;
    let last = performance.now();
    const frame = (t: number): void => {
      w.__frames.push(t - last);
      last = t;
      if (w.__on) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
}

function framesCounted(page: Page): Promise<number[]> {
  return page.evaluate(() => {
    const w = window as unknown as { __frames: number[]; __on: boolean };
    w.__on = false;
    return w.__frames.slice(2);
  });
}

test('dragging the edge of a panel, with a terminal open', { tag: '@speed' }, async ({ workspace: ws, launch }) => {
  ws.put('one.cpp', file('one', 400));
  const page = await launch();
  await page.setViewportSize({ width: 1440, height: 900 });
  await openFile(page, 'one.cpp');
  await page.keyboard.press('Control+Backquote');
  await expect(page.locator('.xterm:visible')).toBeVisible();
  // (A build from before the terminals were tabs has it there already.)
  if (await page.locator('.drop').count()) await send(page, terminalTabs(page), 'Bottom');
  await expect(page.locator(sel.editorArea)).toContainText('one_0');
  await page.waitForTimeout(700);
  // (The second one is where a build from before the dock has it.)
  const edge = page.locator('.dock > .divider[data-dir="row"], .main > .resize-handle.resize-x').last();
  const box = (await edge.boundingBox())!;
  const y = box.y + 200;
  await page.mouse.move(box.x + 3, y);
  await page.mouse.down();
  await countFrames(page);
  for (let i = 0; i < 80; i++) await page.mouse.move(box.x + 3 - 150 * Math.sin(i / 12), y);
  const frames = await framesCounted(page);
  await page.mouse.up();
  report('dragging an edge: 95 of 100 frames are under', worst(frames, 0.95));
  report('dragging an edge: the longest frame', worst(frames));
});

test('dragging a tab over two editors, a terminal and the board', { tag: '@speed' }, async ({ workspace: ws, launch }) => {
  ws.put('one.cpp', file('one', 400));
  ws.put('two.cpp', file('two', 400));
  const page = await launch();
  await page.setViewportSize({ width: 1800, height: 1000 });
  await openFile(page, 'one.cpp');
  await openFile(page, 'two.cpp');
  await send(page, currentTab(page), 'Split right');
  await topButton(page, 'Board').click();
  await expect(page.locator('.board canvas').first()).toBeVisible();
  await page.keyboard.press('Control+Backquote');
  await expect(page.locator('.xterm:visible')).toBeVisible();
  await send(page, terminalTabs(page), 'Bottom');
  await page.waitForTimeout(700);
  await dragTo(page, page.locator('.panel-tab[data-panel="input"]'), 900, 500);
  // The work alone: painting the see-through outline takes long in a browser without a graphics card.
  const worked = await workMeter(page);
  const before = await worked();
  for (let i = 0; i < 120; i++) await page.mouse.move(900 + 800 * Math.sin(i / 19), 500 + 430 * Math.sin(i / 7));
  report('dragging a tab: work for a move', ((await worked()) - before) / 120);
  await page.mouse.up();
});
