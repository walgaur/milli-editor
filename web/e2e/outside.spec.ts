// Files changed by something else (git, a terminal) while they're open here.
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from './fixtures';
import { chord, editorEnd, openFile, panelPane, sel, statusItem, unsavedTabs } from './helpers';

test('an open file follows the disk: from Quick Open, and after its folder was deleted and came back', async ({
  workspace: ws,
  launch,
}) => {
  ws.put('src/deep/a.py', 'print("one")\n');
  const page = await launch();
  const editor = page.locator('.editor-host');
  const notice = page.locator('.editor-area .notice-text');
  const output = panelPane(page, 'input');

  await test.step('opened with Quick Open, its folder never shown in Files', async () => {
    await chord(page, 'Control', 'p');
    await page.keyboard.type('a.py');
    await expect(page.locator('.qs-row').first()).toContainText('a.py');
    await page.keyboard.press('Enter');
    await expect(editor).toContainText('"one"');
    ws.put('src/deep/a.py', 'print("two")\n');
    await expect(editor).toContainText('"two"');
  });

  await test.step('its folder is deleted and comes back with a newer file: shown, and Run runs it', async () => {
    fs.rmSync(path.join(ws.dir, 'src'), { recursive: true });
    await expect(notice).toContainText('deleted on disk');
    ws.put('src/deep/a.py', 'print("three")\n');
    await expect(editor).toContainText('"three"');
    await expect(notice).toBeHidden();
    await page.keyboard.press('Control+Enter');
    await expect(output).toContainText('three');
    expect(ws.read('src/deep/a.py')).toBe('print("three")\n');
  });

  await test.step('git switches to a branch without the folder and back', async () => {
    ws.git('init', '-q', '-b', 'main');
    ws.git('commit', '-q', '--allow-empty', '-m', 'empty');
    ws.git('switch', '-q', '-c', 'work');
    ws.git('add', '.');
    ws.git('commit', '-q', '-m', 'src');
    ws.git('switch', '-q', 'main');
    await expect(notice).toContainText('deleted on disk');
    ws.git('switch', '-q', 'work');
    await expect(notice).toBeHidden();
    ws.put('src/deep/a.py', 'print("four")\n'); // still watched
    await expect(editor).toContainText('"four"');
  });

  await test.step('with an unsaved edit: the text stays, and Save asks', async () => {
    await editorEnd(page);
    fs.rmSync(path.join(ws.dir, 'src'), { recursive: true });
    await expect(notice).toContainText('deleted on disk');
    await page.keyboard.type('# mine');
    ws.put('src/deep/a.py', 'print("theirs")\n');
    await expect(notice).toContainText('changed on disk');
    await page.keyboard.press('Control+s');
    await expect(notice).toContainText('would overwrite');
    await expect(editor).toContainText('# mine');
    expect(ws.read('src/deep/a.py')).toBe('print("theirs")\n');
  });

  await test.step('"Save to recreate it" works when the folder is gone too', async () => {
    await page.locator('.editor-area .notice-actions button', { hasText: 'Load from disk' }).click();
    fs.rmSync(path.join(ws.dir, 'src'), { recursive: true });
    await expect(notice).toContainText('deleted on disk');
    await page.locator('.editor-area .notice-actions button', { hasText: 'Save' }).click();
    await expect.poll(() => fs.existsSync(path.join(ws.dir, 'src/deep/a.py'))).toBe(true);
    await expect(notice).toBeHidden();
  });
});

for (const engine of ['monaco', 'codemirror', 'ace'] as const) {
  test(`${engine}: a file changed on disk keeps the cursor where it was, and undo brings the old text back`, async ({
    api,
    workspace: ws,
    launch,
  }) => {
    await api.settings((s) => {
      s.editor.engine = engine;
    });
    const lines = Array.from({ length: 40 }, (_, i) => `line_${i + 1} = ${i + 1}`);
    const text = `${lines.join('\r\n')}\r\n`;
    ws.put('a.py', text);
    const page = await launch();
    await openFile(page, 'a.py');
    await statusItem(page, 'cursor').click();
    await page.keyboard.type('20');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowRight');
    await expect(statusItem(page, 'cursor')).toHaveText('Ln 20, Col 2');

    ws.put('a.py', text.replace('line_30 = 30', 'line_30 = 3000'));
    await expect(page.locator(sel.editorArea)).toContainText('3000');
    await expect(statusItem(page, 'cursor')).toHaveText('Ln 20, Col 2');
    await expect(unsavedTabs(page)).toHaveCount(0);

    await page.keyboard.press('Control+KeyZ');
    await expect(unsavedTabs(page)).toHaveCount(1);
    await page.keyboard.press('Control+KeyS');
    await expect.poll(() => ws.read('a.py')).toBe(text);
  });
}
