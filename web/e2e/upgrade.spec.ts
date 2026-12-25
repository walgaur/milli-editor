// After an upgrade Milli restarts as the new version; a page already open is out of date.
// It reloads itself (saving first: a reload brings everything back) when a part it loads
// later is gone, or when the server serves another page after its stream came back; with
// an unsaved edit it offers the reload instead.
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from './fixtures';
import { editorEnd, openFile } from './helpers';

const marked = (page: import('@playwright/test').Page) => page.evaluate(() => (window as unknown as { old?: boolean }).old === true);
const mark = (page: import('@playwright/test').Page) =>
  page.evaluate(() => {
    (window as unknown as { old?: boolean }).old = true;
  });

test('a page from before an upgrade reloads itself, or offers to with an unsaved edit', async ({ api, workspace: ws, launch }) => {
  await api.settings((s) => {
    s.editor.autoSave = 'off';
  });
  ws.put('a.py', 'print(1)\n');
  const page = await launch();
  await openFile(page, 'a.py');

  await test.step('a part it needs is gone: it reloads, and the open file comes back', async () => {
    await mark(page);
    await page.evaluate(() => window.dispatchEvent(new Event('vite:preloadError', { cancelable: true })));
    await expect.poll(() => marked(page).catch(() => true)).toBe(false);
    await expect(page.locator('.tab.active .tab-name')).toHaveText('a.py');
  });

  await test.step('the server serves another page (an upgrade restarted it): it reloads when shown again', async () => {
    const index = path.join(process.env.MILLI_E2E_WEB_DIR ?? path.resolve('dist'), 'index.html');
    const before = fs.readFileSync(index, 'utf8');
    await mark(page);
    try {
      fs.writeFileSync(index, `${before}<!-- a newer build -->\n`);
      // As after a laptop woke up (the stream coming back after a restart checks the same way).
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await expect.poll(() => marked(page).catch(() => true)).toBe(false);
      await expect(page.locator('.tab.active .tab-name')).toHaveText('a.py');
    } finally {
      fs.writeFileSync(index, before);
    }
  });

  await test.step('with an unsaved edit: no reload, a Reload offer', async () => {
    await expect(page.locator('.editor-host .monaco-editor')).toBeVisible(); // reloaded: the editor is back
    await editorEnd(page);
    await page.keyboard.type('# not saved');
    await expect(page.locator('.tab.unsaved')).toHaveCount(1);
    await mark(page);
    await page.evaluate(() => window.dispatchEvent(new Event('vite:preloadError', { cancelable: true })));
    await expect(page.locator('.toast')).toContainText('Milli was updated');
    expect(await marked(page)).toBe(true);
  });
});
