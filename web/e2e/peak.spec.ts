// Peak memory: measured per run, "≤" for programs too small to measure exactly, nothing for
// a stopped run, and per test case.
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { ioMode, openFile, sel } from './helpers';

async function run(page: Page): Promise<void> {
  await page.locator('.btn-run').click();
  await expect(page.locator('.btn-run.running')).toHaveCount(0, { timeout: 30_000 });
}

/** The run's details, from the output header's tooltip ("…, peak memory 4.2 MB, …"). */
const meta = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.run-meta')]
      .filter((e) => e.offsetParent)
      .map((e) => e.title)
      .filter(Boolean)
      .join(' | '),
  );

const mb = (text: string) => Number(text.match(/memory (\d+) MB/)?.[1]);

test('peak memory', async ({ app: page, workspace: ws }) => {
  test.setTimeout(120_000);
  ws.put(
    'big.cpp',
    '#include <vector>\n#include <cstdio>\nint main(){ int n; std::scanf("%d", &n); long s = 0; { std::vector<char> v((long)n << 20, 1); for (char c : v) s += c; } std::printf("%ld\\n", s); }\n',
  );
  ws.put('tiny.c', '#include <stdio.h>\nint main(void){ puts("hi"); return 0; }\n');
  ws.put('mem.py', 'x = bytearray(30_000_000)\nfor i in range(0, len(x), 4096): x[i] = 1\nprint("ok")\n');
  ws.put('loop.py', 'while True: pass\n');
  await page.reload();
  await ioMode(page, 'input');

  await test.step('C++ holding 60 MB', async () => {
    await openFile(page, 'big.cpp');
    await page.locator(sel.stdin).fill('60');
    await run(page);
    const m = await meta(page);
    expect(mb(m), m).toBeGreaterThanOrEqual(60);
    expect(mb(m), m).toBeLessThanOrEqual(70);
  });

  await test.step('a tiny C program is too small to measure exactly', async () => {
    await openFile(page, 'tiny.c');
    await run(page);
    expect(await meta(page)).toMatch(/memory ≤ \d(\.\d)? MB/);
  });

  await test.step('Python holding 30 MB', async () => {
    await openFile(page, 'mem.py');
    await run(page);
    const m = await meta(page);
    expect(mb(m), m).toBeGreaterThanOrEqual(35);
    expect(mb(m), m).toBeLessThanOrEqual(50);
  });

  await test.step('a stopped run shows no memory', async () => {
    await openFile(page, 'loop.py');
    await page.locator('.btn-run').click();
    await expect(page.locator('.btn-run.running')).toHaveCount(1);
    await page.waitForTimeout(1000);
    await page.locator('.btn-run').click();
    await expect(page.locator('.btn-run.running')).toHaveCount(0);
    expect(await meta(page)).not.toMatch(/memory/);
  });

  await test.step('test cases: each case, and the most in the summary', async () => {
    await openFile(page, 'big.cpp');
    await ioMode(page, 'tests');
    await expect(page.locator('.case-tab').first()).toBeVisible();
    const caseInput = page.locator('.case-input-wrap textarea.case-input');
    await caseInput.fill('10');
    await page.locator('.case-add').click();
    await expect(page.locator('.case-tab')).toHaveCount(2);
    await page.locator('.case-input-wrap textarea.case-input').fill('80');
    await page.waitForTimeout(600); // case edits are saved after a pause
    await run(page);
    // The summary shows the slowest time; its tooltip adds the most memory.
    await expect(page.locator('.case-summary')).toHaveAttribute('title', /Slowest: \d+ ms · Most memory: (8\d|9\d) MB/);
    const titles = await page.locator('.case-tab').evaluateAll((es) => es.map((e) => (e as HTMLElement).title));
    expect(titles.length).toBeGreaterThanOrEqual(2);
    for (const t of titles) expect(t).toMatch(/ MB$/);
  });
});
