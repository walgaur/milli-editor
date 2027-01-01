// What's on the page stays there when something else changes: the thing under the pointer, in
// focus or being read isn't replaced. And what follows from it: going through things by
// keyboard, and names for screen readers.
import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { currentTabName, fileTab, openFile, panel, panelTab, renameBox, runButton, stopButton } from './helpers';

/** Ends by itself after a moment, while something else is being done. */
const SHORT = 'import time\nprint("go", flush=True)\ntime.sleep(1.5)\n';

const focused = (page: Page) => page.evaluate(() => document.activeElement?.className ?? '');

test('file tabs stay while another one changes', async ({ workspace: ws, launch }) => {
  ws.put('a.py', SHORT);
  ws.put('b.py', 'print("b")\n');
  const page = await launch();
  await openFile(page, 'a.py');
  await openFile(page, 'b.py');
  const a = fileTab(page, 'a.py');
  const b = fileTab(page, 'b.py');
  await b.evaluate((el) => el.setAttribute('data-same', 'yes'));
  const run = async () => {
    await a.click();
    await runButton(page).click();
    await expect(stopButton(page)).toBeVisible();
  };
  const ended = () => expect(a).not.toHaveClass(/running/, { timeout: 15_000 });

  await test.step('a press on one counts although a program ends before the button comes up', async () => {
    await run();
    const box = await b.boundingBox();
    if (!box) throw new Error('no tab');
    await page.mouse.move(box.x + 20, box.y + 12);
    await page.mouse.down();
    await ended();
    await page.mouse.up();
    await expect(currentTabName(page)).toHaveText('b.py');
  });

  await test.step('a name being typed stays as it is', async () => {
    await run();
    await b.click({ button: 'right' });
    await page.locator('.context-menu .menu-item', { hasText: 'Rename' }).click();
    await page.keyboard.type('longer');
    await page.keyboard.press('ArrowLeft');
    await ended();
    await page.keyboard.type('X');
    await expect(renameBox(page)).toHaveValue('longeXr.py');
    await expect(renameBox(page)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(b.locator('.tab-name')).toHaveText('b.py');
  });

  await expect(b).toHaveAttribute('data-same', 'yes');
});

test('the arrow keys go through the open files and the run panel', async ({ workspace: ws, launch }) => {
  for (const name of ['a.py', 'b.py', 'c.py']) ws.put(name, `print("${name}")\n`);
  const page = await launch();
  for (const name of ['a.py', 'b.py', 'c.py']) await openFile(page, name);
  await page.keyboard.press('Control+KeyS'); // the keyboard is what's in use
  await fileTab(page, 'c.py').focus();
  await page.keyboard.press('ArrowLeft');
  await expect(currentTabName(page)).toHaveText('b.py');
  await expect(fileTab(page, 'b.py')).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(currentTabName(page)).toHaveText('a.py');
  await page.keyboard.press('ArrowLeft'); // the first one
  await expect(fileTab(page, 'a.py')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(currentTabName(page)).toHaveText('b.py');
  // Enter goes into the file.
  await page.keyboard.press('Enter');
  await page.keyboard.type('#here');
  await page.keyboard.press('Control+KeyS');
  await expect.poll(() => ws.read('b.py')).toContain('#here');
  // A click still goes straight into it.
  await fileTab(page, 'a.py').click();
  await page.keyboard.type('#there');
  await page.keyboard.press('Control+KeyS');
  await expect.poll(() => ws.read('a.py')).toContain('#there');

  await panel(page, 'console');
  await panelTab(page, 'console').focus();
  await page.keyboard.press('ArrowRight');
  await expect(panelTab(page, 'input')).toHaveAttribute('aria-selected', 'true');
  await expect(panelTab(page, 'input')).toBeFocused();
});

test('a new notice leaves the ones already there alone', async ({ workspace: ws, launch }) => {
  ws.put('a.py', 'print(1)\n');
  const page = await launch();
  await openFile(page, 'a.py');
  await page.evaluate(() => {
    const w = window as unknown as { started: number };
    w.started = 0;
    document.querySelector('.toasts')?.addEventListener('animationstart', () => w.started++);
  });
  for (const item of ['Copy Path', 'Copy Relative Path']) {
    await fileTab(page, 'a.py').click({ button: 'right' });
    await page.locator('.context-menu .menu-item', { hasText: new RegExp(`^${item}$`) }).click();
  }
  await expect(page.locator('.toast')).toHaveCount(2);
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => (window as unknown as { started: number }).started)).toBe(2);
});

test('the command bar keeps its highlight when the files arrive', async ({ workspace: ws, launch }) => {
  ws.put('wrap.py', 'print(1)\n');
  const page = await launch();
  let send: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    send = resolve;
  });
  await page.route('**/api/v1/fs/files*', async (route) => {
    await held;
    await route.continue();
  });
  await page.keyboard.press('Control+KeyK');
  await page.keyboard.type('wrap');
  const active = page.locator('.qs-row.active .qs-label');
  await expect(active).toHaveText('Word wrap');
  send();
  await expect(page.locator('.qs-row', { hasText: 'wrap.py' })).toBeVisible();
  await expect(active).toHaveText('Word wrap');
});

test('the system usage panel keeps its buttons while it measures', async ({ launch }) => {
  const page = await launch();
  await page.locator('.status-system').click();
  const settings = page.locator('.sys-panel').getByRole('button', { name: 'Settings…' });
  await expect(page.locator('.sys-panel .sys-row').first()).toBeVisible();
  await settings.focus();
  await page
    .locator('.sys-panel .sys-row')
    .first()
    .evaluate((el) => el.setAttribute('data-old', ''));
  await expect(page.locator('.sys-panel [data-old]')).toHaveCount(0, { timeout: 10_000 }); // measured again
  await expect(settings).toBeFocused();
});

test('folded lines in Show Changes open with the keyboard', async ({ api, workspace: ws, launch }) => {
  const lines = Array.from({ length: 60 }, (_, i) => `# line ${i + 1}`);
  ws.put('a.py', `${lines.join('\n')}\n`);
  ws.git('init', '-q');
  ws.git('add', '-A');
  ws.git('commit', '-q', '-m', 'first');
  lines[30] = '# changed';
  ws.put('a.py', `${lines.join('\n')}\n`);
  await api.settings((s) => {
    s.editor.gitChanges = true;
  });
  const page = await launch();
  await expect(page.locator('.tree-row.git-M')).toBeVisible();
  await page.locator('.tree-row.git-M').click({ button: 'right' });
  await page.locator('.context-menu .menu-item', { hasText: 'Show Changes' }).click();
  const folds = page.locator('.diff-fold');
  await expect(folds).toHaveCount(2);
  await folds.first().focus();
  await page.keyboard.press('Enter');
  await expect(folds).toHaveCount(1);
  expect(await focused(page)).toContain('diff-body');
});

test('a screen reader hears how a run ended, not its output', async ({ workspace: ws, launch }) => {
  ws.put('a.py', 'print(input())\n');
  const page = await launch();
  await openFile(page, 'a.py');
  const said = page.locator('.run-announcer');
  await panel(page, 'input');
  await runButton(page).click();
  await expect(said).toHaveText('Runtime error');
  await expect(page.locator('.output-pre[aria-live]')).toHaveCount(0);
  await panel(page, 'tests');
  await page.locator('textarea.case-input').fill('5');
  await page.locator('textarea.case-expected').fill('5');
  await runButton(page).click();
  await expect(said).toHaveText('Passed');
  await page.getByRole('button', { name: 'Add a test case' }).click();
  await page.locator('textarea.case-input').fill('6');
  await page.locator('textarea.case-expected').fill('7');
  await runButton(page).click();
  await expect(said).toHaveText('1 of 2 passed');
});

// What Chrome tells a screen reader: a control or a dialog without a name is only "switch, on".
test('controls and dialogs have names', async ({ workspace: ws, launch }) => {
  ws.put('a.py', 'print(1)\n');
  const page = await launch();
  await openFile(page, 'a.py');
  const cdp = await page.context().newCDPSession(page);
  const nameless = async () => {
    const { nodes } = await cdp.send('Accessibility.getFullAXTree');
    const need = /^(switch|combobox|spinbutton|textbox|searchbox|checkbox|button|dialog|alertdialog|tablist|tree)$/;
    return nodes
      .filter((n) => !n.ignored && need.test(String(n.role?.value)) && !String(n.name?.value ?? '').trim())
      .map((n) => String(n.role?.value));
  };
  expect(await nameless()).toEqual([]);
  await page.keyboard.press('Control+Comma');
  for (const tab of await page.locator('.settings-tab').all()) {
    await tab.click();
    expect(await nameless(), (await tab.textContent()) ?? '').toEqual([]);
  }
  await expect(page.getByRole('switch', { name: 'Word wrap' })).toHaveCount(0); // another tab is shown
  await page.locator('.settings-tab', { hasText: /^Editor$/ }).click();
  await expect(page.getByRole('switch', { name: 'Word wrap' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.locator('.tree-row', { hasText: 'a.py' }).click({ button: 'right' });
  await page.locator('.context-menu .menu-item', { hasText: /^Delete/ }).click();
  await expect(page.getByRole('alertdialog', { name: /^Delete "a\.py"\?$/ })).toBeVisible();
});
