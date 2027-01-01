// Floating windows: where they are in the room there is now, moving and resizing them, and putting
// one back among the others.
import { type PaneId, panesIn, type Rect, type TabKey } from './layout';
import { change, clamp, type Desk, type Dock, type FloatingPane, isFileTab, join, kindsOf, place, shownTabs } from './moves';

const LEAST = { w: 260, h: 150 };

/** A window can go partly past the edges, never so far that it can't be taken hold of. */
export function withinReach(r: Rect, box: Rect): Rect {
  return {
    ...r,
    x: Math.round(clamp(r.x, box.x + 90 - r.w, box.x + box.w - 90)),
    y: Math.round(clamp(r.y, box.y, box.y + box.h - 60)),
  };
}

/**
 * A window in this much room: its place is kept in proportion to the room that's free beside it
 * (one at the right stays at the right), and it gets smaller when it no longer fits.
 */
function fitted(f: FloatingPane, box: Rect): Rect {
  const w = Math.min(f.w, box.w);
  const h = Math.min(f.h, box.h);
  const scale = (at: number, free: number, now: number): number => (free > 0 ? (at * now) / free : Math.min(at, now));
  const x = box.x + scale(f.x - box.x, f.of.w - f.w, box.w - w);
  const y = box.y + scale(f.y - box.y, f.of.h - f.h, box.h - h);
  return withinReach({ x, y, w, h }, box);
}

/** Where the windows are on screen, the topmost last. One that fills the window does so. */
export function layOutWindows(d: Dock, { box }: Desk): Map<PaneId, Rect> {
  const kinds = kindsOf(d);
  const shown = d.floating.filter((f) => kinds.get(f.pane) !== 'gone');
  return new Map(shown.map((f) => [f.pane, d.max === f.pane ? box : fitted(f, box)]));
}

/** Gives a window another place or size. */
export function setWindow(from: Dock, { box }: Desk, pane: PaneId, rect: Rect): Dock {
  const of = { w: box.w, h: box.h };
  return { ...from, floating: from.floating.map((f) => (f.pane === pane ? { ...f, ...rect, of } : f)) };
}

/** Which edges are dragged: -1 the left or upper one, 1 the right or lower one, 0 neither. */
export interface Grip {
  x: -1 | 0 | 1;
  y: -1 | 0 | 1;
}

/** Drags the edges of a window by `dx`, `dy` from where they are in `from`. The others stay. */
export function resizeWindow(from: Dock, desk: Desk, pane: PaneId, grip: Grip, dx: number, dy: number): Dock {
  const r = layOutWindows(from, desk).get(pane);
  if (!r || from.max === pane) return from;
  const edges = (at: number, size: number, by: number, side: number, least: number, start: number, end: number): [number, number] => {
    if (side < 0) {
      const to = clamp(at + by, Math.min(at, start), at + size - least);
      return [to, at + size - to];
    }
    return [at, side > 0 ? clamp(size + by, least, Math.max(size, end - at)) : size];
  };
  const { box } = desk;
  const [x, w] = edges(r.x, r.w, dx, grip.x, LEAST.w, box.x, box.x + box.w);
  const [y, h] = edges(r.y, r.h, dy, grip.y, LEAST.h, box.y, box.y + box.h);
  return setWindow(from, desk, pane, { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) });
}

/** Puts a window back: its files among the others, its panels where they came from. */
export function putBack(from: Dock, desk: Desk, pane: PaneId): Dock {
  const window = from.floating.find((f) => f.pane === pane);
  const top = from.panes[pane]?.front;
  if (!window || !top) return from;
  const tabs = shownTabs(from, pane);
  const back = (next: Dock, group: TabKey[]): Dock => {
    if (group.length === 0) return next;
    const first = group.includes(top) ? top : group[0];
    if (isFileTab(first)) return change(next, desk, (c) => join(c, dockedCode(c.d), group, first));
    const placed = place(next, desk, first, window.home);
    return change(placed, desk, (c) => join(c, c.d.focus, group, first));
  };
  // What was in front there goes last: the keyboard stays with it.
  const isLast = (k: TabKey): boolean => isFileTab(k) === isFileTab(top);
  return back(
    back(
      from,
      tabs.filter((k) => !isLast(k)),
    ),
    tabs.filter(isLast),
  );
}

/** The code pane used last, or the first one when that's a window. */
function dockedCode(d: Dock): PaneId {
  const all = panesIn(d.tree).filter((p) => d.panes[p].code);
  return all.find((p) => p === d.code) ?? all[0];
}
