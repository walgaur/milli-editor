// A program that prints a lot, switching between stdout and stderr, doesn't freeze the page:
// its output is drawn once per screen frame, however many pieces it comes in.
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { openFile, panel, runButton, runStatus } from './helpers';

const LINES = 2000;
/** The page may be busy this long at a stretch (it was about 10 s). Slow machines included. */
const LONGEST_MS = 1500;

const mixed = `import sys
for i in range(${LINES}):
    print("out", i, flush=True)
    print("err", i, file=sys.stderr, flush=True)
`;

/** Starts measuring the longest time the page doesn't respond; the returned function reads it. */
async function watchFreezes(page: Page): Promise<() => Promise<number>> {
  await page.evaluate(() => {
    const w = window as unknown as { longest: number };
    let last = performance.now();
    w.longest = 0;
    setInterval(() => {
      const now = performance.now();
      w.longest = Math.max(w.longest, now - last);
      last = now;
    }, 10);
  });
  return () => page.evaluate(() => Math.round((window as unknown as { longest: number }).longest));
}

const everyLine = (stream: string): string => Array.from({ length: LINES }, (_, i) => `${stream} ${i}\n`).join('');

test('printing to stdout and stderr in turn does not freeze the page', async ({ workspace: ws, launch }) => {
  test.setTimeout(90_000);
  ws.put('mixed.py', mixed);
  const page = await launch();
  await openFile(page, 'mixed.py');

  for (const mode of ['input', 'console'] as const) {
    await test.step(mode, async () => {
      await panel(page, mode);
      const longest = await watchFreezes(page);
      await runButton(page).click();
      const body = page.locator('.output-body:visible');
      await expect(runStatus(page)).toHaveText('Success', { timeout: 40_000 });
      expect(await longest(), 'longest freeze (ms)').toBeLessThan(LONGEST_MS);
      // All of it, scrolled to the end. (Two pipes: lines of one may land inside the other's.)
      const printed = await body.locator('.output-pre.console').evaluate((el) => {
        const text = { out: '', err: '' };
        for (const n of el.childNodes) text[n instanceof HTMLElement ? 'err' : 'out'] += n.textContent;
        return text;
      });
      expect(printed.out === everyLine('out') && printed.err === everyLine('err'), 'every line, in order').toBe(true);
      expect(await body.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(24);
    });
  }
});

test('nor does it in a test case', async ({ workspace: ws, launch }) => {
  test.setTimeout(90_000);
  ws.put('mixed.py', mixed);
  ws.put('.milli/tests/mixed.py.toml', "[[case]]\ninput = 'x'\n");
  const page = await launch();
  await openFile(page, 'mixed.py');
  await panel(page, 'tests');
  const longest = await watchFreezes(page);
  await runButton(page).click();
  // (Nothing was expected, so every line differs: the first 1,000 are shown, and how many follow.)
  await expect(page.locator('.case-box.stdout')).toContainText(`${LINES - 1000} more lines differ`, { timeout: 40_000 });
  await expect(page.locator('.case-box.stderr')).toContainText(`err ${LINES - 1}`, { timeout: 40_000 });
  expect(await longest(), 'longest freeze (ms)').toBeLessThan(LONGEST_MS);
});
