// A file keeps its line endings, whatever the editor; the status bar shows them and changes them.
import { expect, test } from './fixtures';
import { editorEnd, openFile, statusItem, unsavedTabs } from './helpers';

for (const engine of ['monaco', 'codemirror', 'ace'] as const) {
  test(`${engine}: a Windows file stays one, and a conversion elsewhere isn't undone`, async ({ api, workspace: ws, launch }) => {
    await api.settings((s) => {
      s.editor.engine = engine;
      s.editor.autoSave = 'delay';
      s.editor.autoSaveDelay = 300;
    });
    ws.put('a.py', '\uFEFFx = 1\r\ny = 2\r\n');
    ws.put('mixed.py', 'x = 1\r\ny = 2\r\nz = 3\n');
    const page = await launch();
    const ending = statusItem(page, 'eol');
    const unsaved = unsavedTabs(page);
    await openFile(page, 'mixed.py');
    await expect(ending).toHaveText('CRLF');
    await openFile(page, 'a.py');
    await expect(ending).toHaveText('CRLF');
    await expect(page.locator('.editor-host > .engine-mount')).toBeVisible();

    await editorEnd(page);
    await page.keyboard.type('z');
    await expect.poll(() => ws.read('a.py')).toBe('\uFEFFx = 1\r\ny = 2\r\nz');
    await page.keyboard.press('Control+KeyZ');
    await expect.poll(() => ws.read('a.py')).toBe('\uFEFFx = 1\r\ny = 2\r\n');
    await expect(unsaved).toHaveCount(0);

    for (const [text, shown] of [
      ['x = 1\ny = 2\n', 'LF'],
      ['x = 1\r\ny = 2\r\n', 'CRLF'],
    ]) {
      ws.put('a.py', text);
      await expect(ending).toHaveText(shown);
      await page.waitForTimeout(1000); // longer than autosave waits
      expect(ws.read('a.py')).toBe(text);
      await expect(unsaved).toHaveCount(0);
    }

    // Picked in the status bar: the file is converted.
    await ending.click();
    await page.locator('.popup-item', { hasText: /^LF/ }).click();
    await expect(ending).toHaveText('LF');
    await expect.poll(() => ws.read('a.py')).toBe('x = 1\ny = 2\n');
    expect(ws.read('mixed.py')).toBe('x = 1\r\ny = 2\r\nz = 3\n'); // only opened
  });
}
