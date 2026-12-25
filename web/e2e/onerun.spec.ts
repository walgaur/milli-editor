// One program runs at a time: running another file while one waits for input offers to stop
// it, and does both in one click.
import { expect, test } from './fixtures';
import { ioMode, openFile } from './helpers';

test('running a second file offers to stop the first and run', async ({ workspace: ws, launch }) => {
  ws.put('a.py', 'input()\n');
  ws.put('b.py', 'print("b waits")\ninput()\n');
  const page = await launch();
  const tab = (name: string) => page.locator('.tab', { hasText: name });
  const note = page.locator('.toast', { hasText: 'is still running' });
  await openFile(page, 'a.py');
  await ioMode(page, 'console');
  await page.keyboard.press('Control+Enter');
  await expect(tab('a.py')).toHaveClass(/running/);

  // b.py doesn't start; the note names what's running.
  await openFile(page, 'b.py');
  await page.keyboard.press('Control+Enter');
  await expect(note).toContainText('a.py is still running.');
  await expect(tab('b.py')).not.toHaveClass(/running/);

  // Stop it and run: a.py ends, b.py runs, the note goes.
  await note.getByRole('button', { name: 'Stop it and run' }).click();
  await expect(page.locator('.console-body:visible')).toContainText('b waits');
  await expect(tab('a.py')).not.toHaveClass(/running/);
  await expect(tab('b.py')).toHaveClass(/running/);
  await expect(note).toHaveCount(0);

  // Stop and Run right after each other: never refused.
  for (let i = 0; i < 5; i++) {
    await page.locator('.btn-run').click(); // Stop
    await page.locator('.btn-run').click(); // Run
    await expect(page.locator('.console-body:visible')).toContainText('b waits');
    await expect(tab('b.py')).toHaveClass(/running/);
  }

  // The note also goes by itself when the running program ends.
  await openFile(page, 'a.py');
  await page.keyboard.press('Control+Enter');
  await expect(note).toContainText('b.py is still running.');
  await tab('b.py').click();
  await page.locator('.btn-run').click(); // Stop
  await expect(note).toHaveCount(0);
});
