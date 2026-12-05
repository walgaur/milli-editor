import { expect, test } from './fixtures';

test('opens a file from the tree and runs it', async ({ app, workspace }) => {
  workspace.put('hello.py', 'print("hello from milli")\n');
  await app.reload();
  await app.locator('.tree-name', { hasText: 'hello.py' }).click();
  await app.keyboard.press('Control+Enter');
  await expect(app.locator('.iopanel')).toContainText('hello from milli');
});
