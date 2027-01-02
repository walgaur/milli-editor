// Small page helpers shared by the specs. They name the UI in one place, so a redesign
// changes selectors here rather than in every test.
import { expect, type Locator, type Page } from '@playwright/test';

export const sel = {
  topbar: '.topbar',
  statusbar: '.statusbar',
  elsewhere: '.open-elsewhere',
  treeRow: '.tree-row',
  treeName: '.tree-name',
  tabName: '.tab-name',
  tabRow: '.editor-area .tab-list',
  renameBox: '.name-box',
  newFile: '.tab-add:visible',
  stdin: '.stdin-input:not(.case-input):not(.case-expected)',
  editorArea: '.editor-area',
  /** The tree of files, wherever it is. */
  files: '.tree',
};

/** The hint showing for what the pointer is on (Milli's own, in place of the browser's tooltip). */
export function hint(page: Page): Locator {
  return page.locator('.hover-hint.shown');
}

/** Clicks a file or folder in the tree by its name. */
export async function clickTree(page: Page, name: string): Promise<void> {
  await page
    .locator(sel.treeRow)
    .filter({ has: page.locator(sel.treeName, { hasText: new RegExp(`^${escapeRegExp(name)}$`) }) })
    .first()
    .click();
}

/** Opens a file from the tree and waits for its tab. */
export async function openFile(page: Page, name: string): Promise<void> {
  await clickTree(page, name);
  await expect(page.locator(sel.tabName, { hasText: new RegExp(`^${escapeRegExp(name)}$`) })).toBeVisible();
}

// ---------------------------------------------------------------- the files' tabs

/** The tabs of the open files, or the one whose name contains `name`. */
export function fileTab(page: Page, name?: string | RegExp): Locator {
  return page.locator('.tab', name === undefined ? {} : { hasText: name });
}

/** The names on the files' tabs, in their order. */
export function tabNames(page: Page): Promise<string[]> {
  return fileTab(page).locator(sel.tabName).allTextContents();
}

/** The tab with a file's changes. */
export function changesTab(page: Page, name: string): Locator {
  return page.locator('.tab[data-tab$="^"]', { hasText: name });
}

/** The tab of the current file: the one Run runs. */
export function currentTab(page: Page): Locator {
  return page.locator('.tab.active');
}

export function currentTabName(page: Page): Locator {
  return currentTab(page).locator(sel.tabName);
}

/** The tabs with the dot that says "not saved". */
export function unsavedTabs(page: Page): Locator {
  return page.locator('.tab.unsaved');
}

/** Presses × on a file's tab (the current one's without a name). */
export async function closeTab(page: Page, name?: string | RegExp): Promise<void> {
  const tab = name === undefined ? currentTab(page) : fileTab(page, name);
  await tab.hover(); // (unsaved, it has a dot in its place until then)
  await tab.locator('.tab-close').click();
}

/** The box a file's name becomes while it's renamed in its tab. */
export function renameBox(page: Page): Locator {
  return fileTab(page).locator(sel.renameBox);
}

// ---------------------------------------------------------------- the panels beside the code

type PanelName = 'files' | 'console' | 'input' | 'output' | 'tests' | 'result' | 'board';

/** What's pressed to see a panel. */
export function panelTab(page: Page, name: PanelName): Locator {
  return page.locator(`.panel-tab[data-panel="${name}"]`);
}

/** The dot on a panel's tab that says how its last run went. */
export function panelDot(page: Page, name: PanelName): Locator {
  return panelTab(page, name).locator('.panel-dot');
}

/** The pane a panel is in. */
export function panelPane(page: Page, name: PanelName): Locator {
  return page.locator('.pane:visible', { has: page.locator(`.panel-tab[data-panel="${name}"]`) });
}

/** The gap to the left of a pane, which is dragged to make it wider or narrower. */
export async function dividerLeftOf(page: Page, pane: Locator): Promise<Locator> {
  const edge = (await pane.boundingBox())!.x;
  const dividers = page.locator('.dock > .divider[data-dir="row"]');
  const at = await dividers.evaluateAll((all, x) => all.findIndex((d) => Math.abs(d.getBoundingClientRect().right - x) < 1), edge);
  return dividers.nth(at);
}

/** Takes hold of something by its left part and holds it over (x, y). */
export async function dragTo(page: Page, what: Locator, x: number, y: number): Promise<void> {
  const b = (await what.boundingBox())!;
  await page.mouse.move(b.x + Math.min(30, b.width / 2), b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, y, { steps: 6 });
}

/** Drags something to a place in a pane: shares of its width and height (0.5, 0.5: its middle). */
export async function dropOn(page: Page, what: Locator, pane: Locator, x: number, y: number): Promise<void> {
  const b = (await pane.boundingBox())!;
  await dragTo(page, what, b.x + b.width * x, b.y + b.height * y);
  await page.mouse.up();
}

/** Shows a panel: Console, Input or Tests. */
export async function panel(page: Page, name: PanelName): Promise<void> {
  await panelTab(page, name).click();
}

/** What the panel in view says about the last run ("Success"). */
export function runStatus(page: Page): Locator {
  return page.locator('.run-status:visible');
}

// ---------------------------------------------------------------- the panes

export const codePanes = (page: Page): Locator => page.locator('.pane.editor-area:visible');

/** Every pane that can be seen: its tabs (the one in front marked), where it is and how big. */
export const panesNow = (page: Page): Promise<string[]> =>
  page.locator('.pane:visible').evaluateAll((panes) =>
    panes
      .map((p) => {
        const r = p.getBoundingClientRect();
        const names = [...p.querySelectorAll('.pane-row [role=tab]')].map(
          (t) => `${t.querySelector('.tab-name, .panel-name')?.textContent}${t.classList.contains('front') ? '*' : ''}`,
        );
        return `${[r.x, r.y, r.width, r.height].map(Math.round).join(' ')}: ${names.join(' ')}`;
      })
      .sort(),
  );

/** The keyboard is somewhere in the dock, in a pane that can be seen. */
export const keyboardSeen = (page: Page): Promise<boolean> =>
  page.evaluate(() => {
    const at = document.activeElement;
    return !!at?.closest('.pane') && at.getClientRects().length > 0;
  });

// ---------------------------------------------------------------- the top and status bars

/** Run; while the file's program runs, Stop is in its place. */
export function runButton(page: Page): Locator {
  return page.locator('.btn-run');
}

/** Run's button while it says Stop: there's none when the current file isn't running. */
export function stopButton(page: Page): Locator {
  return page.locator('.btn-run.running');
}

/** Waits until the current file's program has ended (Stop comes a moment after the start only). */
export async function runEnded(page: Page): Promise<void> {
  await expect(page.locator('.btn-run[aria-busy="true"]')).toHaveCount(0, { timeout: 30_000 });
}

/** A button at either end of the top bar. */
export function topButton(page: Page, name: 'Files' | 'Terminal' | 'Board' | 'Layout' | 'Settings' | 'Log out'): Locator {
  return page.locator(`.top-btn[aria-label="${name}"]`);
}

/** A layout in the Layout menu or in Settings. */
export function layoutNamed(page: Page, name: string): Locator {
  return page.locator('.layout-tile .layout-pick').and(page.getByRole('button', { name, exact: true }));
}

/** Runs the first thing the command bar finds. */
export async function command(page: Page, text: string): Promise<void> {
  await page.keyboard.press('Control+k');
  await page.locator('.qs-input').fill(text);
  await page.keyboard.press('Enter');
}

/** Whether the top bar has more in it than fits. */
export function topbarOverflows(page: Page): Promise<boolean> {
  return page.locator(sel.topbar).evaluate((t) => t.scrollWidth > t.clientWidth);
}

export function statusItem(page: Page, name: 'cursor' | 'tabsize' | 'eol' | 'engine' | 'colortheme' | 'disconnected'): Locator {
  return page.locator(`${sel.statusbar} .status-${name}`);
}

/** Light or dark, in the status bar. */
export function themeToggle(page: Page): Locator {
  return page.locator(`${sel.statusbar} .theme-toggle`);
}

// ---------------------------------------------------------------- the terminal

/** The terminals that can be seen: there's none when they're hidden. */
export function openTerminal(page: Page): Locator {
  return page.locator('.terminal-part:visible');
}

/** Their screens, one for each pane. */
export function terminalScreen(page: Page): Locator {
  return openTerminal(page).locator('.xterm');
}

/** The panes with a terminal in front. */
export function terminalPanes(page: Page): Locator {
  return page.locator('.terminal-pane:visible');
}

/** The drop-down, when it's down. */
export function dropDown(page: Page): Locator {
  return page.locator('.drop.open');
}

export function terminalTabs(page: Page): Locator {
  return page.locator('.terminal-tab');
}

/** The name of the terminal used last. */
export function currentTerminalName(page: Page): Locator {
  return page.locator('.terminal-pane.focused .terminal-tab.front .panel-name');
}

/** A button above the terminal used last, by its name. */
export function terminalButton(page: Page, name: string): Locator {
  return page.locator('.terminal-pane.focused .pane-row').getByRole('button', { name });
}

/** Picks where a tab goes, in its right-click menu. */
export async function send(page: Page, tab: Locator, where: string): Promise<void> {
  await tab.click({ button: 'right' });
  await page.locator(`.menu-picture[aria-label="${where}"]`).click();
}

/** The board, while it's shown. */
export function board(page: Page): Locator {
  return page.locator('.board:visible');
}

// ---------------------------------------------------------------- typing and drawing

/** Presses a shortcut one key at a time, as a keyboard does. */
export async function chord(page: Page, ...keys: string[]): Promise<void> {
  const key = keys.pop() ?? '';
  for (const m of keys) await page.keyboard.down(m);
  await page.keyboard.press(key);
  for (const m of keys.reverse()) await page.keyboard.up(m);
}

/** Puts the cursor at the end of the open file. */
export async function editorEnd(page: Page): Promise<void> {
  await page.locator(sel.editorArea).click({ position: { x: 300, y: 60 } });
  await page.keyboard.press('Control+End');
}

export function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Draws a squiggle with the pen (Excalidraw's Draw tool) across the board. */
export async function scribble(page: Page, dy = 0): Promise<void> {
  const canvas = page.locator('.board .excalidraw canvas.interactive');
  await expect(canvas).toBeVisible();
  await page.locator('.board .excalidraw').focus();
  await page.keyboard.press('7');
  const box = await canvas.boundingBox();
  if (!box) throw new Error('no canvas');
  const x = box.x + box.width / 2 - 120;
  const y = box.y + box.height / 2 + dy;
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) await page.mouse.move(x + i * 20, y + (i % 2 ? 18 : -18), { steps: 2 });
  await page.mouse.up();
}

/** The different colours the shown code has. */
export const colours = (page: Page, line: string): Promise<number> =>
  page.locator(line).evaluateAll((lines) => {
    const seen = new Set<string>();
    for (const l of lines) {
      const walk = document.createTreeWalker(l, NodeFilter.SHOW_TEXT);
      while (walk.nextNode()) {
        const parent = walk.currentNode.parentElement;
        if (parent && walk.currentNode.textContent?.trim()) seen.add(getComputedStyle(parent).color);
      }
    }
    return seen.size;
  });

/** A line of code in each editor. */
export const LINES = { monaco: '.view-line', codemirror: '.cm-line', ace: '.ace_text-layer .ace_line' } as const;
