// A file is indented as it already is, whatever the editor; a tab size picked counts at once.
import type { Page } from '@playwright/test';
import type { Settings } from '../src/api/types';
import { expect, test } from './fixtures';
import { currentTabName, editorEnd, openFile, statusItem } from './helpers';

/** Presses keys at the end of the open file, and saves. */
async function atEnd(page: Page, ...keys: string[]): Promise<void> {
  await editorEnd(page);
  for (const key of keys) await page.keyboard.press(key);
  await page.keyboard.press('Control+s');
}

for (const engine of ['monaco', 'codemirror', 'ace'] as const) {
  test(`${engine}: follows the file's indentation, and the size picked for it`, async ({ api, workspace: ws, launch }) => {
    await api.settings((s) => {
      s.editor.engine = engine;
      s.editor.tabSize = 4;
    });
    ws.put('two.py', 'if 1:\n  x = 1\n');
    ws.put('tabs.py', 'def f():\n\tx = 1');
    ws.put('four.cpp', 'int main() {\n    return 0;\n}\n');
    const page = await launch();
    const size = statusItem(page, 'tabsize');

    await openFile(page, 'two.py');
    await expect(size).toHaveText('Spaces: 2');
    await atEnd(page, 'Tab', 'y');
    await expect.poll(() => ws.read('two.py')).toBe('if 1:\n  x = 1\n  y');

    await openFile(page, 'tabs.py');
    await expect(size).toHaveText('Tab size: 4');
    await atEnd(page, 'Enter', 'y', 'Enter', 'Tab', 'z');
    await expect.poll(() => ws.read('tabs.py')).toBe('def f():\n\tx = 1\n\ty\n\t\tz');

    await openFile(page, 'four.cpp');
    await expect(size).toHaveText('Spaces: 4');
    await size.click();
    await page.locator('.popup-item', { hasText: '8 spaces' }).click();
    await expect(size).toHaveText('Spaces: 8');
    await atEnd(page, 'Tab', 'y');
    await expect.poll(() => ws.read('four.cpp')).toBe('int main() {\n    return 0;\n}\n        y');
    await expect.poll(async () => (await api.call<Settings>('GET', '/api/v1/settings')).editor.tabSize).toBe(8);

    // Kept over a reload; the other files stay as they are.
    await page.reload();
    await expect(currentTabName(page)).toHaveText('four.cpp');
    await expect(size).toHaveText('Spaces: 8');
    await openFile(page, 'two.py');
    await expect(size).toHaveText('Spaces: 2');
  });
}
