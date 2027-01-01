// Every change to a layout. Each takes a layout and the room there is, and returns a new one
// (the old one is never changed), put in order by tidy(). Nothing here touches the page.
import {
  blockOf,
  type Divider,
  FILES_WIDTH,
  type FileKey,
  type Found,
  find,
  findPane,
  GAP,
  isSplit,
  type Kind,
  type Kinds,
  least,
  leaves,
  type Node,
  type PaneId,
  type PanelKey,
  panesIn,
  type Rect,
  type Split,
  type Spread,
  shapeOf,
  spread,
  type TabKey,
  type TerminalKey,
} from './layout';
import { PANELS, type PanelId } from './panels';

export type Side = 'left' | 'right' | 'top' | 'bottom';
/** Where a panel can be sent. drop: the drop-down, for terminals. */
export type Place = 'left' | 'right' | 'bottom' | 'float' | 'drop';

export interface Pane {
  tabs: TabKey[];
  /** The tab in front ('' when none is shown). */
  front: TabKey | '';
  /** It holds code: files open in the one used last. */
  code: boolean;
}

export interface FloatingPane extends Rect {
  pane: PaneId;
  /** Where it goes when it's put back. */
  home: Place;
  /** The room there was when it was put there: in another one it keeps its place in proportion (windows.ts). */
  of: { w: number; h: number };
}

/** What to put back when the board leaves. */
export type Undo =
  /** The panels that were at the right went under the code, into the pane `into`. */
  | { tree: Node; shape: string; into: PaneId; home: { pane: PaneId; tabs: TabKey[]; front: TabKey | '' }[] }
  /** The column of this pane was made wider. */
  | { widened: PaneId; size: number };

export interface Dock {
  panes: Record<PaneId, Pane>;
  tree: Node;
  /** The drop-down: a tree of its own, laid out in its box. height: in percent of the panes' area, unless it's full. */
  drop: { tree: Node | null; open: boolean; height: number; full: boolean };
  /** Where a terminal goes when there's no other. */
  terminals: Place;
  /** The last one is on top. */
  floating: FloatingPane[];
  /**
   * Tabs that are hidden. They keep their place in their pane, and a pane with only hidden ones
   * keeps its place in the tree, but takes no room: showing one again puts it where it was.
   */
  hidden: TabKey[];
  /** The pane with the keyboard. */
  focus: PaneId;
  /** The code pane used last. */
  code: PaneId;
  /** The file's tab that was in front there last: Run runs it, also while a panel is in front of it. */
  current: TabKey | '';
  /** The one that fills the window for now. */
  max: PaneId | '';
  undo: Undo | null;
}

/** The room there is: the panes' area, and how high a row of tabs is. */
export interface Desk {
  box: Rect;
  row: number;
}

/** How high the drop-down is at first, and can be (percent). */
export const DROP_HEIGHT = { usual: 45, least: 10, most: 95 };

/** From this width on there's room for the board beside the panels. */
export const BIG = 1700;

// ---------------------------------------------------------------- what a tab is

export const isFileTab = (k: TabKey | ''): boolean => k !== '' && k[0] !== ':';
/** A view of a file's text (not its changes). */
export const isTextTab = (k: TabKey | ''): boolean => isFileTab(k) && !k.endsWith('^');
/** The file a tab belongs to: "f7~2" → "f7". */
export const fileOf = (k: TabKey): FileKey => k.replace(/[~^].*$/, '') as FileKey;
export const isTerminal = (k: TabKey | ''): k is TerminalKey => k.startsWith(':term');
export const isLarge = (k: TabKey): boolean => isFileTab(k) || k === ':board';
const panelOf = (k: TabKey): PanelId | null => (k.slice(1) in PANELS ? (k.slice(1) as PanelId) : null);
/** The panel that holds it until it gets a place of its own (null: it's no part of another). */
export const holderOf = (k: TabKey | ''): PanelKey | null => {
  const panel = k === '' ? null : panelOf(k);
  const facts = panel && PANELS[panel];
  return facts && 'partOf' in facts ? `:${facts.partOf}` : null;
};
const usualPlace = (d: Dock, k: TabKey): Place => {
  const id = panelOf(k);
  return id ? PANELS[id].usual : d.terminals;
};

// ---------------------------------------------------------------- what is where

/** A pane's tabs that are shown. */
export function shownTabs(d: Dock, pane: PaneId): TabKey[] {
  return (d.panes[pane]?.tabs ?? []).filter((k) => !d.hidden.includes(k));
}

export function paneOf(d: Dock, tab: TabKey): PaneId | undefined {
  return (Object.keys(d.panes) as PaneId[]).find((p) => d.panes[p].tabs.includes(tab));
}

export function kindsOf(d: Dock): Kinds {
  const kinds = new Map<PaneId, Kind>();
  for (const id of Object.keys(d.panes) as PaneId[]) {
    const tabs = shownTabs(d, id);
    if (d.panes[id].code) kinds.set(id, 'code');
    else if (tabs.length === 0) kinds.set(id, 'gone');
    else if (tabs.includes(':board')) kinds.set(id, 'board');
    else kinds.set(id, tabs.every((k) => k === ':files') ? 'files' : 'panel');
  }
  return kinds;
}

/** Where the panes are on screen, without the floating ones and the drop-down. */
export function layOut(d: Dock, desk: Desk): Spread {
  if (!d.max || isFloating(d, d.max)) return spread(d.tree, desk.box, kindsOf(d), desk.row);
  return { panes: new Map([[d.max, { ...desk.box, folded: '', foldable: false }]]), dividers: [], boxes: new Map() };
}

/** The drop-down's box, in the panes' area. */
export function dropBox(d: Dock, { box }: Desk): Rect {
  return d.drop.full ? box : { ...box, h: Math.round((box.h * d.drop.height) / 100) };
}

/** Where the drop-down's panes are (also while it's closed: that's how it slides in and out). */
export function layOutDrop(d: Dock, desk: Desk): Spread {
  return spread(d.drop.tree, dropBox(d, desk), kindsOf(d), desk.row);
}

export const inDrop = (d: Dock, pane: PaneId): boolean => findPane(d.drop.tree, pane) !== null;

const isFloating = (d: Dock, pane: PaneId): boolean => d.floating.some((f) => f.pane === pane);

/** What a pane's tree hangs on: the dock itself, or the drop-down (null: it floats). */
export function rootOf(d: Dock, pane: PaneId): { tree: Node | null } | null {
  if (findPane(d.tree, pane)) return d as { tree: Node };
  return inDrop(d, pane) ? d.drop : null;
}

/** Folded or not shown at all. */
function isShut(d: Dock, pane: PaneId): boolean {
  if (kindsOf(d).get(pane) === 'gone') return true;
  const leaf = leaves(d.tree)
    .concat(leaves(d.drop.tree))
    .find((l) => l.pane === pane);
  return leaf?.folded === true || (inDrop(d, pane) && !d.drop.open);
}

/** Whether a pane can be seen: not folded, hidden, or behind the one that fills the window. */
export function isSeen(d: Dock, pane: PaneId): boolean {
  if (!d.panes[pane] || isShut(d, pane)) return false;
  return !d.max || d.max === pane || isFloating(d, pane) || inDrop(d, pane);
}

/** The tabs in front in the panes that can be seen. */
export function seenTabs(d: Dock): TabKey[] {
  return (Object.keys(d.panes) as PaneId[]).flatMap((p) => (isSeen(d, p) && d.panes[p].front ? [d.panes[p].front as TabKey] : []));
}

const codePanes = (d: Dock): PaneId[] => panesIn(d.tree).filter((p) => d.panes[p]?.code);

/** Where a pane is, told from the code: beside or under the part of the tree that holds all code. */
export function placeOf(d: Dock, pane: PaneId): Place | 'top' | 'code' {
  if (isFloating(d, pane)) return 'float';
  if (inDrop(d, pane)) return 'drop';
  if (d.panes[pane]?.code) return 'code';
  const code = codePanes(d);
  const inside = panesIn(blockOf(d.tree, code).node).includes(pane);
  // Between code panes: told from the first of them.
  const { node } = blockOf(d.tree, [...(inside ? code.slice(0, 1) : code), pane]);
  if (!isSplit(node)) return 'code';
  const at = (p: PaneId): number => node.kids.findIndex((k) => panesIn(k).includes(p));
  const after = at(pane) > at(code[0]);
  return node.dir === 'row' ? (after ? 'right' : 'left') : after ? 'bottom' : 'top';
}

/** The place a panel can be seen at, of those it can be sent to ('': none, or among the code). */
export function shownAt(d: Dock, tab: TabKey): Place | '' {
  const pane = paneOf(d, tab);
  if (!pane || d.hidden.includes(tab) || (inDrop(d, pane) && !d.drop.open)) return '';
  const at = placeOf(d, pane);
  return at === 'code' || at === 'top' ? '' : at;
}

/** Where a tab of this pane goes when it's put back from a window. */
export function homeOf(d: Dock, pane: PaneId, tab: TabKey): Place {
  const window = d.floating.find((f) => f.pane === pane);
  if (window) return window.home;
  const at = placeOf(d, pane);
  return at === 'code' || at === 'top' ? usualPlace(d, tab) : at;
}

// ---------------------------------------------------------------- changing it

/** A change being made: the copy it's made on, and what was on screen before. */
export interface Change {
  d: Dock;
  desk: Desk;
  boxes: Map<Node, Rect>;
  panes: Spread['panes'];
}

/** Makes a change on a copy. Every size is first set to what's on screen (folded ones keep theirs). */
export function change(from: Dock, desk: Desk, make: (c: Change) => void): Dock {
  const d = structuredClone(from);
  const kinds = kindsOf(d);
  const main = spread(d.tree, desk.box, kinds, desk.row);
  const drop = layOutDrop(d, desk);
  const boxes = new Map([...main.boxes, ...drop.boxes]);
  const settle = (n: Node | null): void => {
    if (!n || !isSplit(n)) return;
    for (const kid of n.kids) {
      const box = boxes.get(kid);
      const gone = panesIn(kid).every((p) => kinds.get(p) === 'gone');
      if (box && !gone && (isSplit(kid) || !kid.folded)) kid.size = n.dir === 'row' ? box.w : box.h;
      settle(kid);
    }
  };
  settle(d.tree);
  settle(d.drop.tree);
  make({ d, desk, boxes, panes: new Map([...main.panes, ...drop.panes]) });
  return tidy(d);
}

export const clamp = (v: number, min: number, max: number): number => Math.max(min, Math.min(Math.max(min, max), v));

/** A new pane. Its name is used by no other, and by none that may come back (undo). */
export function newPane(d: Dock, tabs: TabKey[], front: TabKey | '' = tabs[0] ?? ''): PaneId {
  const back = d.undo && 'home' in d.undo ? d.undo.home.map((x) => x.pane) : [];
  const used = [...(Object.keys(d.panes) as PaneId[]), ...back].map((p) => Number(p.slice(1)));
  const id: PaneId = `g${Math.max(0, ...used) + 1}`;
  d.panes[id] = { tabs, front, code: tabs.some(isFileTab) };
  return id;
}

/** Takes a pane out of a tree, and closes up what it leaves. */
export function prune(n: Node, pane: PaneId): Node | null {
  if (!isSplit(n)) return n.pane === pane ? null : n;
  const kids = n.kids.map((k) => prune(k, pane)).filter((k) => k !== null);
  if (kids.length === 0) return null;
  if (kids.length === 1) {
    const [only] = kids;
    only.size = n.size;
    if (!isSplit(only)) delete only.folded;
    return only;
  }
  // A split in a split of the same direction is one split.
  n.kids = kids.flatMap((k) => {
    if (!isSplit(k) || k.dir !== n.dir) return [k];
    const whole = k.kids.reduce((a, x) => a + x.size, 0) || 1;
    for (const x of k.kids) x.size = (x.size * k.size) / whole;
    return k.kids;
  });
  return n;
}

/** Puts a pane beside a part of the tree, taking `px` from it. */
export function beside(c: Change, root: { tree: Node | null }, hit: Found, side: Side, pane: PaneId, px: number): void {
  const dir = side === 'left' || side === 'right' ? 'row' : 'col';
  const after = side === 'right' || side === 'bottom';
  const kid: Node = { pane, size: px };
  const { node, parent, at } = hit;
  if (parent?.dir === dir) {
    node.size = Math.max(60, node.size - px);
    parent.kids.splice(after ? at + 1 : at, 0, kid);
    return;
  }
  const box = c.boxes.get(node);
  const length = box ? (dir === 'row' ? box.w : box.h) : node.size;
  const split: Split = { dir, size: node.size, kids: [] };
  node.size = Math.max(60, length - px);
  split.kids = after ? [node, kid] : [kid, node];
  if (parent) parent.kids[at] = split;
  else root.tree = split;
}

/** Puts a pane along a whole side of the window. */
export function along(d: Dock, side: Side, pane: PaneId, px: number): void {
  const dir = side === 'left' || side === 'right' ? 'row' : 'col';
  const after = side === 'right' || side === 'bottom';
  const kid: Node = { pane, size: px };
  if (isSplit(d.tree) && d.tree.dir === dir) d.tree.kids.splice(after ? d.tree.kids.length : 0, 0, kid);
  else d.tree = { dir, size: 1, kids: after ? [{ ...d.tree, size: 1000 }, kid] : [kid, { ...d.tree, size: 1000 }] };
}

/** A panel's own column: along the window's side, but inside of Files. */
function column(d: Dock, side: 'left' | 'right', pane: PaneId, px: number): void {
  const { tree } = d;
  const end = isSplit(tree) && tree.dir === 'row' ? tree.kids[side === 'right' ? tree.kids.length - 1 : 0] : null;
  const files = end && !isSplit(end) && d.panes[end.pane]?.tabs.every((k) => k === ':files');
  if (files && isSplit(tree)) tree.kids.splice(side === 'right' ? tree.kids.length - 1 : 1, 0, { pane, size: px });
  else along(d, side, pane, px);
}

/** Takes a tab out of its pane. The next one comes to the front, or the last if there's none. */
export function take(d: Dock, tab: TabKey): PaneId | undefined {
  const id = paneOf(d, tab);
  if (!id) return undefined;
  const pane = d.panes[id];
  if (pane.front === tab) pane.front = neighbour(d, id, tab);
  pane.tabs = pane.tabs.filter((k) => k !== tab);
  d.hidden = d.hidden.filter((k) => k !== tab);
  return id;
}

function neighbour(d: Dock, pane: PaneId, tab: TabKey): TabKey | '' {
  const shown = d.panes[pane].tabs.filter((k) => k === tab || !d.hidden.includes(k));
  // From a file's changes one goes back to the file.
  const own = isFileTab(tab) && !isTextTab(tab) && shown.find((k) => isTextTab(k) && fileOf(k) === fileOf(tab));
  if (own) return own;
  const at = shown.indexOf(tab);
  return shown[at + 1] ?? shown[at - 1] ?? '';
}

/** Puts a tab into a pane, in front, and the keyboard with it. */
function put(c: Change, pane: PaneId, tab: TabKey, at?: number): void {
  wake(c, pane);
  const { tabs } = c.d.panes[pane];
  tabs.splice(at ?? tabs.length, 0, tab);
  front(c.d, pane, tab);
}

export function front(d: Dock, pane: PaneId, tab: TabKey): void {
  d.hidden = d.hidden.filter((k) => k !== tab);
  d.panes[pane].front = tab;
  d.focus = pane;
  if (inDrop(d, pane)) d.drop.open = true;
  else if (d.max && d.max !== pane && !isFloating(d, pane)) d.max = '';
  raise(d, pane);
}

/** A window comes over the others. */
function raise(d: Dock, pane: PaneId): void {
  const window = d.floating.find((f) => f.pane === pane);
  if (window) d.floating = [...d.floating.filter((f) => f !== window), window];
}

/**
 * Puts tabs into a pane, at a place among those shown (as the last ones without it), with `top`
 * in front. One view of a file is enough there: it's the one that comes.
 */
export function join(c: Change, pane: PaneId, tabs: readonly TabKey[], top: TabKey, at?: number): void {
  const { d } = c;
  wake(c, pane);
  for (const k of tabs) take(d, k);
  const before = at === undefined ? undefined : shownTabs(d, pane)[at];
  const same = (k: TabKey): boolean => isTextTab(k) && tabs.some((t) => isTextTab(t) && fileOf(t) === fileOf(k));
  const there = d.panes[pane].tabs.filter((k) => !same(k) || k === before);
  there.splice(before ? there.indexOf(before) : there.length, 0, ...tabs);
  d.panes[pane].tabs = there.filter((k) => tabs.includes(k) || !same(k));
  front(d, pane, top);
}

/**
 * A folded pane, or one whose tabs were all hidden, opens at the size it had. When nothing
 * beside it stretches, the others shrink in proportion.
 */
function wake(c: Change, pane: PaneId): void {
  const { d } = c;
  const root = rootOf(d, pane);
  const hit = root && findPane(root.tree, pane);
  if (!hit || isSplit(hit.node)) return;
  const kinds = kindsOf(d);
  const was = hit.node.folded ? c.desk.row : kinds.get(pane) === 'gone' ? 0 : null;
  if (was === null) return;
  delete hit.node.folded;
  if (!hit.parent) return;
  const rest = hit.parent.kids.filter(
    (k) => k !== hit.node && (isSplit(k) || !k.folded) && !panesIn(k).every((p) => kinds.get(p) === 'gone'),
  );
  if (rest.some((k) => panesIn(k).some((p) => kinds.get(p) === 'code' || kinds.get(p) === 'board'))) return;
  const whole = rest.reduce((a, k) => a + k.size, 0) || 1;
  const by = hit.node.size - was;
  for (const k of rest) k.size = Math.max(60, k.size - (by * k.size) / whole);
}

/**
 * Puts a layout in order, which every change ends with. After it:
 * every tab is in one pane, and every pane in one place (the tree, the drop-down or floating);
 * none is empty, except a last one for code; there's always one for code in the tree, and always
 * something open; the keyboard is in a pane that can be seen; and while a file is open, one is
 * the current one.
 */
export function tidy(d: Dock): Dock {
  const ids = (): PaneId[] => Object.keys(d.panes) as PaneId[];
  const remove = (id: PaneId): void => {
    delete d.panes[id];
    d.floating = d.floating.filter((f) => f.pane !== id);
    d.tree = prune(d.tree, id) ?? { pane: id, size: 1 }; // (an empty tree gets a code pane below)
    d.drop.tree = d.drop.tree && prune(d.drop.tree, id);
  };
  const all = new Set(ids().flatMap((id) => d.panes[id].tabs));
  d.hidden = d.hidden.filter((k) => all.has(k));
  const docked = new Set(panesIn(d.tree));
  for (const id of ids()) if (shownTabs(d, id).length > 0) d.panes[id].code = d.panes[id].tabs.some(isFileTab);
  for (const id of ids()) {
    const pane = d.panes[id];
    const shown = shownTabs(d, id);
    if (shown.length > 0) {
      if (pane.front === '' || !shown.includes(pane.front)) pane.front = shown[0];
      continue;
    }
    pane.front = '';
    const last = pane.code && docked.has(id) && !ids().some((p) => p !== id && docked.has(p) && d.panes[p].code);
    pane.code = last;
    if (!last && pane.tabs.length === 0) remove(id);
  }
  if (codePanes(d).length === 0) {
    const empty = newPane(d, []);
    d.panes[empty].code = true;
    if (panesIn(d.tree).every((p) => !d.panes[p])) d.tree = { pane: empty, size: 1 };
    else column(d, 'left', empty, 700);
  }

  // Something in every split stays open.
  const air = (n: Node | null): void => {
    if (!n || !isSplit(n)) return;
    const seen = n.kids.filter((k) => panesIn(k).some((p) => kindsOf(d).get(p) !== 'gone'));
    if (seen.length > 0 && seen.every((k) => !isSplit(k) && k.folded)) {
      const first = seen.find((k) => !isSplit(k) && kindsOf(d).get(k.pane) !== 'files') ?? seen[0];
      if (!isSplit(first)) delete first.folded;
    }
    for (const k of n.kids) air(k);
  };
  air(d.tree);
  air(d.drop.tree);
  if (!d.drop.tree) Object.assign(d.drop, { open: false, full: false });

  if (!d.panes[d.code]?.code) d.code = ids().find((p) => d.panes[p].code && d.panes[p].tabs.length > 0) ?? codePanes(d)[0];
  if (d.max && (!d.panes[d.max] || isShut(d, d.max))) d.max = '';
  // The keyboard is always in a pane you can see.
  if (!isSeen(d, d.focus)) {
    const next = [d.max, d.code, ...ids()].find((p) => p !== '' && isSeen(d, p));
    if (next) d.focus = next;
  }
  const inFocus = d.panes[d.focus];
  if (inFocus.code && (inFocus.front === '' || isFileTab(inFocus.front))) d.code = d.focus;

  const code = d.panes[d.code];
  if (isFileTab(code.front)) d.current = code.front;
  else if (!d.current || !all.has(d.current)) {
    d.current = code.tabs.find(isFileTab) ?? ids().flatMap((p) => d.panes[p].tabs.filter(isFileTab))[0] ?? '';
  }
  return d;
}

// ---------------------------------------------------------------- opening, showing, hiding

/** Another view of a file needs a name of its own: "f7", or "f7~2" when that's taken. */
export function newView(d: Dock, file: FileKey): TabKey {
  if (!paneOf(d, file)) return file;
  for (let n = 2; ; n++) if (!paneOf(d, `${file}~${n}`)) return `${file}~${n}`;
}

/**
 * Shows a file: its tab in the code pane used last comes to the front; else the pane that shows
 * it already gets the keyboard; else it gets a tab in the code pane used last.
 */
export function open(from: Dock, desk: Desk, file: FileKey): Dock {
  return change(from, desk, (c) => {
    const { d } = c;
    const view = (k: TabKey | ''): boolean => k !== '' && isTextTab(k) && fileOf(k) === file;
    const ids = Object.keys(d.panes) as PaneId[];
    const pane = d.panes[d.code].tabs.some(view) ? d.code : ids.find((p) => view(d.panes[p].front));
    if (!pane) {
      put(c, d.code, newView(d, file), afterFiles(d, d.code));
      return;
    }
    wake(c, pane);
    const { tabs, front: now } = d.panes[pane];
    front(d, pane, view(now) ? (now as TabKey) : (tabs.find(view) as TabKey));
  });
}

/** Shows a file's changes: in the tab they have, or in a new one right after the file's. */
export function openChanges(from: Dock, desk: Desk, file: FileKey): Dock {
  const tab: TabKey = `${file}^`;
  if (paneOf(from, tab)) return show(from, desk, tab);
  const next = open(from, desk, file);
  return change(next, desk, (c) => {
    const at = c.d.panes[c.d.focus].tabs.indexOf(c.d.panes[c.d.focus].front as TabKey);
    put(c, c.d.focus, tab, at + 1);
  });
}

/** Makes a file the current one, without bringing it in front of a panel that lies over it. */
export function setCurrent(from: Dock, desk: Desk, file: FileKey): Dock {
  if (from.current && fileOf(from.current) === file) return from;
  const pane = from.panes[from.code];
  const tab = pane.tabs.find((k) => isTextTab(k) && fileOf(k) === file);
  return tab && !isFileTab(pane.front) ? { ...from, current: tab } : open(from, desk, file);
}

/** Where a new file's tab goes in a pane: after its other files, before the panels that follow them. */
function afterFiles(d: Dock, pane: PaneId): number {
  const { tabs } = d.panes[pane];
  return tabs.length - [...tabs].reverse().findIndex(isFileTab);
}

/** Brings a tab to the front: where it is, or where it was hidden; a panel without a place gets its usual one. */
export function show(from: Dock, desk: Desk, tab: TabKey): Dock {
  const pane = paneOf(from, tab);
  if (!pane) return isFileTab(tab) ? from : place(from, desk, tab, usualPlace(from, tab));
  return change(from, desk, (c) => {
    wake(c, pane);
    front(c.d, pane, tab);
  });
}

/**
 * Hides a panel: it keeps its place. The panels that made room for the board come back with it.
 * Output goes back into Input, a result into Tests.
 */
export function hide(from: Dock, desk: Desk, tab: TabKey): Dock {
  return change(from, desk, (c) => {
    const { d } = c;
    const pane = paneOf(d, tab);
    if (!pane || d.hidden.includes(tab)) return;
    if (holderOf(tab)) {
      take(d, tab);
      return;
    }
    if (tab === ':board' && d.undo) {
      leaveBoard(c);
      return;
    }
    if (d.panes[pane].front === tab) d.panes[pane].front = neighbour(d, pane, tab);
    d.hidden.push(tab);
  });
}

/** Closes tabs for good (files and terminals). */
export function close(from: Dock, desk: Desk, tabs: readonly TabKey[]): Dock {
  return change(from, desk, ({ d }) => {
    for (const tab of tabs) {
      if (isTerminal(tab)) keepPlace(d, tab);
      const pane = take(d, tab);
      // From one side of the split drop-down the keyboard goes to another.
      if (pane !== d.focus || d.panes[pane].tabs.length > 0 || !inDrop(d, pane)) continue;
      d.focus = panesIn(d.drop.tree).find((p) => d.panes[p].tabs.length > 0) ?? d.focus;
    }
  });
}

/** Puts the keyboard in a pane. */
export function focus(from: Dock, pane: PaneId): Dock {
  if (from.focus === pane || !isSeen(from, pane)) return from;
  const d = structuredClone(from);
  d.focus = pane;
  raise(d, pane);
  return tidy(d);
}

/** Puts the keyboard in the next open pane, or the one before: the tree's, the drop-down's, then the windows. */
export function focusNext(from: Dock, desk: Desk, by: 1 | -1): Dock {
  return change(from, desk, ({ d }) => {
    d.max = '';
    const all = [...panesIn(d.tree), ...panesIn(d.drop.tree), ...d.floating.map((f) => f.pane).sort()].filter((p) => isSeen(d, p));
    d.focus = all[(all.indexOf(d.focus) + by + all.length) % all.length];
    raise(d, d.focus);
  });
}

/** Folds a pane to its names, or opens it again. */
export function fold(from: Dock, desk: Desk, pane: PaneId): Dock {
  return change(from, desk, (c) => {
    const { d } = c;
    const root = rootOf(d, pane);
    const hit = root && findPane(root.tree, pane);
    if (!hit?.parent || isSplit(hit.node)) return;
    d.max = '';
    if (hit.node.folded) {
      wake(c, pane);
      d.focus = pane;
      return;
    }
    const kinds = kindsOf(d);
    const others = hit.parent.kids.some(
      (k) => k !== hit.node && (isSplit(k) || !k.folded) && panesIn(k).some((p) => kinds.get(p) !== 'gone'),
    );
    if (others) hit.node.folded = true;
  });
}

/** A pane fills the whole window, or goes back; the drop-down does it as a whole. */
export function maximize(from: Dock, desk: Desk, pane: PaneId): Dock {
  return change(from, desk, (c) => {
    const { d } = c;
    wake(c, pane);
    if (inDrop(d, pane)) d.drop.full = !d.drop.full;
    else {
      d.max = d.max === pane ? '' : pane;
      if (d.max) d.drop.open = false; // it would lie over it
    }
    d.focus = pane;
  });
}

// ---------------------------------------------------------------- moving

/**
 * A file's tab gets a pane of its own beside the one it's in; the only tab there stays, and
 * another view of the file goes there instead. `copy` always makes another view.
 */
export function split(from: Dock, desk: Desk, tab: TabKey, side: Side, copy = false): { dock: Dock; tab: TabKey } {
  let moved = tab;
  const dock = change(from, desk, (c) => {
    const { d } = c;
    const pane = paneOf(d, tab);
    const root = pane && rootOf(d, pane);
    const hit = pane && root && findPane(root.tree, pane);
    if (!hit) return;
    const alone = shownTabs(d, pane).length === 1;
    if (alone && !isFileTab(tab)) return;
    if (isTextTab(tab) && (copy || alone)) moved = newView(d, fileOf(tab));
    else if (alone)
      return; // the only tab is a file's changes: there's one view of them
    else take(d, tab);
    wake(c, pane);
    d.max = '';
    const box = c.panes.get(pane);
    const next = newPane(d, [moved]);
    beside(c, root, hit, side, next, Math.round(((side === 'left' || side === 'right' ? box?.w : box?.h) ?? hit.node.size) / 2));
    d.focus = next;
  });
  return { dock, tab: moved };
}

/** Sends a panel to a side of the code, chosen by name. */
export function place(from: Dock, desk: Desk, tab: TabKey, where: Place): Dock {
  const was = paneOf(from, tab);
  // There already, perhaps hidden: showing it is all there is to do. (Out of a window with others it gets its own.)
  if (was && placeOf(from, was) === where && (where !== 'float' || shownTabs(from, was).every((k) => k === tab)))
    return show(from, desk, tab);
  return change(from, desk, (c) => {
    const { d } = c;
    if (tab === ':board' && d.undo) leaveBoard(c);
    const home = was && d.panes[was] ? homeOf(d, was, tab) : usualPlace(d, tab);
    take(d, tab);
    if (where !== 'drop') d.max = '';
    if (isTerminal(tab) && where !== 'float') d.terminals = where;
    if (where === 'float') {
      const { w, h } = desk.box;
      const pane = newPane(d, [tab]);
      d.floating.push({ pane, home, of: { w, h }, ...windowFor(d, desk, tab) });
      d.focus = pane;
      return;
    }
    if (where === 'drop') {
      placeInDrop(c, tab);
      return;
    }
    const mates = tab === ':files' ? [] : panelPanes(d).filter((p) => d.panes[p].tabs.length > 0 && placeOf(d, p) === where);
    if (tab === ':board' && where === 'right') {
      placeBoard(c, mates);
      return;
    }
    if (mates.length > 0) {
      joinOrStandBeside(c, mates[mates.length - 1], tab, where);
      return;
    }
    const width = deskWidth(c);
    if (where === 'bottom') {
      const pane = newPane(d, [tab]);
      const code = codeBlock(c);
      const height = c.boxes.get(code.node)?.h ?? desk.box.h;
      beside(c, d, code, 'bottom', pane, Math.round(isLarge(tab) ? height / 2 : clamp(height * 0.34, 190, 380)));
      d.focus = pane;
      return;
    }
    const pane = newPane(d, [tab]);
    if (tab === ':files') along(d, where, pane, FILES_WIDTH);
    else column(d, where, pane, Math.round(isLarge(tab) ? width / 2 : clamp(width * 0.3, 300, 440)));
    d.focus = pane;
  });
}

/** The panes in the tree that are neither for code nor Files alone, in the order they stand. */
function panelPanes(d: Dock): PaneId[] {
  return panesIn(d.tree).filter((p) => !d.panes[p].code && !d.panes[p].tabs.every((k) => k === ':files'));
}

/** Beside the pane there (below it, at a side) if that one is big enough; else a tab in it. */
function joinOrStandBeside(c: Change, mate: PaneId, tab: TabKey, where: 'left' | 'right' | 'bottom'): void {
  const { d } = c;
  const r = c.panes.get(mate); // (undefined: everything in it is hidden)
  const large = d.panes[mate].tabs.some(isLarge);
  const length = (where === 'bottom' ? r?.w : r?.h) ?? 0;
  const part = holderOf(tab) !== null;
  const enough = where === 'bottom' ? (part ? 560 : large ? 620 : 940) : part ? 480 : large ? 560 : 900;
  if (length < enough) {
    put(c, mate, tab);
    return;
  }
  wake(c, mate);
  const pane = newPane(d, [tab]);
  const hit = findPane(d.tree, mate);
  if (hit) beside(c, d, hit, where === 'bottom' ? 'right' : 'bottom', pane, Math.round(length / 2));
  d.focus = pane;
}

// ---------------------------------------------------------------- terminals

export const terminalsOf = (d: Dock): TerminalKey[] => Object.values(d.panes).flatMap((p) => p.tabs.filter(isTerminal));

/** Whether a terminal can be seen. */
export const seesTerminal = (d: Dock): boolean => seenTabs(d).some(isTerminal);

/** The next terminal goes where this one is, should it be the last. */
function keepPlace(d: Dock, tab: TerminalKey): void {
  const pane = paneOf(d, tab);
  const at = pane && placeOf(d, pane);
  if (at && at !== 'code' && at !== 'top' && at !== 'float') d.terminals = at;
}

/** Takes the terminals off the desk, wherever they are. The drop-down only closes: it stays as it is. */
export function hideTerminals(from: Dock, desk: Desk): Dock {
  return change(from, desk, ({ d }) => {
    for (const tab of terminalsOf(d)) {
      const pane = paneOf(d, tab);
      if (!pane || inDrop(d, pane) || d.hidden.includes(tab)) continue;
      if (d.panes[pane].front === tab) d.panes[pane].front = neighbour(d, pane, tab);
      d.hidden.push(tab);
    }
    d.drop.open = false;
  });
}

/** Brings them all back to where they were, with `tab` in front. */
export function showTerminals(from: Dock, desk: Desk, tab: TerminalKey): Dock {
  return change(from, desk, (c) => {
    const { d } = c;
    for (const one of terminalsOf(d)) {
      const pane = paneOf(d, one);
      if (pane && d.hidden.includes(one)) wake(c, pane);
      d.hidden = d.hidden.filter((k) => k !== one);
    }
    if (d.drop.tree) d.drop.open = true;
    const pane = paneOf(d, tab);
    if (!pane) return;
    wake(c, pane);
    front(d, pane, tab);
  });
}

/** Sends all of them to one place, with `tab` in front. Those there already only come back. */
export function placeTerminals(from: Dock, desk: Desk, tab: TerminalKey, where: Place): Dock {
  const pane = paneOf(from, tab);
  if (!pane || placeOf(from, pane) === where) return showTerminals(from, desk, tab);
  return change(place(from, desk, tab, where), desk, (c) => {
    const there = paneOf(c.d, tab) as PaneId;
    const others = terminalsOf(c.d).filter((k) => paneOf(c.d, k) !== there);
    if (others.length > 0) join(c, there, others, tab);
  });
}

/**
 * A new terminal: a tab where `near` is, or in a pane of its own at that side of it. Without
 * one it goes where terminals usually go.
 */
export function addTerminal(from: Dock, desk: Desk, tab: TerminalKey, near: TerminalKey | undefined, side?: 'right' | 'bottom'): Dock {
  const mate = near && paneOf(from, near);
  if (!mate) return place(from, desk, tab, from.terminals);
  return change(near ? showTerminals(from, desk, near) : from, desk, (c) => {
    const { d } = c;
    const root = rootOf(d, mate);
    const hit = root && findPane(root.tree, mate);
    if (!side || !root || !hit) {
      const { tabs } = d.panes[mate];
      put(c, mate, tab, tabs.length - [...tabs].reverse().findIndex(isTerminal));
      return;
    }
    const box = c.panes.get(mate);
    d.max = '';
    const pane = newPane(d, [tab]);
    beside(c, root, hit, side, pane, Math.round(((side === 'right' ? box?.w : box?.h) ?? hit.node.size) / 2));
    d.focus = pane;
  });
}

/** Terminals this layout doesn't know yet get their tab where the others are; nothing else changes. */
export function giveTabs(from: Dock, desk: Desk, tabs: readonly TerminalKey[]): Dock {
  const missing = tabs.filter((k) => !paneOf(from, k));
  if (missing.length === 0) return from;
  const away = from.hidden.filter(isTerminal);
  const some = terminalsOf(from).length > 0;
  const d = structuredClone(missing.reduce((was, tab) => addTerminal(was, desk, tab, terminalsOf(was)[0]), from));
  const hide = some && away.length === 0 ? [] : missing.filter((k) => !inDrop(d, paneOf(d, k) as PaneId));
  d.hidden.push(...away, ...hide);
  for (const [id, { front }] of Object.entries(from.panes)) d.panes[id as PaneId].front = front;
  return tidy({ ...d, drop: { ...d.drop, open: from.drop.open }, focus: from.focus, max: from.max });
}

function placeInDrop(c: Change, tab: TabKey): void {
  const { d } = c;
  d.drop.open = true;
  const last = panesIn(d.drop.tree);
  if (last.length > 0) {
    put(c, last.includes(d.focus) ? d.focus : last[last.length - 1], tab);
    return;
  }
  const pane = newPane(d, [tab]);
  d.drop.tree = { pane, size: 1 };
  d.focus = pane;
}

/**
 * The code as one block, to put something under it: code panes side by side between other panes
 * are grouped first.
 */
function codeBlock(c: Change): Found {
  const { d } = c;
  const hit = blockOf(d.tree, codePanes(d));
  if (!isSplit(hit.node)) return hit;
  const { dir, kids } = hit.node;
  const code = kids.map((k) => panesIn(k).some((p) => d.panes[p].code));
  const a = code.indexOf(true);
  const b = code.lastIndexOf(true);
  if (a === 0 && b === kids.length - 1) return hit;
  if (dir === 'col') return { node: kids[b], parent: hit.node, at: b };
  const inner = kids.slice(a, b + 1);
  const size = inner.reduce((sum, k) => sum + k.size, 0) + GAP * (inner.length - 1);
  const group: Split = { dir: 'row', size, kids: inner };
  const box = c.boxes.get(inner[0]);
  if (box) c.boxes.set(group, { ...box, w: size });
  kids.splice(a, inner.length, group);
  return { node: group, parent: hit.node, at: a };
}

/** The width without Files at a side. */
function deskWidth(c: Change): number {
  const { d, desk } = c;
  if (!isSplit(d.tree) || d.tree.dir !== 'row') return desk.box.w;
  const kinds = kindsOf(d);
  const files = d.tree.kids.filter((k) => !isSplit(k) && kinds.get(k.pane) === 'files');
  return files.reduce((w, k) => w - k.size - GAP, desk.box.w);
}

/** A window's place: near the right and the top, each next one a step further. */
function windowFor(d: Dock, { box }: Desk, tab: TabKey): Rect {
  const w = Math.min(isLarge(tab) ? 620 : tab === ':files' ? 260 : 420, box.w - 44);
  const h = Math.min(isLarge(tab) ? 440 : 400, box.h - 38);
  const step = (d.floating.length % 5) * 34;
  return { x: Math.round(clamp(box.x + box.w - w - 52 - step, box.x + 12, box.x + box.w - w - 12)), y: box.y + 38 + step, w, h };
}

// ---------------------------------------------------------------- the board

function placeBoard(c: Change, mates: PaneId[]): void {
  const { d, desk } = c;
  const seen = mates.filter((p) => c.panes.has(p));
  if (seen.length > 0 && desk.box.w < BIG) {
    if (desk.box.h >= 600 && !seen.some((p) => d.panes[p].tabs.some(isLarge))) {
      makeRoom(c, seen);
      return;
    }
    // No room under the code either: a tab in the first pane there, in a wider column.
    const [pane] = seen;
    const hit = columnOf(d.tree, pane);
    const want = Math.round(deskWidth(c) * 0.47);
    if (hit?.parent && hit.node.size < want) {
      const code = hit.parent.kids.filter((k) => k !== hit.node && panesIn(k).some((p) => d.panes[p].code));
      const whole = code.reduce((a, k) => a + k.size, 0) || 1;
      for (const k of code) k.size = Math.max(60, k.size - ((want - hit.node.size) * k.size) / whole);
      d.undo = { widened: pane, size: hit.node.size };
      hit.node.size = want;
    }
    put(c, pane, ':board');
    return;
  }
  // A column of its own, right after the last code pane: each gives up the same share.
  const pane = newPane(d, [':board']);
  const block = blockOf(d.tree, codePanes(d));
  const code =
    isSplit(block.node) && block.node.dir === 'row' ? block.node.kids.filter((k) => panesIn(k).some((p) => d.panes[p].code)) : [];
  if (isSplit(block.node) && code.length > 0) {
    const room = code.reduce((a, k) => a + k.size, 0);
    const px = Math.round(room / (code.length + 1));
    for (const k of code) k.size -= (px * k.size) / room;
    block.node.kids.splice(block.node.kids.indexOf(code[code.length - 1]) + 1, 0, { pane, size: px });
  } else beside(c, d, block, 'right', pane, Math.round((c.boxes.get(block.node)?.w ?? desk.box.w) / 2));
  d.focus = pane;
}

/**
 * On a small screen the panels at the right go under the code, as tabs of one pane, and the
 * board takes their place and some of the code's.
 */
function makeRoom(c: Change, right: PaneId[]): void {
  const { d, desk } = c;
  const tree = structuredClone(d.tree);
  const home = right.map((pane) => ({ pane, tabs: [...d.panes[pane].tabs], front: d.panes[pane].front }));
  const under = panelPanes(d).find((p) => c.panes.has(p) && placeOf(d, p) === 'bottom');
  const into = under ?? (home.find((h) => h.front === ':tests') ?? home[0]).pane;
  const keep = d.panes[into].front;
  const edges = [...panesIn(codeBlock(c).node), ...right].flatMap((p) => c.panes.get(p) ?? []);
  const all = Math.max(...edges.map((r) => r.x + r.w)) - Math.min(...edges.map((r) => r.x));
  for (const h of home) {
    d.tree = prune(d.tree, h.pane) ?? d.tree;
    if (h.pane === into) continue;
    d.panes[into].tabs.push(...h.tabs);
    delete d.panes[h.pane];
  }
  d.panes[into].front = keep;
  if (!under) beside(c, d, codeBlock(c), 'bottom', into, Math.round(clamp(desk.box.h * 0.37, 250, 400)));
  const pane = newPane(d, [':board']);
  const width = Math.round(all * 0.475);
  const block = (): Found => blockOf(d.tree, [...codePanes(d), into]);
  beside(c, d, block(), 'right', pane, width);
  const mine = findPane(d.tree, pane);
  if (mine) mine.node.size = width;
  block().node.size = all - GAP - width;
  d.focus = pane;
  d.undo = { tree, home, into, shape: shapeOf(d.tree) };
}

/**
 * Takes the board out, and puts back what made room for it, unless the panes were rearranged
 * since. Another tab in the board's pane keeps that pane: then nothing is put back.
 */
function leaveBoard(c: Change): void {
  const { d } = c;
  const { undo } = d;
  const pane = paneOf(d, ':board');
  if (!undo || !pane) return;
  d.undo = null;
  const own = d.panes[pane].tabs.length === 1;
  const same = 'shape' in undo && undo.shape === shapeOf(d.tree);
  if ('widened' in undo) {
    take(d, ':board');
    const hit = d.panes[undo.widened] && columnOf(d.tree, undo.widened);
    if (hit) hit.node.size = undo.size;
  } else if (own && same) {
    take(d, ':board');
    delete d.panes[pane];
    putBack(c, undo);
  } else {
    d.panes[pane].front = neighbour(d, pane, ':board');
    d.hidden.push(':board');
  }
}

function putBack(c: Change, undo: Extract<Undo, { home: unknown }>): void {
  const { d } = c;
  const from = d.panes[undo.into];
  const moved = undo.home.some((h) => h.pane === undo.into);
  // Panels that came meanwhile stay under the code.
  const newcomers = moved ? from.tabs.filter((t) => !undo.home.some((h) => h.tabs.includes(t))) : [];
  const seen = from.front;
  d.tree = undo.tree;
  for (const h of undo.home) {
    const tabs = h.tabs.filter((t) => from.tabs.includes(t));
    if (h.pane === undo.into) continue;
    if (tabs.length === 0) {
      d.tree = prune(d.tree, h.pane) ?? d.tree;
      continue;
    }
    from.tabs = from.tabs.filter((t) => !tabs.includes(t));
    d.panes[h.pane] = { tabs, code: false, front: seen && tabs.includes(seen) ? seen : h.front };
  }
  if (newcomers.length === 0) return;
  from.tabs = from.tabs.filter((t) => !newcomers.includes(t));
  const pane = newPane(d, newcomers, seen && newcomers.includes(seen) ? seen : newcomers[0]);
  const drawn = spread(d.tree, c.desk.box, kindsOf(d), c.desk.row);
  for (const [node, box] of drawn.boxes) c.boxes.set(node, box);
  const code = codeBlock(c);
  beside(c, d, code, 'bottom', pane, Math.round(clamp((c.boxes.get(code.node)?.h ?? c.desk.box.h) * 0.34, 190, 380)));
}

/** The column a pane is in: the part of the tree around it that stands in a row. */
export function columnOf(tree: Node, pane: PaneId): Found | null {
  let hit = findPane(tree, pane);
  while (hit?.parent && hit.parent.dir !== 'row') {
    const { parent } = hit;
    hit = find(tree, (n) => n === parent);
  }
  return hit?.parent ? hit : null;
}

// ---------------------------------------------------------------- dividers

/** The split a divider belongs to. */
function splitAt(tree: Node | null, path: readonly number[]): Split | null {
  let n: Node | null = tree;
  for (const at of path) n = n && isSplit(n) ? (n.kids[at] ?? null) : null;
  return n && isSplit(n) ? n : null;
}

/**
 * Moves a divider by `by` pixels from where it is in `from`. Nothing gets less than it needs,
 * but pushed past half of that a pane folds; pulled away from a folded one, that one opens.
 */
export function resize(from: Dock, desk: Desk, divider: Divider, by: number, drop = false): Dock {
  return change(from, desk, ({ d, boxes }) => {
    const n = splitAt(drop ? d.drop.tree : d.tree, divider.path);
    if (!n) return;
    const kinds = kindsOf(d);
    const pair = [n.kids[divider.before], n.kids[divider.after]];
    const shut = pair.map((k) => !isSplit(k) && k.folded === true);
    const now = pair.map((k, i) => (shut[i] ? desk.row : n.dir === 'row' ? (boxes.get(k)?.w ?? 0) : (boxes.get(k)?.h ?? 0)));
    const both = now[0] + now[1];
    const needs = pair.map((k, i) =>
      shut[i] ? least({ ...k, folded: undefined } as Node, n.dir, kinds, desk.row) : Math.min(now[i], least(k, n.dir, kinds, desk.row)),
    );
    const want = [now[0] + by, now[1] - by];
    const folds = pair.map((k, i) => !isSplit(k) && want[i] < needs[i] / 2);
    if (folds[0] && folds[1]) folds[shut[0] ? 1 : 0] = false;
    const first = clamp(want[0], needs[0], both - needs[1]);
    pair.forEach((k, i) => {
      if (isSplit(k)) k.size = folds[1 - i] ? both - desk.row : i === 0 ? first : both - first;
      else if (folds[i]) k.folded = true;
      else {
        delete k.folded;
        k.size = folds[1 - i] ? both - desk.row : i === 0 ? first : both - first;
      }
    });
  });
}

/** A double-click on a divider: both sides even, Files at its usual width; a folded end opens. */
export function even(from: Dock, desk: Desk, divider: Divider, drop = false): Dock {
  const n = splitAt(drop ? from.drop.tree : from.tree, divider.path);
  const ends = n ? [n.kids[divider.before], n.kids[divider.after]] : [];
  const shut = ends.find((k) => !isSplit(k) && k.folded);
  if (shut && !isSplit(shut)) return fold(from, desk, shut.pane);
  return change(from, desk, ({ d }) => {
    const split = splitAt(drop ? d.drop.tree : d.tree, divider.path);
    if (!split) return;
    const a = split.kids[divider.before];
    const b = split.kids[divider.after];
    const kinds = kindsOf(d);
    const files = (k: Node): boolean => !isSplit(k) && kinds.get(k.pane) === 'files';
    const both = a.size + b.size;
    a.size = files(a) ? FILES_WIDTH : files(b) ? both - FILES_WIDTH : both / 2;
    b.size = both - a.size;
  });
}
