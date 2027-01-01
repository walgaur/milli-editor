// Dragging, by its rules: what a held tab aims at, and what letting go of it there does.
import { describe, expect, it } from 'vitest';
import { dockText as text } from '../testing/dockText';
import { aim, type Held, land, type TabRows, type Target } from './aim';
import type { PaneId, Rect, TabKey } from './layout';
import { type Desk, type Dock, hide, layOut, layOutDrop, paneOf, place, shownTabs } from './moves';
import { DEFAULT_LAYOUT, loadLayout, type SavedDock } from './saved';
import { layOutWindows, putBack, resizeWindow } from './windows';

const LAPTOP: Desk = { box: { x: 0, y: 0, w: 1424, h: 818 }, row: 36 };
const TAB = 100;

const start = (saved: SavedDock = DEFAULT_LAYOUT, files: TabKey[][] = [['f1', 'f2']]): Dock =>
  loadLayout(
    saved,
    files.map((tabs) => ({ tabs, front: 0 })),
  );
const pane = (d: Dock, tab: TabKey): PaneId => paneOf(d, tab) as PaneId;
const where = (d: Dock, tab: TabKey): Rect => {
  for (const all of [layOut(d, LAPTOP).panes, layOutDrop(d, LAPTOP).panes, layOutWindows(d, LAPTOP)]) {
    const r = all.get(pane(d, tab));
    if (r) return r;
  }
  throw new Error(`${tab} isn't on screen in ${text(d)}`);
};

/** Every tab as 100 px wide, from the left edge of its pane. */
function rows(d: Dock): TabRows {
  const all = [...layOut(d, LAPTOP).panes, ...layOutDrop(d, LAPTOP).panes, ...layOutWindows(d, LAPTOP)];
  return new Map(all.map(([id, r]) => [id, shownTabs(d, id).map((tab, i) => ({ tab, x: r.x + i * TAB, w: TAB }))]));
}

/** A tab held by its middle. */
const hold = (d: Dock, tab: TabKey): Held => ({
  tabs: [tab],
  front: tab,
  from: paneOf(d, tab) ?? '',
  grip: { x: TAB / 2, y: 14 },
  width: TAB,
});
const holdAll = (d: Dock, tab: TabKey): Held => {
  const tabs = shownTabs(d, pane(d, tab));
  return { ...hold(d, tab), tabs, front: d.panes[pane(d, tab)].front as TabKey, width: tabs.length * TAB };
};
const over = (d: Dock, held: Held, x: number, y: number, free = false): Target | null => aim(d, LAPTOP, held, { x, y }, rows(d), free);

/** At this share of a pane's width and height, below its row. */
const inside = (r: Rect, x: number, y: number): [number, number] => [r.x + r.w * x, r.y + 36 + (r.h - 36) * y];

function drop(d: Dock, held: Held, x: number, y: number, free = false): Dock {
  const to = over(d, held, x, y, free);
  return to ? land(d, LAPTOP, held, to) : d;
}

describe('what a held tab aims at', () => {
  const d = start();
  const input = hold(d, ':input');
  const code = where(d, 'f1');

  it('splits a pane in its outer quarter, on the nearest side', () => {
    expect(over(d, input, ...inside(code, 0.2, 0.5))).toMatchObject({
      kind: 'split',
      side: 'left',
      size: 316,
      rect: { x: code.x, w: 316 },
    });
    expect(over(d, input, ...inside(code, 0.5, 0.9))).toMatchObject({ kind: 'split', side: 'bottom', size: 327 });
    expect(over(d, hold(d, 'f2'), ...inside(code, 0.9, 0.5))).toMatchObject({ kind: 'split', side: 'right', size: Math.round(code.w / 2) });
  });

  it('joins a pane in its middle; in its own, nothing', () => {
    expect(over(d, input, ...inside(code, 0.5, 0.5))).toMatchObject({ kind: 'join', pane: pane(d, 'f1'), rect: { x: code.x } });
    expect(over(d, input, ...inside(where(d, ':input'), 0.5, 0.5))).toBeNull();
  });

  it('goes between the tabs of a row, told by their middles', () => {
    const at = (tab: TabKey, x: number) => over(d, hold(d, tab), code.x + x, code.y + 10);
    expect(at(':input', 20)).toEqual({ kind: 'join', pane: pane(d, 'f1'), at: 0 });
    expect(at(':input', 120)).toMatchObject({ at: 1 });
    expect(at(':input', 400)).toMatchObject({ at: 2 });
    // In its own row the others have closed up.
    expect(at('f1', 40)).toMatchObject({ at: 0 });
    expect(at('f1', 60)).toMatchObject({ at: 1 });
    // Just above a row still counts; further up is the top bar.
    expect(over(d, input, code.x + 20, -10)).toMatchObject({ at: 0 });
    expect(over(d, input, code.x + 20, -20)).toBeNull();
  });

  it('takes a whole side of the page at its edge', () => {
    expect(over(d, input, 1420, 400)).toMatchObject({ kind: 'edge', side: 'right', size: 399 });
    expect(over(d, input, 5, 400)).toMatchObject({ kind: 'edge', side: 'left', size: 399 });
    expect(over(d, input, -8, 400)).toMatchObject({ kind: 'edge', side: 'left' }); // the margin
    expect(over(d, input, -20, 400)).toBeNull();
    expect(over(d, input, 700, 820)).toBeNull(); // the status bar
    expect(over(d, input, 700, 815)).toMatchObject({ kind: 'edge', side: 'bottom', size: 245 });
    expect(over(d, hold(d, 'f2'), 1420, 400)).toMatchObject({ size: Math.round(1424 * 0.45) });
    expect(over(d, hold(d, ':files'), 1420, 400)).toMatchObject({ size: 232 });
    expect(over(d, input, 1420, 10)).toMatchObject({ kind: 'join' }); // beside the row
  });

  it('floats with Shift, whatever is under it, as wide as it was', () => {
    expect(over(d, input, 1420, 400, true)).toMatchObject({ kind: 'float', rect: { w: 424, h: 400, x: 1424 - 424 - 6 } });
    expect(over(d, hold(d, 'f2'), 600, 300, true)).toMatchObject({ rect: { w: 620, h: 440, x: 546, y: 282 } });
  });

  it('joins a folded pane as a whole', () => {
    const folded = structuredClone(d);
    const leaf = layOut(folded, LAPTOP).boxes;
    for (const n of leaf.keys()) if ('pane' in n && n.pane === pane(d, ':input')) n.folded = true;
    expect(over(folded, hold(d, 'f2'), 1400, 400)).toMatchObject({ kind: 'join', pane: pane(d, ':input') });
  });

  it('lets only terminals into the drop-down', () => {
    const open = place(place(d, LAPTOP, ':term1', 'drop'), LAPTOP, ':term2', 'bottom');
    const [x, y] = inside(where(open, ':term1'), 0.5, 0.5);
    expect(over(open, hold(open, ':input'), x, y)).toBeNull();
    expect(over(open, hold(open, ':term2'), x, y)).toMatchObject({ kind: 'join', pane: pane(open, ':term1') });
    expect(text(drop(open, hold(open, ':term2'), x, y), drop(open, hold(open, ':term2'), x, y).drop.tree)).toBe(':term1 :term2*');
  });
});

describe('letting go', () => {
  it('puts a tab where it aimed at', () => {
    const d = start();
    const code = where(d, 'f1');
    expect(text(drop(d, hold(d, ':input'), ...inside(code, 0.5, 0.9)))).toBe('row(:files* | col(f1* f2 | :input*) | :console :tests*)');
    expect(text(drop(d, hold(d, ':input'), ...inside(code, 0.5, 0.5)))).toBe('row(:files* | f1 f2 :input* | :console :tests*)');
    expect(text(drop(d, hold(d, ':input'), code.x + 120, 10))).toBe('row(:files* | f1 :input* f2 | :console :tests*)');
    expect(text(drop(d, hold(d, 'f1'), code.x + 90, 10))).toBe('row(:files* | f2 f1* | :console :input* :tests)');
    expect(text(drop(d, hold(d, ':tests'), 5, 400))).toBe('row(:tests* | :files* | f1* f2 | :console :input*)');
    expect(text(drop(d, hold(d, ':tests'), 700, 815))).toBe('col(row(:files* | f1* f2 | :console :input*) | :tests*)');
  });

  it('keeps the current file while a panel lies over it', () => {
    const d = start();
    const over1 = drop(d, hold(d, ':console'), ...inside(where(d, 'f1'), 0.5, 0.5));
    expect(over1.current).toBe('f1');
    expect(over1.panes[over1.focus].front).toBe(':console');
  });

  it('moves a whole pane by its row, hidden tabs aside', () => {
    const d = hide(start(), LAPTOP, ':console');
    const moved = drop(d, holdAll(d, ':input'), ...inside(where(d, ':files'), 0.5, 0.9));
    expect(text(moved)).toBe('row(col(:files* | :input* :tests) | f1* f2)');
    expect(moved.hidden).toEqual([':console']);
  });

  it('leaves an empty pane for code when the last file goes into a window', () => {
    const d = start(DEFAULT_LAYOUT, [['f1']]);
    const out = drop(d, hold(d, 'f1'), 600, 300, true);
    expect(text(out)).toBe('row(:files* | empty | :console :input* :tests)');
    expect(out.current).toBe('f1');
    expect(text(putBack(out, LAPTOP, pane(out, 'f1')))).toBe(text(d));
  });

  it('keeps one view of a file in a pane', () => {
    const d = start({ tree: { dir: 'row', kids: [{ tabs: ['code'] }, { tabs: ['code'] }] } }, [
      ['f1', 'f2'],
      ['f2~2', 'f3'],
    ]);
    expect(text(drop(d, hold(d, 'f2~2'), ...inside(where(d, 'f1'), 0.5, 0.5)))).toBe('row(f1 f2~2* | f3*)');
  });

  it('takes a file from Files: a tab there, another view, or the one it has', () => {
    const d = start();
    const code = where(d, 'f1');
    const file = (tab: TabKey): Held => ({ ...hold(d, tab), from: '' });
    expect(text(drop(d, file('f3'), ...inside(code, 0.9, 0.5)))).toBe('row(:files* | f1* f2 | f3* | :console :input* :tests)');
    expect(text(drop(d, file('f1~2'), ...inside(code, 0.9, 0.5)))).toBe('row(:files* | f1* f2 | f1~2* | :console :input* :tests)');
    expect(text(drop(d, file('f2~2'), ...inside(code, 0.5, 0.5)))).toBe('row(:files* | f1 f2* | :console :input* :tests)');
  });

  it('pulls Output out of Input, and makes one panel of them again', () => {
    const d = start();
    const code = where(d, 'f1');
    const out = drop(d, hold(d, ':output'), ...inside(code, 0.5, 0.9));
    expect(text(out)).toBe('row(:files* | col(f1* f2 | :output*) | :console :input* :tests)');
    expect(over(d, hold(d, ':output'), ...inside(where(d, ':input'), 0.5, 0.5))).toBeNull(); // where it is already
    const input = inside(where(out, ':input'), 0.5, 0.5);
    expect(over(out, hold(out, ':output'), ...input)).toMatchObject({ kind: 'unite' });
    expect(text(drop(out, hold(out, ':output'), ...input))).toBe(text(d));
    // The other way round, Input goes where Output is.
    expect(text(drop(out, hold(out, ':input'), ...inside(where(out, ':output'), 0.5, 0.5)))).toBe(
      'row(:files* | col(f1* f2 | :input*) | :console :tests*)',
    );
    expect(text(hide(out, LAPTOP, ':output'))).toBe(text(d));
  });
});

describe('windows', () => {
  const d = place(start(), LAPTOP, ':input', 'float');
  const window = where(d, ':input');

  it('are moved over everything; a row of tabs or a side of the page takes them in', () => {
    const held = hold(d, ':input');
    const moved = drop(d, held, 500, 400);
    expect(where(moved, ':input')).toEqual({ x: 446, y: 382, w: window.w, h: window.h });
    expect(where(drop(d, held, 2, -50), ':input')).toMatchObject({ y: 0 });
    expect(text(drop(d, held, where(d, 'f1').x + 500, 10))).toBe('row(:files* | f1 f2 :input* | :console :tests*)');
    expect(text(drop(d, held, 1420, 400))).toBe('row(:files* | f1* f2 | :console :tests* | :input*)');
  });

  it('can be joined, not split; the topmost first', () => {
    expect(over(d, hold(d, ':tests'), window.x + 10, window.y + 200)).toMatchObject({ kind: 'join', pane: pane(d, ':input') });
    const two = place(d, LAPTOP, ':console', 'float');
    const top = where(two, ':console');
    expect(over(two, hold(two, ':tests'), top.x + 100, top.y + 200)).toMatchObject({ pane: pane(two, ':console') });
  });

  it('go back where they came from', () => {
    expect(text(putBack(d, LAPTOP, pane(d, ':input')))).toBe('row(:files* | f1* f2 | :console :tests :input*)');
    const both = drop(d, hold(d, 'f2'), window.x + 10, window.y + 200);
    expect(shownTabs(both, pane(both, 'f2'))).toEqual([':input', 'f2']);
    const back = putBack(both, LAPTOP, pane(both, 'f2'));
    expect(text(back)).toBe('row(:files* | f1 f2* | :console :tests :input*)');
    expect(back.focus).toBe(pane(back, 'f2'));
    const shell = place(place(start(), LAPTOP, ':term1', 'drop'), LAPTOP, ':term1', 'float');
    expect(putBack(shell, LAPTOP, pane(shell, ':term1')).drop.open).toBe(true);
  });

  it('are resized by their edges, no smaller than they can be used', () => {
    const id = pane(d, ':input');
    const at = (x: -1 | 0 | 1, y: -1 | 0 | 1, dx: number, dy: number) => where(resizeWindow(d, LAPTOP, id, { x, y }, dx, dy), ':input');
    expect(at(-1, 0, -100, 50)).toEqual({ ...window, x: window.x - 100, w: window.w + 100 });
    expect(at(1, 1, 20, 30)).toEqual({ ...window, w: window.w + 20, h: window.h + 30 });
    expect(at(-1, -1, 900, 900)).toEqual({ x: window.x + window.w - 260, y: window.y + window.h - 150, w: 260, h: 150 });
    expect(at(1, -1, 900, -900)).toMatchObject({ y: 0, w: 1424 - window.x });
  });

  it('keep their place in proportion in another room, and after a reload', () => {
    const small: Desk = { box: { x: 0, y: 0, w: 924, h: 618 }, row: 36 };
    const now = layOutWindows(d, small).get(pane(d, ':input')) as Rect;
    expect(now.x / (924 - now.w)).toBeCloseTo(window.x / (1424 - window.w), 2);
    const tiny = layOutWindows(d, { box: { x: 0, y: 0, w: 300, h: 200 }, row: 36 }).get(pane(d, ':input')) as Rect;
    expect(tiny).toEqual({ x: 0, y: 0, w: 300, h: 200 });
  });
});
