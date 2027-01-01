// Dragging, without the page: what a held tab aims at, and what letting go of it there does.
import { FILES_WIDTH, findPane, type PaneId, type Rect, type TabKey } from './layout';
import {
  along,
  beside,
  type Change,
  change,
  clamp,
  columnOf,
  type Desk,
  type Dock,
  dropBox,
  fileOf,
  front,
  holderOf,
  homeOf,
  isLarge,
  isTerminal,
  isTextTab,
  join,
  layOut,
  layOutDrop,
  newPane,
  rootOf,
  type Side,
  shownTabs,
  take,
} from './moves';
import { layOutWindows, setWindow, withinReach } from './windows';

/** What's held: a tab, or all of a pane's when it's dragged by its row. */
export interface Held {
  tabs: TabKey[];
  /** The one to be in front. */
  front: TabKey;
  /** The pane they're in ('' = in none yet: a file from Files, or Output pulled out of Input). */
  from: PaneId | '';
  /** Where in the tab the pointer is, and how wide the tab is. */
  grip: { x: number; y: number };
  width: number;
}

/** Where it would go. rect: what it would cover (none between the tabs of a row). */
export type Target =
  /** Into a pane: at this place among its tabs, or as its last one. */
  | { kind: 'join'; pane: PaneId; at?: number; rect?: Rect }
  /** Output into Input, a result into Tests (or the other way round): one panel again. */
  | { kind: 'unite'; pane: PaneId; rect: Rect }
  | { kind: 'split'; pane: PaneId; side: Side; size: number; rect: Rect }
  /** Along a whole side of the window. */
  | { kind: 'edge'; side: Side; size: number; rect: Rect }
  | { kind: 'float'; rect: Rect };

/** Where the tabs of each row are. */
export type TabRows = ReadonlyMap<PaneId, readonly { tab: TabKey; x: number; w: number }[]>;

interface Point {
  x: number;
  y: number;
}

/** This near to the window's side, it's for that whole side. Just above a row still counts as the row. */
const EDGE = 14;
/** This much of a pane at each side splits it. */
const OUTER = 0.26;

const isIn = ({ x, y }: Point, r: Rect): boolean => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h;

/** Whether two panels are one again when one is dropped on the other. */
const unites = (held: Held, on: TabKey | ''): boolean =>
  held.tabs.length === 1 && on !== '' && (holderOf(held.tabs[0]) === on || holderOf(on) === held.tabs[0]);

/** Whether nothing of a pane would be left without what's held. */
const isAllOf = (d: Dock, held: Held, pane: PaneId): boolean => shownTabs(d, pane).every((k) => held.tabs.includes(k));

/** The window that's held as a whole ('' = none). */
export const heldWindow = (d: Dock, held: Held): PaneId | '' =>
  held.from !== '' && d.floating.some((f) => f.pane === held.from) && isAllOf(d, held, held.from) ? held.from : '';

/**
 * What's under the pointer for it. free: it's to float (Shift). Null: nowhere. A window is moved
 * about over everything: only a row of tabs or a side of the page takes it in.
 */
export function aim(d: Dock, desk: Desk, held: Held, at: Point, rows: TabRows, free: boolean): Target | null {
  const float: Target = { kind: 'float', rect: windowAt(d, desk, held, at) };
  if (free) return float;
  const to = under(d, desk, held, at, rows);
  if (heldWindow(d, held) === '') return to;
  return to?.kind === 'edge' || (to?.kind === 'join' && to.at !== undefined) ? to : float;
}

function under(d: Dock, desk: Desk, held: Held, at: Point, rows: TabRows): Target | null {
  const place = (pane: PaneId, r: Rect, folded = '', splits = true): Target | null => {
    const own = isAllOf(d, held, pane);
    if (folded === 'upright') return held.from === pane ? null : { kind: 'join', pane, rect: r };
    if (at.y < r.y + desk.row) return own ? null : { kind: 'join', pane, at: between(held, at, rows.get(pane) ?? [], held.from === pane) };
    const body = Math.max(1, r.h - desk.row);
    const sides: [Side, number][] = [
      ['left', (at.x - r.x) / r.w],
      ['right', (r.x + r.w - at.x) / r.w],
      ['top', (at.y - r.y - desk.row) / body],
      ['bottom', (r.y + r.h - at.y) / body],
    ];
    const [side, far] = sides.reduce((a, b) => (b[1] < a[1] ? b : a));
    if (splits && !own && far < OUTER) {
      const size = splitSize(held, side, r);
      return { kind: 'split', pane, side, size, rect: slice(r, side, size) };
    }
    const on = d.panes[pane].front;
    if (held.from === pane || (held.from === '' && holderOf(held.tabs[0]) === on)) return null;
    return { kind: unites(held, on) ? 'unite' : 'join', pane, rect: r };
  };

  const { box } = desk;
  // The drop-down lies over everything else, and is for terminals.
  if (d.drop.open && isIn(at, dropBox(d, desk))) {
    if (!held.tabs.every(isTerminal)) return null;
    for (const [pane, r] of layOutDrop(d, desk).panes) if (isIn(at, r)) return place(pane, r, r.folded);
    return null;
  }
  const own = heldWindow(d, held);
  for (const [pane, r] of [...layOutWindows(d, desk)].reverse()) {
    if (pane !== own && isIn(at, r)) return place(pane, r, '', false);
  }
  // The margin beside the panes is the page's edge too.
  if (at.x < box.x - EDGE || at.x >= box.x + box.w + EDGE || at.y < box.y - EDGE || at.y >= box.y + box.h) return null;
  const main = layOut(d, desk).panes;
  if ((main.size > 1 || own !== '') && at.y >= box.y + desk.row) {
    const near: [Side, number][] = [
      ['right', box.x + box.w - at.x],
      ['left', at.x - box.x],
      ['bottom', box.y + box.h - at.y],
    ];
    const side = near.find(([, far]) => far <= EDGE)?.[0];
    if (side) {
      const size = edgeSize(held, side, box);
      return { kind: 'edge', side, size, rect: slice(box, side, size) };
    }
  }
  const inside = { x: clamp(at.x, box.x, box.x + box.w - 1), y: Math.max(at.y, box.y) };
  for (const [pane, r] of main) if (isIn(inside, r)) return place(pane, r, r.folded);
  return null;
}

/** Between which tabs of a row it is, told by their middles. The row has closed up where it was. */
function between(held: Held, at: Point, row: readonly { tab: TabKey; x: number; w: number }[], own: boolean): number {
  const middle = at.x - held.grip.x + held.width / 2;
  const was = own ? row.findIndex((t) => held.tabs.includes(t.tab)) : row.length;
  const others = row.filter((t) => !held.tabs.includes(t.tab));
  const next = others.findIndex((t) => middle <= t.x - (row.indexOf(t) > was ? held.width : 0) + t.w / 2);
  return next < 0 ? others.length : next;
}

const isAcross = (side: Side): boolean => side === 'left' || side === 'right';

/** The part of a rectangle at one side of it. */
function slice(r: Rect, side: Side, size: number): Rect {
  if (isAcross(side)) return { ...r, x: side === 'left' ? r.x : r.x + r.w - size, w: size };
  return { ...r, y: side === 'top' ? r.y : r.y + r.h - size, h: size };
}

function splitSize(held: Held, side: Side, r: Rect): number {
  const length = isAcross(side) ? r.w : r.h;
  if (held.tabs.some(isLarge)) return Math.round(length / 2);
  const size = isAcross(side) ? clamp(length * 0.42, 280, 460) : clamp(length * 0.4, 190, 360);
  return Math.round(Math.min(size, length * 0.6));
}

function edgeSize(held: Held, side: Side, box: Rect): number {
  const length = isAcross(side) ? box.w : box.h;
  if (held.tabs.some(isLarge)) return Math.round(length * 0.45);
  if (!isAcross(side)) return Math.round(clamp(length * 0.3, 200, 380));
  return held.tabs.every((k) => k === ':files') ? FILES_WIDTH : Math.round(clamp(length * 0.28, 300, 440));
}

/** Where it would float: under the pointer. A window keeps its size, and may go past the edges. */
function windowAt(d: Dock, desk: Desk, held: Held, at: Point): Rect {
  const { box } = desk;
  const x = at.x - held.grip.x - 4;
  const y = at.y - held.grip.y - 4;
  const own = heldWindow(d, held);
  const window = own && layOutWindows(d, desk).get(own);
  if (window) return withinReach({ ...window, x, y }, box);
  const large = held.tabs.some(isLarge);
  const was =
    held.from === ''
      ? undefined
      : [layOut(d, desk).panes, layOutDrop(d, desk).panes, layOutWindows(d, desk)].flatMap((all) => all.get(held.from as PaneId) ?? [])[0];
  const w = Math.round(Math.min(large ? 620 : clamp(was?.w ?? 420, 340, 460), box.w - 12));
  const h = Math.round(Math.min(large ? 440 : 400, box.h - 12));
  return { x: Math.round(clamp(x, box.x + 6, box.x + box.w - w - 6)), y: Math.round(clamp(y, box.y, box.y + box.h - h)), w, h };
}

/** What letting go there does. */
export function land(from: Dock, desk: Desk, held: Held, to: Target): Dock {
  const window = heldWindow(from, held);
  if (to.kind === 'float' && window) {
    return change(setWindow(from, desk, window, to.rect), desk, ({ d }) => {
      if (d.max === window) d.max = ''; // dragged out of filling the page
      front(d, window, held.front);
    });
  }
  return change(from, desk, (c) => {
    const { d } = c;
    if (to.kind === 'unite') {
      unite(c, held.tabs[0], to.pane);
      return;
    }
    leaveWide(c, held, to);
    if (to.kind === 'join') {
      // A file from Files that the pane has already only comes to the front there.
      const there = held.from === '' && shownTabs(d, to.pane).find((k) => isTextTab(k) && isSameText(k, held.front));
      if (there) join(c, to.pane, [there], there, shownTabs(d, to.pane).indexOf(there));
      else join(c, to.pane, held.tabs, held.front, to.at);
      return;
    }
    const home = held.from === '' ? null : homeOf(d, held.from, held.front);
    for (const k of held.tabs) take(d, k);
    d.max = '';
    const pane = newPane(d, [...held.tabs], held.front);
    if (to.kind === 'float') {
      const { w, h } = desk.box;
      d.floating.push({ pane, ...to.rect, home: home ?? 'right', of: { w, h } });
    } else if (to.kind === 'edge') along(d, to.side, pane, to.size);
    else {
      const root = rootOf(d, to.pane);
      const hit = root && findPane(root.tree, to.pane);
      if (root && hit) beside(c, root, hit, to.side, pane, to.size);
    }
    front(d, pane, held.front);
  });
}

const isSameText = (a: TabKey, b: TabKey): boolean => isTextTab(b) && fileOf(a) === fileOf(b);

/** Two panels become one: the part's tab goes, and the whole is where it was dropped. */
function unite({ d }: Change, held: TabKey, pane: PaneId): void {
  const on = d.panes[pane].front as TabKey;
  take(d, held);
  if (holderOf(held) === on) {
    front(d, pane, on);
    return;
  }
  const { tabs } = d.panes[pane];
  tabs.splice(tabs.indexOf(on), 1, held);
  front(d, pane, held);
}

/** The board leaves the column that was made wider for it. */
function leaveWide({ d }: Change, held: Held, to: Target): void {
  if (!d.undo || !held.tabs.includes(':board') || (to.kind === 'join' && to.pane === held.from)) return;
  const hit = 'widened' in d.undo ? columnOf(d.tree, d.undo.widened) : null;
  if (hit && 'widened' in d.undo) hit.node.size = d.undo.size;
  d.undo = null;
}
