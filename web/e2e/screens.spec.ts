// Screenshots of the main screens, for looking at the design (not a test). Runs only with
// MILLI_SHOTS=<folder>: MILLI_SHOTS=/tmp/shots npx playwright test screens
import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { ioMode, openFile } from './helpers';

const out = process.env.MILLI_SHOTS ?? '';
test.skip(!out, 'set MILLI_SHOTS to a folder to take screenshots');

const shot = async (page: Page, name: string) => {
  fs.mkdirSync(out, { recursive: true });
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(out, `${name}.png`) });
};

const KADANE = `#include <bits/stdc++.h>
using namespace std;

// Largest sum of a contiguous subarray
int main() {
  int n;
  cin >> n;
  vector<long long> a(n);
  for (auto &x : a) cin >> x;

  long long best = a[0], cur = 0;
  for (long long x : a) {
    cur = max(x, cur + x);
    best = max(best, cur);
  }
  cout << best << "\\n";
}
`;

for (const theme of ['dark', 'light'] as const) {
  test(`screens: ${theme}`, async ({ api, workspace: ws, launch }) => {
    ws.put('dp/kadane.cpp', KADANE);
    ws.put(
      'dp/lis.py',
      'from bisect import bisect_left\n\ndef lis(a):\n    tails = []\n    for x in a:\n        i = bisect_left(tails, x)\n        if i == len(tails):\n            tails.append(x)\n        else:\n            tails[i] = x\n    return len(tails)\n',
    );
    ws.put('graphs/dijkstra.cpp', 'int main() {}\n');
    ws.put('Main.java', 'class Main { public static void main(String[] a) {} }\n');
    ws.put('bits.c', 'int main(void) { return 0; }\n');
    ws.put('scratch.js', 'console.log(1)\n');
    await api.settings((s) => {
      s.editor.theme = theme;
    });
    const page = await launch();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator('.tree-name', { hasText: /^dp$/ }).click();
    await openFile(page, 'lis.py');
    await openFile(page, 'kadane.cpp');
    await ioMode(page, 'input');
    await page.locator('.stdin-input:not(.case-input):not(.case-expected)').fill('5\n-1 -2 -3 -4 -5');
    await page.locator('.btn-run').click();
    await expect(page.locator('.btn-run.running')).toHaveCount(0, { timeout: 30_000 });
    await shot(page, `${theme}-main`);
    await ioMode(page, 'tests');
    await page.locator('.case-input-wrap textarea').first().fill('5\n-1 -2 -3 -4 -5');
    await page.locator('.btn-run').click();
    await expect(page.locator('.btn-run.running')).toHaveCount(0, { timeout: 30_000 });
    await shot(page, `${theme}-tests`);
    await ioMode(page, 'console');
    await shot(page, `${theme}-console`);
    await page.keyboard.press('Control+Comma');
    await expect(page.locator('.settings-modal')).toBeVisible();
    await page.locator('.settings-tab', { hasText: /^Appearance$/ }).click();
    await shot(page, `${theme}-settings`);
  });
}
