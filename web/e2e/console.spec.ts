// The Console takes the keyboard for a program that runs, and gives it back.
import { expect, test } from './fixtures';
import { editorEnd, ioMode, openFile } from './helpers';

test('a Console run gives the keyboard back to the editor', async ({ workspace: ws, launch }) => {
  ws.put('hi.py', 'print("hi")\n');
  ws.put('ask.py', 'name = input()\nprint("hello", name)\n');
  ws.put('slow.cpp', '#include <bits/stdc++.h>\nint main() { std::string s; std::cin >> s; std::cout << "got " << s; }\n');
  const page = await launch();
  const field = page.locator('.console-input:visible');
  const status = page.locator('.run-status:visible');
  await openFile(page, 'hi.py');
  await ioMode(page, 'console');

  await test.step('a program that only prints', async () => {
    await editorEnd(page);
    await page.keyboard.press('Control+Enter');
    await expect(status).toHaveText('Success');
    await page.keyboard.type('# abc');
    await expect(page.locator('.editor-area')).toContainText('# abc');
  });

  await test.step('a program that asks: type at once, then back in the editor', async () => {
    await openFile(page, 'ask.py');
    await editorEnd(page);
    await page.keyboard.press('Control+Enter');
    await expect(field).toBeFocused();
    await page.keyboard.type('milli');
    await page.keyboard.press('Enter');
    await expect(page.locator('.console-body:visible')).toContainText('hello milli');
    await expect(status).toHaveText('Success');
    await page.keyboard.type('# def');
    await expect(page.locator('.editor-area')).toContainText('# def');
  });

  await test.step('typing on while it compiles stays in the editor', async () => {
    await openFile(page, 'slow.cpp');
    await editorEnd(page);
    await page.keyboard.press('Control+Enter');
    await page.keyboard.type('// more', { delay: 20 });
    await expect(field).toBeVisible({ timeout: 20_000 });
    await expect(field).not.toBeFocused();
    await page.keyboard.type(' text');
    await expect(page.locator('.editor-area')).toContainText('// more text');
    await expect(field).toHaveValue('');
  });
});

test('lines pasted into the Console arrive as lines, and in order', async ({ workspace: ws, launch }) => {
  ws.put('lines.py', 'import sys\nfor line in sys.stdin:\n    print(repr(line))\n');
  const page = await launch();
  const field = page.locator('.console-input:visible');
  const output = page.locator('.console-body:visible');
  const paste = (text: string) =>
    field.evaluate((el, t) => {
      const data = new DataTransfer();
      data.setData('text/plain', t);
      // A paste the page leaves alone is the browser's to do; made up here, it does nothing then.
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }, text);
  await openFile(page, 'lines.py');
  await ioMode(page, 'console');
  await page.keyboard.press('Control+Enter');
  await expect(field).toBeFocused();

  await page.keyboard.type('n=[]');
  await page.keyboard.press('ArrowLeft');
  await paste('3\r\n1 2 3\r\n4 5');
  await expect(field).toHaveValue('4 5]');
  await page.keyboard.type(' 6'); // where the pasted text ended
  await page.keyboard.press('Enter');
  // The end of input right after a slow send: it doesn't overtake it.
  let first = true;
  await page.route('**/stdin', async (r) => {
    if (first) {
      first = false;
      await new Promise((done) => setTimeout(done, 700));
    }
    await r.continue();
  });
  await paste('last\n');
  await page.keyboard.press('Control+KeyD');
  await expect(page.locator('.run-status:visible')).toHaveText('Success');
  const got = (await output.textContent())?.match(/'[^']*'/g);
  expect(got).toEqual(["'n=[3\\n'", "'1 2 3\\n'", "'4 5 6]\\n'", "'last\\n'"]);
});
