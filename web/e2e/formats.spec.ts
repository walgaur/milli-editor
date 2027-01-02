// Files that are written but not run (JSON, YAML, TOML, Markdown): coloured, commented out
// with the same keys, and the top bar says what they are instead of offering Run.
import { expect, test } from './fixtures';
import { colours, command, editorEnd, fileTab, LINES, openFile, renameBox, runButton, sel, topButton } from './helpers';

const FILES = {
  JSON: { file: 'data.json', text: '{\n  // why\n  "name": "milli",\n  "count": 3\n}', commented: /\/\/ ?\}$/ },
  YAML: { file: 'ci.yml', text: '# why\non:\n  push: true\n  count: 3', commented: /# ?count: 3$/ },
  TOML: { file: 'Cargo.toml', text: '# why\n[package]\nname = "milli"\ncount = 3', commented: /# ?count = 3$/ },
  Markdown: {
    file: 'README.md',
    text: '# Milli\n\nSome **bold** text and `code`.\n\n```python\ndef f(): return 1\n```\n\nlast',
    commented: /<!-- ?last ?-->$/,
  },
} as const;

for (const engine of ['monaco', 'codemirror', 'ace'] as const) {
  test(`${engine}: JSON, YAML, TOML and Markdown have colours and comments`, { tag: '@quick' }, async ({ api, workspace: ws, launch }) => {
    for (const { file, text } of Object.values(FILES)) ws.put(file, text);
    await api.settings((s) => {
      s.editor.engine = engine;
    });
    const page = await launch();
    for (const [name, { file, text, commented }] of Object.entries(FILES)) {
      await openFile(page, file);
      await expect(page.locator(LINES[engine], { hasText: name === 'Markdown' ? 'bold' : 'count' }).first()).toBeVisible();
      await expect.poll(() => colours(page, LINES[engine]), name).toBeGreaterThan(2);
      await expect(fileTab(page, file).locator(`.file-icon[aria-label="${name}"]`)).toBeVisible();
      await expect(page.locator('.island-format')).toHaveText(name);
      await expect(runButton(page)).toBeHidden();

      await editorEnd(page);
      await page.keyboard.press('Control+/');
      await page.keyboard.press('Control+s');
      await expect.poll(() => ws.read(file), name).toMatch(commented);
      await page.keyboard.press('Control+/');
      await page.keyboard.press('Control+s');
      await expect.poll(() => ws.read(file), name).toBe(text);
    }
  });
}

test('a file that isn’t run has no Run, and its name can’t be given a language', async ({ app: page, workspace: ws }) => {
  ws.put('a.py', 'print(1)\n');
  ws.put('notes', 'plain\n');
  ws.put('data.json', '{}\n');
  await openFile(page, 'a.py');
  await expect(runButton(page)).toBeVisible();
  const island = await page.locator('.island').boundingBox();
  await openFile(page, 'data.json');
  await expect(runButton(page)).toBeHidden();
  await expect(page.locator('.island-file')).toBeDisabled();
  expect(await page.locator('.island').boundingBox()).toEqual(island); // nothing moves
  await page.keyboard.press('Control+Enter');
  await expect(page.locator('.toast', { hasText: "data.json is JSON: there's nothing to run." })).toBeVisible();
  await page.keyboard.press('Control+KeyK');
  await expect(page.locator('.qs-row', { hasText: 'Go to a file' })).toBeVisible();
  await expect(page.locator('.qs-row', { hasText: 'Run data.json' })).toHaveCount(0);
  await page.keyboard.press('Escape');

  // One whose kind isn't known still asks for a language.
  await openFile(page, 'notes');
  await expect(runButton(page)).toBeVisible();
  await expect(page.locator('.island-file')).toBeEnabled();
  await expect(page.locator('.island-format')).toBeHidden();
  await expect(topButton(page, 'Settings')).toBeVisible();
});

test('a renamed file changes its kind', async ({ app: page, workspace: ws }) => {
  ws.put('a.txt', 'x: 1\n');
  await openFile(page, 'a.txt');
  await expect(page.locator('.island-format')).toBeHidden();
  await fileTab(page, 'a.txt').click({ button: 'right' });
  await page.locator('.context-menu .menu-item', { hasText: 'Rename' }).click();
  await renameBox(page).fill('a.yaml');
  await page.keyboard.press('Enter');
  await expect(page.locator('.island-format')).toHaveText('YAML');
  await expect(page.locator(sel.treeRow).locator('.file-icon[aria-label="YAML"]')).toBeVisible();
  await command(page, 'Toggle line comment');
  await page.keyboard.press('Control+s');
  await expect.poll(() => ws.read('a.yaml')).toMatch(/^# ?x: 1/);
});
