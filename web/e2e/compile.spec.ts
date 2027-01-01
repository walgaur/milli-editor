// Run starts the program built before when the file didn't change; Compile and run always compiles.
import path from 'node:path';
import { expect, test } from './fixtures';
import { chord, editorEnd, ioMode, openFile } from './helpers';

test('Compile and run takes in a header changed in another folder', async ({ api, workspace: ws, launch }) => {
  ws.put('lib/value.h', '#define VALUE "first"\n');
  ws.put('a.cpp', '#include <cstdio>\n#include "value.h"\nint main() { std::puts(VALUE); }\n');
  ws.put('b.py', 'print("python")\n');
  await api.settings((s) => {
    s.languages.cpp.flags = `-I${path.join(ws.dir, 'lib')}`;
  });
  const page = await launch();
  const more = page.locator('.run-more');
  const item = page.locator('.context-menu .menu-item');
  const output = page.locator('.output-pre.console:visible');

  // Nothing to compile: no arrow.
  await openFile(page, 'b.py');
  await expect(page.locator('.btn-run')).toBeEnabled();
  await expect(more).toBeHidden();

  await openFile(page, 'a.cpp');
  await ioMode(page, 'input');
  await page.locator('.btn-run').click();
  await expect(output).toContainText('first');

  ws.put('lib/value.h', '#define VALUE "second"\n');
  await more.click();
  await expect(item).toHaveText('Compile and run (Ctrl+Shift+Enter)');
  await more.click(); // closes it again
  await expect(item).toBeHidden();
  await more.click();
  await item.click();
  await expect(output).toContainText('second');

  // Run starts that new build; the header isn't looked at.
  ws.put('lib/value.h', '#define VALUE "third"\n');
  await page.locator('.btn-run').click();
  await expect(page.locator('[title^="Same build as before"]').first()).toBeVisible();
  await expect(output).toContainText('second');

  // By its shortcut, from the editor: it compiles, and types nothing there.
  await editorEnd(page);
  await chord(page, 'Control', 'Shift', 'Enter');
  await expect(output).toContainText('third');
  expect(ws.read('a.cpp')).toBe('#include <cstdio>\n#include "value.h"\nint main() { std::puts(VALUE); }\n');

  // From the command bar, and with test cases.
  ws.put('lib/value.h', '#define VALUE "fourth"\n');
  await ioMode(page, 'tests');
  await page.locator('textarea.case-expected').fill('fourth');
  await page.keyboard.press('Control+KeyK');
  await page.keyboard.type('compile and run');
  await page.keyboard.press('Enter');
  await expect(page.locator('.case-pill')).toHaveAttribute('title', /Passed/);
});
