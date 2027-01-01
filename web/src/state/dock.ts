// Where every tab is: the only writer of the layout, and with it of which file is the current
// one (the file whose tab was in front last in the code pane used last; Run runs it, and every
// panel is about it). The rules are in dock/moves.ts, without the page; here they meet the open
// files, and what's saved.
//
// Two layouts are kept, for small windows and for big ones: what suits one leaves the other too
// little room. Which pane shows which file belongs to the folder (reopen.ts saves it).
import * as api from '../api/client';
import type { State } from '../api/types';
import type { Divider, FileKey, PaneId, PanelKey, Placed, Spread, TabKey, TerminalKey } from '../dock/layout';
import * as moves from '../dock/moves';
import { BIG, type Desk, type Dock, DROP_HEIGHT, fileOf, isFileTab, isTerminal, isTextTab, type Place, type Side } from '../dock/moves';
import {
  DEFAULT_LAYOUT,
  fromOld,
  loadLayout,
  oldTerminals,
  oneColumn,
  type Row,
  type SavedDock,
  type SavedTerminal,
  saveLayout,
  saveRows,
} from '../dock/saved';
import { debounce } from '../util/debounce';
import { createEmitter } from '../util/emitter';
import { type AppState, fileAt, fileById, store, type Terminal } from './appState';
import { copyPlace, dropPlace } from './documents';

/** Below these window widths there's one column, and on a phone Files is a drawer (responsive.css). */
const NARROW = 760;
const PHONE = 600;

type Wide = 'small' | 'big';
type Screen = Wide | 'narrow' | 'phone';
const isWide = (s: Screen): s is Wide => s === 'small' || s === 'big';

let desk: Desk = { box: { x: 0, y: 0, w: 1424, h: 810 }, row: 36 };
let screen: Screen = 'small';
/** The layouts as they're saved, and the folder's rows of tabs for each. */
let kept: Partial<Record<Wide, SavedDock>> = {};
let rows: Partial<Record<Wide, Row[]>> = {};

const dock = (): Dock => store.get().dock;

/**
 * Something was brought up to be used: the keyboard goes to what's in front of the pane that has
 * it (`asked`: also when it's on the tabs, where the arrow keys go from one to the next).
 */
const keyboard = createEmitter<boolean>();
export const onKeyboard = keyboard.on;
/** Puts the keyboard back in the pane it was in last. */
export const focusFront = (): void => keyboard.emit(true);

/** The one way a layout changes: with the current file, so nobody sees one without the other. */
function commit(next: Dock, more: Partial<AppState> = {}): void {
  if (next === dock() && Object.keys(more).length === 0) return;
  const current = next.current ? fileById(fileOf(next.current)) : undefined;
  store.set({ ...more, dock: next, activePath: current?.path ?? null });
  persist();
}

/** The same, and the keyboard goes where the change put it. */
function go(next: Dock): void {
  commit(next);
  keyboard.emit(false);
}

/** Where the panes and dividers are, in the room there is. */
export function layoutNow(): Spread {
  return moves.layOut(dock(), desk);
}

/** The drop-down: its height, and its panes and dividers in it. */
export function dropNow(): Spread & { height: number } {
  return { ...moves.layOutDrop(dock(), desk), height: moves.dropBox(dock(), desk).h };
}

/** Where a pane is (undefined: not on screen). */
export function paneNow(pane: PaneId): Placed | undefined {
  return layoutNow().panes.get(pane) ?? dropNow().panes.get(pane);
}

/** Whether panes can be put where one likes: a narrow window has one column. */
export function canArrange(): boolean {
  return isWide(screen);
}

// ---------------------------------------------------------------- files

/** Shows an open file: where it's in front already, or as a tab in the code pane used last. */
export function showFile(id: FileKey): void {
  go(moves.open(dock(), desk, id));
}

export function showChangesOf(id: FileKey): void {
  go(moves.openChanges(dock(), desk, id));
}

/** Every tab of these files goes: they close. */
export function dropFiles(ids: readonly FileKey[]): void {
  dropTabs(allTabs().filter((k) => isFileTab(k) && ids.includes(fileOf(k))));
}

/** Takes tabs away (codeFiles.ts asks about a file before its last one goes). */
export function dropTabs(tabs: readonly TabKey[]): void {
  const open = allTabs();
  commit(moves.close(dock(), desk, tabs));
  for (const k of tabs) if (isTextTab(k) && open.includes(k)) dropPlace(pathOf(k), k);
}

const pathOf = (k: TabKey): string => fileById(fileOf(k))?.path ?? '';

const allTabs = (): TabKey[] => Object.values(dock().panes).flatMap((p) => p.tabs);

/** The files that would have no tab with their text left without these tabs. */
export function filesOnlyIn(tabs: readonly TabKey[]): FileKey[] {
  const left = new Set(allTabs().flatMap((k) => (isTextTab(k) && !tabs.includes(k) ? fileOf(k) : [])));
  return [...new Set(tabs.filter(isTextTab).map(fileOf))].filter((id) => !left.has(id));
}

/** Whether a file's text is in front in a pane that can be seen. */
export function isVisible(path: string): boolean {
  const id = fileAt(path)?.id;
  return moves.seenTabs(dock()).some((k) => isTextTab(k) && fileOf(k) === id);
}

/**
 * Gives a file's tab a pane of its own beside the one it's in (`copy`: a second view of the file
 * goes there instead). Returns the tab that's there now.
 */
export function splitTab(tab: TabKey, side: Side, copy = false): TabKey {
  if (!canArrange()) return tab;
  const next = moves.split(dock(), desk, tab, side, copy);
  if (next.tab !== tab) copyPlace(pathOf(tab), tab, next.tab);
  go(next.dock);
  return next.tab;
}

/** The same file beside itself. */
export function splitCurrent(): void {
  const { current } = dock();
  if (current && isTextTab(current)) splitTab(current, 'right', true);
}

// ---------------------------------------------------------------- panels

/** Brings a tab to the front, and the keyboard with it. */
export function showTab(tab: TabKey): void {
  go(moves.show(dock(), desk, tab));
}

/** Brings a panel to the front and leaves the keyboard where it is. */
export function revealPanel(panel: PanelKey): void {
  const was = dock();
  if (!moves.seenTabs(was).includes(panel)) commit(moves.focus(moves.show(was, desk, panel), was.focus));
}

export function hideTab(tab: TabKey): void {
  go(moves.hide(dock(), desk, tab));
}

/** Shows a panel, or hides it while it can be seen. */
export function togglePanel(panel: PanelKey): void {
  if (moves.seenTabs(dock()).includes(panel)) hideTab(panel);
  else showTab(panel);
}

export function placePanel(tab: TabKey, where: Place): void {
  go(moves.place(dock(), desk, tab, where));
}

// ---------------------------------------------------------------- terminals

export const tabOfTerminal = (id: number): TerminalKey => `:term${id}`;

/** The terminals there are now: one that's gone loses its tab, and one that has none gets it. */
export function setTerminals(terminals: Terminal[]): void {
  const keys = terminals.map((t) => tabOfTerminal(t.id));
  const gone = allTabs().filter((k) => isTerminal(k) && !keys.includes(k));
  const left = gone.length > 0 ? moves.close(dock(), desk, gone) : dock();
  commit(moves.giveTabs(left, desk, keys), { terminals });
}

/** A new terminal, in front with the keyboard: a tab beside `near`, or a pane at that side of it. */
export function addTerminal(terminal: Terminal, near: TerminalKey | undefined, side?: 'right' | 'bottom'): void {
  const next = moves.addTerminal(dock(), desk, tabOfTerminal(terminal.id), near, canArrange() ? side : undefined);
  commit(next, { terminals: [...store.get().terminals, terminal] });
  keyboard.emit(false);
}

export function showTerminals(tab: TerminalKey): void {
  go(moves.showTerminals(dock(), desk, tab));
}

export function hideTerminals(): void {
  go(moves.hideTerminals(dock(), desk));
}

/** The drop-down's height, in pixels. */
export function setDropHeight(px: number): void {
  const percent = Math.round((px / Math.max(1, desk.box.h)) * 1000) / 10;
  const { drop } = dock();
  commit({ ...dock(), drop: { ...drop, height: Math.min(DROP_HEIGHT.most, Math.max(DROP_HEIGHT.least, percent)) } });
}

// ---------------------------------------------------------------- panes

/** Makes the shown file's own tab come to the front, where a panel or its changes lie over it. */
export function showCurrent(): void {
  const { current } = dock();
  if (current && !(isTextTab(current) && moves.seenTabs(dock()).includes(current))) showFile(fileOf(current));
}

/** The keyboard is in this pane now. */
export function focusPane(pane: PaneId): void {
  commit(moves.focus(dock(), pane));
}

export function foldPane(pane: PaneId): void {
  go(moves.fold(dock(), desk, pane));
}

/** Makes a pane fill the window, or brings the rest back. */
export function maximizePane(pane: PaneId = dock().max || dock().focus): void {
  go(moves.maximize(dock(), desk, pane));
}

/** Moves a divider by `by` pixels from where it was in `from`. */
export function moveDivider(from: Dock, divider: Divider, by: number, inDrop = false): void {
  commit(moves.resize(from, desk, divider, by, inDrop));
}

export function evenDivider(divider: Divider, inDrop = false): void {
  commit(moves.even(dock(), desk, divider, inDrop));
}

/** The room there is for the panes changed (the window did, or the app's font size). */
export function setDesk(next: Desk, windowWidth: number): void {
  desk = next;
  const now: Screen = windowWidth <= PHONE ? 'phone' : windowWidth < NARROW ? 'narrow' : next.box.w < BIG ? 'small' : 'big';
  if (now === screen) return;
  keep();
  screen = now;
  restore();
}

// ---------------------------------------------------------------- saving, and putting it back

/** Another folder is being opened: the files closing for it don't change the layout. */
let held = false;

/** Notes the layout as it is. A narrow window's isn't kept: the wide one comes back after it. */
function keep(): void {
  if (held || !isWide(screen)) return;
  kept[screen] = saveLayout(dock());
  rows[screen] = saveRows(dock());
}

const LOCAL = 'milli.layout';
/** The layouts as last saved or read. */
let saved = '';

const persist = debounce(() => {
  keep();
  const terminals = store.get().terminals.map(({ id, session, cwd, name }): SavedTerminal => ({ id, session, cwd, name }));
  const text = JSON.stringify({ v: 1, ...kept, terminals });
  if (held || text === saved) return;
  saved = text;
  saveLocal(text);
  api.patchState({ layout: text }).catch(() => {
    if (saved === text) saved = ''; // sent again with the next change
  });
}, 400);

/** Sends a change still waiting to be saved (the page is going away). */
export function flushDock(): void {
  persist.flush();
}

/** While `on`, files that close leave the layout as it's kept. */
export function holdDock(on: boolean): void {
  persist.flush();
  keep();
  held = on;
}

function saveLocal(text: string): void {
  try {
    localStorage.setItem(LOCAL, text);
  } catch {
    // only so that a reload draws it at once
  }
}

interface Saved {
  layouts: typeof kept;
  /** Undefined: from before they were kept here. */
  terminals?: SavedTerminal[];
}

function read(text: string): Saved {
  try {
    const { v, small, big, terminals } = JSON.parse(text) as { v?: number; terminals?: unknown } & typeof kept;
    if (v !== 1) return { layouts: {} };
    return {
      layouts: { ...(small?.tree ? { small } : {}), ...(big?.tree ? { big } : {}) },
      terminals: Array.isArray(terminals) ? terminals.filter((t) => Number.isInteger((t as SavedTerminal | null)?.id)) : undefined,
    };
  } catch {
    return { layouts: {} };
  }
}

/** The browser's copy, so that the page doesn't show another layout first (the server's wins). */
export function applyLocalDock(): void {
  let text: string | null = null;
  try {
    text = localStorage.getItem(LOCAL);
  } catch {
    // no storage
  }
  if (text) use(text, read(text));
}

/** The layout from the server. Before one was saved, what an older Milli knew is taken over. */
export function applyDock(state: State): void {
  if (state.layout && state.layout === saved) return;
  const now = read(state.layout);
  const old = { ...state, terminal: now.terminals ? undefined : state.terminal };
  if (!state.layout) now.layouts = { small: fromOld(old, store.get().settings.terminal.mode === 'panel') };
  use(now.terminals ? state.layout : '', { ...now, terminals: now.terminals ?? oldTerminals(old) });
}

function use(text: string, { layouts, terminals = [] }: Saved): void {
  saved = text;
  kept = layouts;
  const known = store.get().terminals;
  const title = (session: string): string => known.find((t) => t.session === session)?.title ?? '';
  store.set({
    terminals: terminals.map(({ id, session = '', cwd = '', name = '' }) => ({ id, session, cwd, name, title: title(session) })),
  });
  restore();
}

/** Draws the layout kept for this size of window, with the files that are open. */
function restore(file?: FileKey): void {
  const was = dock();
  const tab = was.panes[was.focus]?.front;
  const current = file ?? (was.current ? fileOf(was.current) : undefined);
  let next = load(was);
  if (current && fileById(current)) next = moves.setCurrent(next, desk, current);
  // The keyboard stays with its panel, if that can still be seen; else it goes to the code.
  const pane = tab && !isFileTab(tab) ? moves.paneOf(next, tab) : undefined;
  commit(moves.focus(next, pane && next.panes[pane].front === tab && moves.isSeen(next, pane) ? pane : next.code));
}

/** With the terminals there are: one made while the other layout was shown gets its tab here too. */
function load(was: Dock): Dock {
  const terminals = store.get().terminals.map((t) => tabOfTerminal(t.id));
  return moves.giveTabs(draw(was, terminals), desk, terminals);
}

function draw(was: Dock, terminals: readonly TerminalKey[]): Dock {
  const now = saveRows(was);
  if (!isWide(screen)) {
    const all: Row = { tabs: now.flatMap((r) => r.tabs.filter(isFileTab)), front: 0 };
    const files = screen === 'narrow' && !was.hidden.includes(':files');
    return loadLayout(oneColumn(was, files), complete([all]), terminals);
  }
  const layout = kept[screen] ?? kept[screen === 'big' ? 'small' : 'big'] ?? DEFAULT_LAYOUT;
  const list = complete(rows[screen] ?? now);
  try {
    return loadLayout(layout, list, terminals);
  } catch {
    return loadLayout(DEFAULT_LAYOUT, list, terminals); // damaged
  }
}

/** The rows, without files closed meanwhile; an open file in none of them goes to the last. */
function complete(list: readonly Row[]): Row[] {
  const open = store.get().files.map((f) => f.id);
  const full = list
    .map(({ tabs, front }) => {
      const left = tabs.filter((k) => !isFileTab(k) || open.includes(fileOf(k)));
      return { tabs: left, front: left.indexOf(tabs[front]) };
    })
    .filter((r) => r.tabs.some(isFileTab));
  const placed = new Set(full.flatMap((r) => r.tabs.filter(isTextTab).map(fileOf)));
  const missing = open.filter((id) => !placed.has(id));
  if (missing.length === 0) return full;
  const last = full.pop() ?? { tabs: [], front: 0 };
  return [...full, { tabs: [...last.tabs, ...missing], front: last.front }];
}

// ---- which pane shows which file, by name

type NamedTab = { file: string; changes?: true } | { panel: string };
interface NamedRow {
  tabs: NamedTab[];
  front: number;
}

/** Which pane shows which file, to be saved with the folder. */
export function savePanes(): string {
  keep();
  const named = (list: Row[] = []): NamedRow[] =>
    complete(list).map(({ tabs, front }) => ({
      tabs: tabs.map((k): NamedTab => {
        if (!isFileTab(k)) return { panel: k };
        const file = pathOf(k);
        return isTextTab(k) ? { file } : { file, changes: true };
      }),
      front,
    }));
  return JSON.stringify({ ...(rows.small ? { small: named(rows.small) } : {}), ...(rows.big ? { big: named(rows.big) } : {}) });
}

/** Puts the open files back where they were in this folder, `active` as the current one. */
export function restorePanes(text: string | undefined, active: string | null): void {
  const row = (r: NamedRow): Row => {
    const keys = r.tabs.map((t): TabKey | null => {
      if ('panel' in t) return t.panel as TabKey;
      const id = fileAt(t.file)?.id;
      return id ? (t.changes ? `${id}^` : id) : null;
    });
    const tabs = keys.filter((k) => k !== null);
    const front = keys[r.front];
    return { tabs, front: front ? tabs.indexOf(front) : -1 };
  };
  rows = {};
  try {
    const all = JSON.parse(text ?? '{}') as Partial<Record<Wide, NamedRow[]>>;
    if (all.small) rows.small = all.small.map(row);
    if (all.big) rows.big = all.big.map(row);
  } catch {
    rows = {}; // damaged: all in one pane
  }
  restore(fileAt(active)?.id);
}
