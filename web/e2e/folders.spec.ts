// Switching folders: a Cancel, or a folder that can't be opened, leaves everything as it was.
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from './fixtures';
import { editorEnd, ioMode, openFile, sel } from './helpers';

test('nothing closes until the other folder is open', async ({ workspace: ws, launch }) => {
  for (const name of ['a.py', 'b.py', 'c.py']) ws.put(name, `print("${name}")\n`);
  const other = `${ws.dir}-other`;
  fs.mkdirSync(other, { recursive: true });
  fs.writeFileSync(path.join(other, 'c.py'), 'print("c.py")\n'); // the same name and text
  const page = await launch();
  const tabs = page.locator(sel.tabName);
  const question = page.locator('.modal.dialog');
  const dialog = page.locator('.folder-modal');

  await openFile(page, 'a.py');
  await ioMode(page, 'input');
  await page.locator(sel.stdin).fill('5 6 7');
  await openFile(page, 'b.py');
  await openFile(page, 'c.py');
  await editorEnd(page);
  await page.keyboard.type('# edited');
  await expect(page.locator('.tab.unsaved')).toHaveCount(1);

  const untouched = async () => {
    await expect(tabs).toHaveText(['a.py', 'b.py', 'c.py']);
    await expect(page.locator('.tab.unsaved')).toHaveCount(1);
    await expect(page.locator(sel.editorArea)).toContainText('# edited');
    await page.locator(sel.tab, { hasText: 'a.py' }).click();
    await expect(page.locator(sel.stdin)).toHaveValue('5 6 7');
  };
  const choose = async () => {
    await page.locator('.ws-switcher').click();
    await page.locator('.context-menu .menu-item', { hasText: 'Open Folder' }).click();
    await expect(dialog.locator('.breadcrumbs')).toContainText(path.basename(ws.dir)); // it starts here
    await dialog.getByLabel('Folder path').fill(other);
    await page.keyboard.press('Enter');
    await expect(dialog.locator('.breadcrumbs')).toContainText(path.basename(other));
  };
  const open = dialog.getByRole('button', { name: /^Open/ });

  await test.step('Cancel', async () => {
    await choose();
    await open.click();
    await question.getByRole('button', { name: 'Cancel' }).click();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await untouched();
  });

  await test.step("a folder that's gone by then", async () => {
    await choose();
    fs.renameSync(other, `${other}-away`);
    await open.click();
    await question.getByRole('button', { name: "Don't Save" }).click();
    await expect(dialog).toContainText("Couldn't open folder");
    fs.renameSync(`${other}-away`, other);
    await page.keyboard.press('Escape');
    await page.locator(sel.tab, { hasText: 'c.py' }).click();
    await untouched();
    // The page isn't stuck: typing works.
    await page.locator(sel.tab, { hasText: 'c.py' }).click();
    await editorEnd(page);
    await page.keyboard.type(' more');
    await expect(page.locator(sel.editorArea)).toContainText('# edited more');
  });

  await test.step('it opens, and coming back brings the tabs and STDIN', async () => {
    await choose();
    await open.click();
    await question.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(tabs).toHaveCount(0);
    expect(ws.read('c.py')).toBe('print("c.py")\n# edited more');
    expect(fs.readFileSync(path.join(other, 'c.py'), 'utf8')).toBe('print("c.py")\n');
    await page.locator('.ws-switcher').click();
    await page.locator(`.context-menu .menu-item[title="${ws.dir}"]`).click();
    await expect(tabs).toHaveText(['a.py', 'b.py', 'c.py']);
    await page.locator(sel.tab, { hasText: 'a.py' }).click();
    await expect(page.locator(sel.stdin)).toHaveValue('5 6 7');
  });
});

test('Close All with a Cancel closes none', async ({ workspace: ws, launch }) => {
  for (const name of ['a.py', 'b.py']) ws.put(name, 'print(1)\n');
  const page = await launch();
  await openFile(page, 'a.py');
  await openFile(page, 'b.py');
  await editorEnd(page);
  await page.keyboard.type('# edited');
  await page.locator(sel.tab, { hasText: 'a.py' }).click({ button: 'right' });
  await page.locator('.context-menu .menu-item', { hasText: 'Close All' }).click();
  await page.locator('.modal.dialog').getByRole('button', { name: 'Cancel' }).click();
  await expect(page.locator(sel.tabName)).toHaveText(['a.py', 'b.py']);
});
