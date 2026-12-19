import { expect, test } from './fixtures';
import { openFile } from './helpers';

test('opens a file from the tree and runs it', async ({ app, workspace }) => {
  workspace.put('hello.py', 'print("hello from milli")\n');
  await app.reload();
  await app.locator('.tree-name', { hasText: 'hello.py' }).click();
  // Run once the file is open (on a cold start the editor takes a moment to load).
  await expect(app.locator('.tab.active .tab-name')).toHaveText('hello.py');
  await app.keyboard.press('Control+Enter');
  await expect(app.locator('.iopanel')).toContainText('hello from milli');
});

test('Start: pick a language, and a ready-to-run file opens', async ({ app: page, workspace }) => {
  await expect(page.locator('.start-title')).toHaveText('What do you want to try?');
  await page.locator('.start-lang', { hasText: 'Python' }).click();
  await expect(page.locator('.tab.active .tab-name')).toHaveText('scratch.py');
  expect(workspace.read('scratch.py')).toBe('print("Hello")\n');
  await page.keyboard.press('Control+Enter');
  await expect(page.locator('.iopanel')).toContainText('Hello');

  // Another one gets the next name.
  await page.locator('.tab.active .tab-close').click();
  await page.locator('.start-lang', { hasText: 'Python' }).click();
  await expect(page.locator('.tab.active .tab-name')).toHaveText('scratch-2.py');
});

test('Ctrl+K: files, actions and settings in one search', async ({ app: page, workspace }) => {
  workspace.put('graphs/dijkstra.cpp', 'int main() {}\n');
  await page.reload();
  await expect(page.locator('.start-title')).toBeVisible();
  await page.keyboard.press('Control+KeyK');
  const input = page.getByRole('combobox', { name: 'Search files, actions and settings' });
  await expect(input).toBeFocused();
  await expect(page.locator('.qs-group')).toHaveText(['Actions', 'Settings']);

  // Files are found as Go to file finds them: a folder first narrows to it.
  await input.fill('graphs/dij');
  await expect(page.locator('.qs-row').first()).toContainText('dijkstra.cpp');

  // A file: Enter opens it.
  await input.fill('dijk');
  await expect(page.locator('.qs-group').first()).toHaveText('Files');
  await page.keyboard.press('Enter');
  await expect(page.locator('.tab.active .tab-name')).toHaveText('dijkstra.cpp');

  // An action: a new Python file.
  await page.keyboard.press('Control+KeyK');
  await page.getByRole('combobox', { name: 'Search files, actions and settings' }).fill('new python');
  await page.keyboard.press('Enter');
  await expect(page.locator('.tab.active .tab-name')).toHaveText('scratch.py');
});

test('Zen mode: only the code; a run brings the run panel back', async ({ app: page, workspace }) => {
  workspace.put('z.py', 'print("zen")\n');
  await page.reload();
  await page.locator('.tree-name', { hasText: /^z\.py$/ }).click();
  await expect(page.locator('.tab.active .tab-name')).toHaveText('z.py');

  await page.locator('.zen-btn').click();
  await expect(page.locator('.explorer')).toBeHidden();
  await expect(page.locator('.iopanel')).toBeHidden();
  await expect(page.locator('.statusbar')).toBeHidden();
  await expect(page.locator('.island')).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('zen.png') });

  await page.keyboard.press('Control+Enter');
  await expect(page.locator('.iopanel')).toBeVisible();
  await expect(page.locator('.iopanel')).toContainText('zen');

  await page.keyboard.press('Alt+Shift+KeyZ');
  await expect(page.locator('.explorer')).toBeVisible();
  await expect(page.locator('.statusbar')).toBeVisible();
});

test('narrow windows: the run panel goes below; on a phone, Files is a drawer', async ({ app: page, workspace }) => {
  workspace.put('n.py', 'print(1)\n');
  await page.reload();
  await page.setViewportSize({ width: 760, height: 760 });
  const editor = await page.locator('.editor-area').boundingBox();
  const panel = await page.locator('.iopanel').boundingBox();
  expect(panel?.y ?? 0).toBeGreaterThan((editor?.y ?? 0) + (editor?.height ?? 0) - 1);
  expect(editor?.width ?? 0).toBeGreaterThan(400);

  await page.setViewportSize({ width: 400, height: 760 });
  await expect(page.locator('.explorer')).toBeHidden();
  expect(await page.locator('.topbar').evaluate((t) => t.scrollWidth > t.clientWidth)).toBe(false);
  await page.locator('.top-btn[aria-label="Files"]').click();
  await expect(page.locator('.explorer')).toBeVisible();
  await page.locator('.tree-name', { hasText: /^n\.py$/ }).click();
  await expect(page.locator('.tab.active .tab-name')).toHaveText('n.py');
  await expect(page.locator('.explorer')).toBeHidden();

  // Back on a wide window, Files is still where it was.
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.locator('.explorer')).toBeVisible();
});

test('the run panel keeps its gap from the editor, open or folded to a rail', async ({ app: page }) => {
  const gap = async () => {
    const center = await page.locator('.center').boundingBox();
    const panel = await page.locator('.iopanel').boundingBox();
    return Math.round(panel!.x - (center!.x + center!.width));
  };
  expect(await gap()).toBe(8);
  await page.locator('.io-hide-panel').click();
  await expect(page.locator('.io-rail')).toBeVisible();
  expect(await gap()).toBe(8);
  await page.locator('.io-rail').click();
  await expect(page.locator('.io-rail')).toBeHidden();
  expect(await gap()).toBe(8);
});

for (const mode of ['panel', 'dropdown'] as const) {
  test(`the run panel's edge drags wider and narrower (terminal: ${mode})`, async ({ api, launch }) => {
    await api.settings((s) => {
      s.terminal.mode = mode;
    });
    const page = await launch();
    await page.setViewportSize({ width: 1400, height: 800 });
    const width = async () => Math.round((await page.locator('.iopanel').boundingBox())!.width);
    const drag = async (dx: number) => {
      const b = (await page.locator('.main > .resize-handle.resize-x').last().boundingBox())!;
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
      await page.mouse.down();
      await page.mouse.move(b.x + b.width / 2 + dx, b.y + b.height / 2, { steps: 8 });
      await page.mouse.up();
    };
    const start = await width();
    await drag(-120);
    await expect.poll(width).toBe(start + 120);
    await drag(80);
    await expect.poll(width).toBe(start + 40);
    // As wide as it goes, the editor keeps its room.
    await drag(-2000);
    await expect.poll(async () => (await page.locator('.center').boundingBox())!.width).toBeGreaterThanOrEqual(320);
    expect(await width()).toBeGreaterThan(start + 40);
  });
}

test('many open files: the tab row scrolls (wheel too) and keeps the open file in view', async ({ workspace, launch }) => {
  const names = Array.from({ length: 12 }, (_, i) => `a-rather-long-file-name-${i + 1}.py`);
  for (const n of names) workspace.put(n, 'print(1)\n');
  const page = await launch();
  await page.setViewportSize({ width: 1200, height: 800 });
  for (const n of names) await openFile(page, n);
  const row = page.locator('.tab-list');
  expect(await row.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  // The last one opened is the open file: scrolled into view.
  await expect(page.locator('.tab.active')).toBeInViewport({ ratio: 0.9 });
  // A mouse wheel over the row scrolls it sideways.
  const before = await row.evaluate((el) => el.scrollLeft);
  await row.hover();
  await page.mouse.wheel(0, -400);
  await expect.poll(() => row.evaluate((el) => el.scrollLeft)).toBeLessThan(before);
});

// Tab out of the command bar or Go to file closes it (as a click outside does), rather
// than leaving it open with the focus behind it.
test('Tab out of Ctrl+K or Ctrl+P closes it', async ({ app: page }) => {
  for (const key of ['Control+KeyK', 'Control+KeyP']) {
    await page.keyboard.press(key);
    await expect(page.locator('.qs-layer')).toHaveCount(1);
    await page.keyboard.press('Tab');
    await expect(page.locator('.qs-layer')).toHaveCount(0);
  }
});

// Go to Line works in every engine (Ace's needs its prompt bundled).
for (const engine of ['monaco', 'codemirror', 'ace'] as const) {
  test(`${engine}: Go to Line`, async ({ api, workspace: ws, launch }) => {
    ws.put('lines.py', 'a = 1\nb = 2\nc = 3\nd = 4\n');
    await api.settings((s) => {
      s.editor.engine = engine;
    });
    const page = await launch();
    await openFile(page, 'lines.py');
    await page.locator('.status-cursor').click();
    await page.keyboard.type('3');
    await page.keyboard.press('Enter');
    await expect(page.locator('.status-cursor')).toHaveText(/^Ln 3,/);
    await expect(page.locator('.editor-area')).not.toContainText('3a = 1');
  });
}
