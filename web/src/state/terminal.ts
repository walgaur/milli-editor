// The terminal's layout: open or not, its size, tabs, splits and which pane has focus.
// Terminals run on the server; this keeps which pane shows which, and saves the layout to
// state.toml so it comes back after a reload (with new shells if Milli restarted).
import * as api from '../api/client';
import type { TerminalLayout, TerminalPane, TerminalTab } from '../api/types';
import { debounce } from '../util/debounce';
import { relPath } from '../util/paths';
import { store as appStore, showToast } from './appState';
import { Store } from './store';

const MAX_TABS = 10;
const MAX_PANES = 4;

/** What runs in a terminal and its folder (not the API's TerminalInfo). */
export interface PaneInfo {
  title: string;
  cwd: string;
}

export interface TerminalState {
  layout: TerminalLayout;
  /** Per terminal: what runs in it and its folder. */
  info: Record<string, PaneInfo>;
  /** Bumped to ask the panel to focus the active pane. */
  focusRequest: number;
}

const DEFAULT_TERMINAL_LAYOUT: TerminalLayout = {
  open: false,
  maximized: false,
  dropdownHeight: 45,
  panelHeight: 260,
  tabs: [],
  active: 0,
};

export const terminalStore = new Store<TerminalState>({
  layout: DEFAULT_TERMINAL_LAYOUT,
  info: {},
  focusRequest: 0,
});

const persist = debounce(() => {
  api.patchState({ terminal: terminalStore.get().layout }).catch(() => {
    // Layout is cosmetic; a failed save is not worth interrupting the user.
  });
}, 400);

/** Sends a pending layout save now (the page is going away). */
export function flushTerminalLayout(): void {
  persist.flush();
}

function setLayout(layout: TerminalLayout): void {
  terminalStore.set({ layout });
  persist();
}

function updateLayout(fn: (l: TerminalLayout) => Partial<TerminalLayout>): void {
  const l = terminalStore.get().layout;
  setLayout({ ...l, ...fn(l) });
}

/** Applies the layout from server state (on load). Nothing is started until it opens. */
export function applyTerminalLayout(l: TerminalLayout | undefined): void {
  const layout = { ...DEFAULT_TERMINAL_LAYOUT, ...(l ?? {}) };
  layout.tabs = (layout.tabs ?? []).filter((t) => t?.root);
  layout.active = Math.min(Math.max(layout.active, 0), Math.max(layout.tabs.length - 1, 0));
  // It reopens where it was; terminals are checked (and restarted) when it's shown.
  terminalStore.set({ layout });
  if (layout.open) void openTerminal(false);
}

// ---------------------------------------------------------------- pane trees

export function leaves(p: TerminalPane): TerminalPane[] {
  if (p.session !== undefined && !p.split) return [p];
  return (p.children ?? []).flatMap(leaves);
}

export function sessionsOf(tab: TerminalTab): string[] {
  return leaves(tab.root)
    .map((p) => p.session ?? '')
    .filter(Boolean);
}

/** Replaces the leaf showing `session` with whatever `fn` returns (null removes it). */
function replaceLeaf(p: TerminalPane, session: string, fn: (leaf: TerminalPane) => TerminalPane | null): TerminalPane | null {
  if (!p.split) return p.session === session ? fn(p) : p;
  const children: TerminalPane[] = [];
  const sizes: number[] = [];
  (p.children ?? []).forEach((c, i) => {
    const next = replaceLeaf(c, session, fn);
    if (next) {
      children.push(next);
      sizes.push(p.sizes?.[i] ?? 1 / (p.children?.length ?? 1));
    }
  });
  if (children.length === 0) return null;
  if (children.length === 1) return children[0];
  const total = sizes.reduce((a, b) => a + b, 0) || 1;
  return { split: p.split, children, sizes: sizes.map((s) => s / total) };
}

/** The split holding `session` directly, and the leaf's index in it. */
function parentOf(p: TerminalPane, session: string): { parent: TerminalPane; index: number } | null {
  for (const [i, c] of (p.children ?? []).entries()) {
    if (!c.split && c.session === session) return { parent: p, index: i };
    const found = parentOf(c, session);
    if (found) return found;
  }
  return null;
}

function tabOf(session: string): number {
  return terminalStore.get().layout.tabs.findIndex((t) => sessionsOf(t).includes(session));
}

export function activeTabOf(l: TerminalLayout = terminalStore.get().layout): TerminalTab | undefined {
  return l.tabs[l.active];
}

/**
 * The folder the shown terminal is in, relative to the open folder ("" is the open folder
 * itself), or null when it's hidden or elsewhere.
 */
export function terminalFolder(): string | null {
  const { layout, info } = terminalStore.get();
  const ws = appStore.get().workspace;
  const tab = activeTabOf(layout);
  if (!layout.open || !tab || !ws) return null;
  const cwd = info[tab.focused]?.cwd;
  if (!cwd) return null;
  return relPath(ws, cwd);
}

// ---------------------------------------------------------------- terminals

/** Updates what runs in a terminal and its folder (also kept in the layout, for restarts). */
export function setInfo(session: string, title: string, cwd: string): void {
  const s = terminalStore.get();
  const old = s.info[session];
  if (old?.title === title && old?.cwd === cwd) return;
  terminalStore.set({ info: { ...s.info, [session]: { title, cwd } } });
  if (cwd && old?.cwd !== cwd) {
    const l = s.layout;
    const tabs = l.tabs.map((t) => {
      const root = replaceLeaf(t.root, session, (leaf) => ({ ...leaf, cwd }));
      return root ? { ...t, root } : t;
    });
    setLayout({ ...l, tabs });
  }
}

/** When this page started each terminal. */
const startedAt = new Map<string, number>();
const startedWithin = (id: string, ms: number): boolean => Date.now() - (startedAt.get(id) ?? 0) < ms;

/** A shell nobody can have ended yet by typing: it ends by itself (a wrong shell setting). */
const ENDS_BY_ITSELF_MS = 1000;
/**
 * Terminals started in place of one that was gone. One that's gone again this soon isn't
 * replaced once more: Milli would start a shell that ends by itself for ever.
 */
const replacements = new Set<string>();
const REPLACED_ONCE_MS = 10_000;

function sayShellEnds(): void {
  showToast('The shell ended as soon as it started (Settings → Terminal).');
}

async function startTerminal(cwd: string): Promise<string | null> {
  try {
    const t = await api.newTerminal(cwd, 100, 30);
    startedAt.set(t.id, Date.now());
    setInfo(t.id, t.title, t.cwd);
    return t.id;
  } catch (err) {
    showToast(`Couldn't open a terminal: ${api.errorMessage(err)}`);
    return null;
  }
}

/** The check against the server's terminals, shared by every caller; null until asked (and again after the terminal is turned off). */
let checking: Promise<boolean> | null = null;

/** Checks once (see check); callers at the same time share it. A failed check is tried again next time. */
function ensureChecked(): Promise<boolean> {
  checking ??= check().then((ok) => {
    if (!ok) checking = null;
    return ok;
  });
  return checking;
}

/**
 * Matches the layout with the terminals running on the server: a pane whose terminal is
 * gone gets a new one in its folder; one running in no pane gets a tab. False when
 * terminals can't be used.
 */
async function check(): Promise<boolean> {
  let list: Awaited<ReturnType<typeof api.getTerminals>>;
  try {
    list = await api.getTerminals();
  } catch (err) {
    showToast(`Couldn't open the terminal: ${api.errorMessage(err)}`);
    return false;
  }
  if (list.disabled) {
    showToast(list.disabled);
    return false;
  }
  const running = new Set(list.terminals.map((t) => t.id));
  const info = { ...terminalStore.get().info };
  for (const t of list.terminals) info[t.id] = { title: t.title, cwd: t.cwd };
  terminalStore.set({ info });

  const l = terminalStore.get().layout;
  const shown = new Set<string>();
  const tabs: TerminalTab[] = [];
  for (const tab of l.tabs) {
    let root: TerminalPane | null = tab.root;
    for (const leaf of leaves(tab.root)) {
      const id = leaf.session ?? '';
      if (id && running.has(id) && !shown.has(id)) {
        shown.add(id);
        continue;
      }
      const ends = replacements.has(id) && startedWithin(id, REPLACED_ONCE_MS);
      if (ends) sayShellEnds();
      const fresh = ends ? null : await startTerminal(leaf.cwd ?? '');
      if (fresh) replacements.add(fresh);
      root = root && replaceLeaf(root, id, (p) => (fresh ? { session: fresh, cwd: p.cwd } : null));
      if (fresh) shown.add(fresh);
    }
    if (root) {
      const ids = leaves(root).map((p) => p.session);
      const focused = ids.includes(tab.focused) ? tab.focused : (ids[0] ?? '');
      tabs.push(tab.name ? { name: tab.name, root, focused } : { root, focused });
    }
  }
  for (const t of list.terminals) {
    if (!shown.has(t.id) && tabs.length < MAX_TABS) tabs.push({ root: { session: t.id, cwd: t.cwd }, focused: t.id });
  }
  setLayout({ ...terminalStore.get().layout, tabs, active: Math.min(l.active, Math.max(tabs.length - 1, 0)) });
  return true;
}

/** Shows the terminal (starting one if there is none); focuses it unless told not to. */
async function openTerminal(focus = true): Promise<void> {
  if (!(await ensureChecked())) {
    updateLayout(() => ({ open: false }));
    return;
  }
  if (terminalStore.get().layout.tabs.length === 0) {
    await addTab('', focus);
    return;
  }
  updateLayout(() => ({ open: true }));
  if (focus) requestFocus();
}

export function hideTerminal(): void {
  updateLayout(() => ({ open: false }));
}

/** Ctrl+`: shows and focuses the terminal; when it already has focus, hides it. */
export function toggleTerminal(): void {
  const l = terminalStore.get().layout;
  if (l.open && terminalHasFocus()) hideTerminal();
  else void openTerminal(true);
}

/**
 * The top bar's button and the command bar: hides the terminal when it shows, shows it
 * otherwise. (Clicking moves focus away from the terminal, so Ctrl+`'s rule wouldn't fit.)
 */
export function showOrHideTerminal(): void {
  if (terminalStore.get().layout.open) hideTerminal();
  else void openTerminal(true);
}

let terminalRoot: HTMLElement | null = null;

/** The panel registers its element (to tell whether the terminal has focus). */
export function setTerminalRoot(el: HTMLElement): void {
  terminalRoot = el;
}

export function terminalHasFocus(): boolean {
  return !!terminalRoot && terminalRoot.contains(document.activeElement);
}

/**
 * Whether a key goes to the shell: it comes from a terminal itself (xterm), not from the
 * panel's own boxes (find, a tab being renamed), where Milli's shortcuts work as anywhere.
 */
export function isInTerminal(target: EventTarget | null): boolean {
  return !!terminalRoot && target instanceof Element && terminalRoot.contains(target) && !!target.closest('.xterm');
}

function requestFocus(): void {
  terminalStore.set({ focusRequest: terminalStore.get().focusRequest + 1 });
}

/** A new tab with one terminal, in `cwd` (absolute, or relative to the open folder; "" = the open folder). */
export async function newTab(cwd = '', focus = true): Promise<void> {
  if (!(await ensureChecked())) {
    updateLayout(() => ({ open: false }));
    return;
  }
  await addTab(cwd, focus);
}

/** Starts a terminal in a new tab (the server's terminals have been checked). */
async function addTab(cwd: string, focus: boolean): Promise<void> {
  if (terminalStore.get().layout.tabs.length >= MAX_TABS) {
    showToast(`At most ${MAX_TABS} terminal tabs.`);
    return;
  }
  const id = await startTerminal(cwd);
  if (!id) return;
  updateLayout((l) => {
    const tabs = [...l.tabs, { root: { session: id, cwd: terminalStore.get().info[id]?.cwd }, focused: id }];
    return { tabs, active: tabs.length - 1, open: true };
  });
  if (focus) requestFocus();
}

/** Splits the focused pane of the active tab: "row" puts the new one beside it, "column" below. */
export async function splitPane(direction: 'row' | 'column'): Promise<void> {
  const l = terminalStore.get().layout;
  const tab = activeTabOf(l);
  if (!tab || !l.open) {
    await openTerminal(true);
    return;
  }
  if (leaves(tab.root).length >= MAX_PANES) {
    showToast(`At most ${MAX_PANES} terminals in a tab.`);
    return;
  }
  const target = tab.focused || sessionsOf(tab)[0];
  const cwd = terminalStore.get().info[target]?.cwd ?? '';
  const id = await startTerminal(cwd);
  if (!id) return;
  // The layout may have changed meanwhile (folders are saved as they change): find the tab again.
  const now = terminalStore.get().layout;
  const index = tabOf(target);
  if (index < 0) {
    api.closeTerminal(id).catch(() => {});
    return;
  }
  const current = now.tabs[index];
  const leaf: TerminalPane = { session: id, cwd };
  let root: TerminalPane;
  const found = parentOf(current.root, target);
  if (found && found.parent.split === direction) {
    // Same direction: a sibling, sharing the target's space.
    root = mapSplit(current.root, found.parent, (p) => {
      const children = [...(p.children ?? [])];
      const sizes = [...(p.sizes ?? children.map(() => 1 / children.length))];
      const half = sizes[found.index] / 2;
      children.splice(found.index + 1, 0, leaf);
      sizes.splice(found.index, 1, half, half);
      return { ...p, children, sizes };
    });
  } else {
    root = replaceLeaf(current.root, target, (p) => ({ split: direction, sizes: [0.5, 0.5], children: [p, leaf] })) ?? leaf;
  }
  const tabs = [...now.tabs];
  tabs[index] = { ...tabs[index], root, focused: id }; // keeps its name
  setLayout({ ...now, tabs, active: index });
  requestFocus();
}

function mapSplit(p: TerminalPane, target: TerminalPane, fn: (p: TerminalPane) => TerminalPane): TerminalPane {
  if (p === target) return fn(p);
  if (!p.split) return p;
  return { ...p, children: (p.children ?? []).map((c) => mapSplit(c, target, fn)) };
}

/** Closes a pane (and ends its terminal unless it already ended). */
export function closePane(session: string, end = true): void {
  if (end) api.closeTerminal(session).catch(() => {});
  const l = terminalStore.get().layout;
  const index = tabOf(session);
  if (index < 0) return;
  const tabs = [...l.tabs];
  const root = replaceLeaf(tabs[index].root, session, () => null);
  if (root) {
    const ids = sessionsOf({ root, focused: '' });
    tabs[index] = { ...tabs[index], root, focused: ids.includes(tabs[index].focused) ? tabs[index].focused : (ids[0] ?? '') };
  } else {
    tabs.splice(index, 1);
  }
  const info = { ...terminalStore.get().info };
  delete info[session];
  terminalStore.set({ info });
  // A tab before the active one went: the active one moved left.
  const active = Math.min(index < l.active ? l.active - 1 : l.active, Math.max(tabs.length - 1, 0));
  // The last one closed: the terminal hides (as when its shell exits).
  setLayout({ ...l, tabs, active, open: tabs.length > 0 && l.open, maximized: tabs.length > 0 && l.maximized });
  if (tabs.length > 0) requestFocus();
}

/** Closes a tab and ends its terminals. */
export function closeTab(index: number): void {
  const tab = terminalStore.get().layout.tabs[index];
  if (!tab) return;
  for (const id of sessionsOf(tab)) closePane(id);
}

/** The longest tab name (the server keeps the same limit). */
export const MAX_TAB_NAME = 40;

/** Names a tab; an empty name goes back to naming it after what runs in it. */
export function renameTab(index: number, name: string): void {
  const clean = [...name.replace(/\p{Cc}/gu, '').trim()].slice(0, MAX_TAB_NAME).join('').trim();
  updateLayout((l) => ({
    tabs: l.tabs.map((t, i) => {
      if (i !== index) return t;
      const { name: _old, ...rest } = t;
      return clean ? { ...rest, name: clean } : rest;
    }),
  }));
}

export function setActiveTab(index: number): void {
  updateLayout((l) => ({ active: Math.min(Math.max(index, 0), Math.max(l.tabs.length - 1, 0)) }));
  requestFocus();
}

/** Remembers the pane that has focus (in its tab). */
export function focusPane(session: string): void {
  const l = terminalStore.get().layout;
  const index = tabOf(session);
  if (index < 0 || (l.tabs[index].focused === session && l.active === index)) return;
  const tabs = [...l.tabs];
  tabs[index] = { ...tabs[index], focused: session };
  setLayout({ ...l, tabs, active: index });
}

/**
 * Sets the sizes of a split in the active tab, found by its path from the tab's root (the
 * child index at each level): split objects are replaced whenever a shell changes folder,
 * so the panel can't hold on to one.
 */
export function setSplitSizes(path: number[], sizes: number[]): void {
  const l = terminalStore.get().layout;
  const tab = activeTabOf(l);
  if (!tab) return;
  const at = (p: TerminalPane, depth: number): TerminalPane => {
    if (!p.split) return p;
    if (depth === path.length) return p.children?.length === sizes.length ? { ...p, sizes } : p;
    return { ...p, children: (p.children ?? []).map((c, i) => (i === path[depth] ? at(c, depth + 1) : c)) };
  };
  const tabs = [...l.tabs];
  tabs[l.active] = { ...tab, root: at(tab.root, 0) };
  setLayout({ ...l, tabs });
}

export function toggleMaximize(): void {
  updateLayout((l) => ({ maximized: !l.maximized }));
  requestFocus();
}

export function setDropdownHeight(percent: number): void {
  updateLayout(() => ({ dropdownHeight: Math.round(Math.min(95, Math.max(10, percent))) }));
}

export function setPanelHeight(px: number): void {
  updateLayout(() => ({ panelHeight: Math.round(Math.max(80, px)) }));
}

/** The shell ended: its pane closes. */
export function terminalEnded(session: string): void {
  if (startedWithin(session, ENDS_BY_ITSELF_MS)) sayShellEnds();
  closePane(session, false);
}

/** How long a lost terminal waits for Milli to answer again (tries × wait). */
const LOST_TRIES = 40;
const LOST_WAIT_MS = 1500;
let relinking: Promise<void> | null = null;

/**
 * A terminal's connection is gone without its shell having exited: Milli stopped (it
 * restarts by itself as a new version after an upgrade) and its terminals with it. Once
 * Milli answers again, panes whose terminal is gone get a new one in their folder (check).
 */
export function terminalLost(): void {
  if (relinking) return; // every lost pane is handled by the one check
  relinking = (async () => {
    for (let i = 0; i < LOST_TRIES; i++) {
      try {
        await api.getTerminals();
        break;
      } catch {
        await new Promise((r) => setTimeout(r, LOST_WAIT_MS));
      }
    }
    checking = null;
    await ensureChecked();
  })().finally(() => {
    relinking = null;
  });
}

// Turned off in Settings: the server ends every terminal; the tabs go at once (panes of
// tabs not shown wouldn't hear of it), and it's checked again when turned back on.
appStore.select(
  (s) => s.settings.terminal.enabled,
  (on, was) => {
    if (on || was === undefined) return;
    checking = null;
    terminalStore.set({ info: {} });
    updateLayout(() => ({ tabs: [], active: 0, open: false, maximized: false }));
  },
);
