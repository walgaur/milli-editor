// The layout's rules: what each change does, in numbers, and that no row of changes, however
// odd, leaves a layout that breaks the rules that always hold.
import { describe, expect, it } from 'vitest';
import { dockText as text } from '../testing/dockText';
import { aim, type Held, land } from './aim';
import { type Divider, type FileKey, isSplit, leaves, type Node, type PaneId, panesIn, type TabKey } from './layout';
import {
  addTerminal,
  close,
  type Desk,
  type Dock,
  even,
  focus,
  focusNext,
  fold,
  giveTabs,
  hide,
  hideTerminals,
  isFileTab,
  isSeen,
  layOut,
  layOutDrop,
  maximize,
  open,
  openChanges,
  type Place,
  paneOf,
  place,
  placeOf,
  placeTerminals,
  resize,
  seenTabs,
  show,
  shownTabs,
  showTerminals,
  split,
} from './moves';
import { arrange, isSame, presetOf, readyMade } from './presets';
import { DEFAULT_LAYOUT, loadLayout, type Row, type SavedDock, saveLayout, saveRows } from './saved';
import { layOutWindows, putBack, resizeWindow } from './windows';

const desk = (w: number, h: number): Desk => ({ box: { x: 8, y: 52, w, h }, row: 36 });
const LAPTOP = desk(1424, 818);
const SCREEN = desk(2544, 1358);
const rows = (...files: TabKey[][]): Row[] => files.map((tabs) => ({ tabs, front: 0 }));
const start = (saved: SavedDock = DEFAULT_LAYOUT, ...files: TabKey[][]): Dock =>
  loadLayout(saved, rows(...(files.length ? files : [['f1' as TabKey]])));

const at = (d: Dock, tab: TabKey): PaneId => {
  const pane = paneOf(d, tab);
  if (!pane) throw new Error(`${tab} is nowhere in ${text(d)}`);
  return pane;
};
const box = (d: Dock, tab: TabKey, k: Desk = LAPTOP) => layOut(d, k).panes.get(at(d, tab));
const go = (d: Dock, ...moves: ((d: Dock) => Dock)[]): Dock => moves.reduce((x, move) => move(x), d);
const put =
  (tab: TabKey, where: Place, k = LAPTOP) =>
  (d: Dock) =>
    place(d, k, tab, where);
const hidden =
  (tab: TabKey, k = LAPTOP) =>
  (d: Dock) =>
    hide(d, k, tab);
const shown =
  (tab: TabKey, k = LAPTOP) =>
  (d: Dock) =>
    show(d, k, tab);

const TWO_FILES: SavedDock = {
  tree: {
    dir: 'col',
    kids: [
      {
        dir: 'row',
        size: 520,
        kids: [
          { tabs: ['code'], size: 700 },
          { tabs: ['code'], size: 700 },
        ],
      },
      {
        dir: 'row',
        size: 342,
        kids: [
          { tabs: [':input'], size: 560 },
          { tabs: [':tests', ':console'], size: 856 },
        ],
      },
    ],
  },
};

describe('sizes', () => {
  it('give panels the size they have, and the code the rest', () => {
    const d = start();
    expect(box(d, ':files')).toMatchObject({ x: 8, w: 232, h: 818 });
    expect(box(d, 'f1')).toMatchObject({ x: 248, w: 1424 - 232 - 424 - 16 });
    expect(box(d, ':input')).toMatchObject({ w: 424 });
    expect(box(d, ':input', SCREEN)).toMatchObject({ w: 424 });
  });

  it('shrink the panels before the code gets less than it needs', () => {
    const narrow = desk(900, 600);
    expect(box(start(), 'f1', narrow)?.w).toBe(330);
    expect(box(start(), ':files', narrow)?.w).toBeGreaterThanOrEqual(180);
  });

  it('scale all of it down when even the least sizes do not fit', () => {
    const tiny = desk(400, 300);
    const all = [...layOut(start(), tiny).panes.values()];
    expect(all.reduce((w, r) => w + r.w, 0) + 16).toBe(400);
  });
});

describe('dividers', () => {
  const divider = (d: Dock, n: number, k = LAPTOP): Divider => layOut(d, k).dividers[n];

  it('resize the two beside them, down to what each needs', () => {
    const d = start();
    const wider = resize(d, LAPTOP, divider(d, 1), -100);
    expect(box(wider, ':input')?.w).toBe(524);
    expect(box(wider, ':files')?.w).toBe(232);
    expect(box(resize(d, LAPTOP, divider(d, 1), 100), ':input')?.w).toBe(324);
    expect(box(resize(d, LAPTOP, divider(d, 1), 250), ':input')?.w).toBe(200);
  });

  it('fold a pane pushed past half of its least size, and open it when pulled out', () => {
    const d = start();
    const folded = resize(d, LAPTOP, divider(d, 1), 340);
    expect(text(folded)).toBe('row(:files* | f1* | [:console :input* :tests])');
    expect(box(folded, ':input')).toMatchObject({ w: 36, folded: 'upright' });
    const back = resize(folded, LAPTOP, divider(folded, 1), -400);
    expect(box(back, ':input')).toMatchObject({ w: 436, folded: '' });
  });

  it('make both sides even on a double-click, and Files as wide as it is at first', () => {
    const d = resize(start(), LAPTOP, divider(start(), 0), 120);
    expect(box(d, ':files')?.w).toBe(352);
    expect(box(even(d, LAPTOP, divider(d, 0)), ':files')?.w).toBe(232);
    const two = start(TWO_FILES, ['f1'], ['f2']);
    const uneven = resize(two, LAPTOP, divider(two, 0), 200);
    expect(Math.abs((box(even(uneven, LAPTOP, divider(uneven, 0)), 'f1')?.w ?? 0) - 708)).toBeLessThan(2);
  });
});

describe('folding', () => {
  it('leaves its names, and gives it its old size back', () => {
    const d = start();
    const folded = fold(d, LAPTOP, at(d, ':input'));
    expect(box(folded, ':input')?.w).toBe(36);
    expect(box(folded, 'f1')?.w).toBe(1424 - 232 - 36 - 16);
    expect(box(fold(folded, LAPTOP, at(d, ':input')), ':input')?.w).toBe(424);
  });

  it('never folds the last open pane', () => {
    const d = go(start(), hidden(':files'), (x) => fold(x, LAPTOP, at(x, ':input')));
    expect(text(fold(d, LAPTOP, at(d, 'f1')))).toBe('row(f1* | [:console :input* :tests])');
    expect(layOut(d, LAPTOP).panes.get(at(d, 'f1'))?.foldable).toBe(false);
  });

  it('opens where nothing beside it stretches: the others shrink in proportion', () => {
    const d = start({
      tree: {
        dir: 'row',
        kids: [
          { tabs: ['code'], size: 700 },
          {
            dir: 'col',
            size: 424,
            kids: [
              { tabs: [':input'], size: 300 },
              { tabs: [':tests'], size: 510 },
            ],
          },
        ],
      },
    });
    const folded = fold(d, LAPTOP, at(d, ':input'));
    expect(box(folded, ':tests')?.h).toBe(818 - 36 - 8);
    expect(box(fold(folded, LAPTOP, at(d, ':input')), ':input')?.h).toBe(300);
  });
});

describe('placing a panel', () => {
  it('under the code only, with a third of its height', () => {
    const d = place(start(), LAPTOP, ':console', 'bottom');
    expect(text(d)).toBe('row(:files* | col(f1* | :console*) | :input* :tests)');
    expect(box(d, ':console')?.h).toBe(Math.round(818 * 0.34));
  });

  it('beside what is there when that is wide enough, else as a tab in it', () => {
    const d = go(start(), put(':console', 'bottom'), put(':tests', 'bottom'));
    expect(text(d)).toBe('row(:files* | col(f1* | :console :tests*) | :input*)');
    const wide = go(start(), put(':console', 'bottom', SCREEN), put(':tests', 'bottom', SCREEN));
    expect(text(wide)).toBe('row(:files* | col(f1* | row(:console* | :tests*)) | :input*)');
  });

  it('at a side: below what is there when that is high enough, else as a tab in it', () => {
    const d = go(start(), put(':console', 'bottom'), put(':console', 'right'));
    expect(text(d)).toBe('row(:files* | f1* | :input :tests :console*)');
    const high = go(start(), put(':console', 'bottom', SCREEN), put(':console', 'right', SCREEN));
    expect(text(high)).toBe('row(:files* | f1* | col(:input* :tests | :console*))');
  });

  it('at a side with nothing there: a column of its own, inside of Files', () => {
    const d = place(start(), LAPTOP, ':console', 'left');
    expect(text(d)).toBe('row(:files* | :console* | f1* | :input* :tests)');
    expect(box(d, ':console')?.w).toBe(Math.round((1424 - 232 - 8) * 0.3));
  });

  it('Files at the whole side of the window, as wide as it is at first', () => {
    const d = go(start(), put(':console', 'bottom'), put(':files', 'right'));
    expect(text(d)).toBe('row(col(f1* | :console*) | :input* :tests | :files*)');
    expect(box(d, ':files')?.w).toBe(232);
  });

  it('groups code panes that stand between other panes, to go under both', () => {
    const d = split(start(DEFAULT_LAYOUT, ['f1', 'f2']), LAPTOP, 'f1', 'right').dock;
    expect(text(d)).toBe('row(:files* | f2* | f1* | :console :input* :tests)');
    expect(text(place(d, LAPTOP, ':console', 'bottom'))).toBe('row(:files* | col(row(f2* | f1*) | :console*) | :input* :tests)');
  });

  it('floating: near the top right, each next one a step further', () => {
    const d = go(start(), put(':console', 'float'), put(':tests', 'float'));
    expect(text(d)).toBe('row(:files* | f1* | :input*)');
    expect(d.floating.map(({ x, y, w, h, home }) => [x, y, w, h, home])).toEqual([
      [960, 90, 420, 400, 'right'],
      [926, 124, 420, 400, 'right'],
    ]);
  });
});

describe('hiding', () => {
  it('is undone exactly, whatever was rearranged meanwhile', () => {
    const d = start();
    expect([...layOut(go(d, hidden(':files'), shown(':files')), LAPTOP).panes]).toEqual([...layOut(d, LAPTOP).panes]);
    const all = go(d, hidden(':console'), hidden(':input'), hidden(':tests'));
    expect(text(all)).toBe('row(:files* | f1*)');
    expect(text(go(all, put(':files', 'right'), shown(':tests')))).toBe('row(f1* | :tests* | :files*)');
    expect(text(go(all, shown(':console'), shown(':input')))).toBe('row(:files* | f1* | :console :input*)');
    expect(box(go(all, shown(':console')), ':console')?.w).toBe(424);
  });

  it('brings the next tab to the front', () => {
    expect(text(go(start(), hidden(':input')))).toBe('row(:files* | f1* | :console :tests*)');
    expect(text(go(start(), shown(':tests'), hidden(':tests')))).toBe('row(:files* | f1* | :console :input*)');
  });

  it('of a pane under both code and board comes back under both', () => {
    const d = start({
      tree: {
        dir: 'col',
        kids: [
          {
            dir: 'row',
            size: 600,
            kids: [
              { tabs: ['code'], size: 700 },
              { tabs: [':board'], size: 700 },
            ],
          },
          { tabs: [':console'], size: 200 },
        ],
      },
    });
    expect(text(go(d, hidden(':console'), shown(':console')))).toBe('col(row(f1* | :board*) | :console*)');
  });

  it('then sent to the side it was hidden at: shown there', () => {
    expect(text(go(start(), hidden(':input'), put(':input', 'right')))).toBe('row(:files* | f1* | :console :input* :tests)');
  });
});

describe('the board', () => {
  it('on a laptop takes the right side, and the panels go under the code until it closes', () => {
    const d = start();
    const on = show(d, LAPTOP, ':board');
    expect(text(on)).toBe('row(:files* | col(f1* | :console :input* :tests) | :board*)');
    expect(box(on, ':board')?.w).toBe(Math.round((1424 - 232 - 8) * 0.475));
    expect(text(hide(on, LAPTOP, ':board'))).toBe(text(d));
    expect(box(hide(on, LAPTOP, ':board'), ':input')?.w).toBe(424);
  });

  it('puts nothing back once the panes were rearranged, and then comes back where it was', () => {
    const d = go(start(), shown(':board'), put(':console', 'left'), hidden(':board'));
    expect(text(d)).toBe('row(:files* | :console* | col(f1* | :input* :tests))');
    expect(text(show(d, LAPTOP, ':board'))).toBe('row(:files* | :console* | col(f1* | :input* :tests) | :board*)');
  });

  it('keeps its pane when a panel was put into it, and that panel', () => {
    const on = show(start(), LAPTOP, ':board');
    const d = structuredClone(on);
    d.panes[at(d, ':input')] = { tabs: [':console', ':tests'], front: ':tests', code: false };
    d.panes[at(d, ':board')].tabs.push(':input');
    const off = hide(d, LAPTOP, ':board');
    expect(text(off)).toContain(':input*');
    expect(at(off, ':input')).toBe(at(on, ':board'));
  });

  it('leaves panels that came meanwhile under the code', () => {
    const d = start({
      tree: {
        dir: 'row',
        kids: [
          { tabs: ['code'], size: 1000 },
          { tabs: [':tests'], size: 424 },
        ],
      },
    });
    const on = go(d, shown(':board'), put(':console', 'bottom'));
    expect(text(on)).toBe('row(col(f1* | :tests :console*) | :board*)');
    expect(text(hide(on, LAPTOP, ':board'))).toBe('row(col(f1* | :console*) | :tests*)');
  });

  it('on a big screen gets a column of its own, and each code pane gives up the same share', () => {
    const d = show(start(), SCREEN, ':board');
    expect(text(d)).toBe('row(:files* | f1* | :board* | :console :input* :tests)');
    expect(Math.abs((box(d, ':board', SCREEN)?.w ?? 0) - (box(d, 'f1', SCREEN)?.w ?? 0))).toBeLessThan(10);
  });

  it('with no room under the code: a tab at the right, in a column made wider for it', () => {
    const low = desk(1350, 560);
    const on = show(start(), low, ':board');
    expect(text(on)).toBe('row(:files* | f1* | :console :input :tests :board*)');
    expect(box(on, ':board', low)?.w).toBe(Math.round((1350 - 240) * 0.47));
    expect(box(hide(on, low, ':board'), ':input', low)?.w).toBe(424);
  });

  it('closes the same after a reload', () => {
    const d = start();
    const on = show(d, LAPTOP, ':board');
    const again = loadLayout(JSON.parse(JSON.stringify(saveLayout(on))), saveRows(on));
    expect(text(hide(again, LAPTOP, ':board'))).toBe(text(d));
  });
});

describe('files', () => {
  const TWO = () => split(start(DEFAULT_LAYOUT, ['f1', 'f2']), LAPTOP, 'f2', 'right').dock;

  it('open in the code pane used last, after its other files', () => {
    expect(text(open(start(), LAPTOP, 'f2'))).toBe('row(:files* | f1 f2* | :console :input* :tests)');
    const d = go(
      TWO(),
      (x) => focus(x, at(x, 'f1')),
      (x) => open(x, LAPTOP, 'f3'),
    );
    expect(text(d)).toBe('row(:files* | f1 f3* | f2* | :console :input* :tests)');
  });

  it('that another pane shows get the keyboard there; one in the back there gets a second view', () => {
    const d = focus(TWO(), at(TWO(), 'f1'));
    expect(open(d, LAPTOP, 'f2').focus).toBe(at(d, 'f2'));
    const back = go(
      d,
      (x) => focus(x, at(x, 'f2')),
      (x) => open(x, LAPTOP, 'f3'),
      (x) => focus(x, at(x, 'f1')),
      (x) => open(x, LAPTOP, 'f2'),
    );
    expect(text(back)).toBe('row(:files* | f1 f2~2* | f2 f3* | :console :input* :tests)');
  });

  it('split: the tab moves, or a file alone in its pane gets a second view', () => {
    expect(text(TWO())).toBe('row(:files* | f1* | f2* | :console :input* :tests)');
    const alone = split(start(), LAPTOP, 'f1', 'bottom');
    expect(alone.tab).toBe('f1~2');
    expect(text(alone.dock)).toBe('row(:files* | col(f1* | f1~2*) | :console :input* :tests)');
    expect(text(split(start(DEFAULT_LAYOUT, ['f1', 'f2']), LAPTOP, 'f1', 'right', true).dock)).toBe(
      'row(:files* | f1* f2 | f1~2* | :console :input* :tests)',
    );
  });

  it('closed: the next one comes forward; the last pane for code stays, empty', () => {
    const d = start(DEFAULT_LAYOUT, ['f1', 'f2', 'f3']);
    expect(close(d, LAPTOP, ['f1']).current).toBe('f2');
    expect(text(close(TWO(), LAPTOP, ['f2']))).toBe('row(:files* | f1* | :console :input* :tests)');
    const none = close(d, LAPTOP, ['f1', 'f2', 'f3']);
    expect(text(none)).toBe('row(:files* | empty | :console :input* :tests)');
    expect(none.current).toBe('');
    expect(text(open(none, LAPTOP, 'f9'))).toBe('row(:files* | f9* | :console :input* :tests)');
  });

  it('show their changes in a tab right after theirs; closed, it goes back to the file', () => {
    const d = start(DEFAULT_LAYOUT, ['f1', 'f2', 'f3']);
    const changes = openChanges(d, LAPTOP, 'f1');
    expect(text(changes)).toBe('row(:files* | f1 f1^* f2 f3 | :console :input* :tests)');
    expect(changes.current).toBe('f1^');
    expect(openChanges(show(changes, LAPTOP, 'f3'), LAPTOP, 'f1')).toMatchObject({ current: 'f1^' });
    expect(text(close(changes, LAPTOP, ['f1^']))).toBe('row(:files* | f1* f2 f3 | :console :input* :tests)');
  });

  it('stay the one Run runs while a panel is in front of them', () => {
    const d = start(
      {
        tree: {
          dir: 'row',
          kids: [
            { tabs: ['code', ':console'], size: 700 },
            { tabs: [':tests'], size: 400 },
          ],
        },
      },
      ['f1', 'f2'],
    );
    const covered = show(d, LAPTOP, ':console');
    expect(text(covered)).toBe('row(f1 f2 :console* | :tests*)');
    expect(covered.current).toBe('f1');
  });
});

describe('the whole window', () => {
  it('goes to one pane, until something in another one is opened', () => {
    const d = maximize(start(), LAPTOP, at(start(), 'f1'));
    expect([...layOut(d, LAPTOP).panes]).toEqual([[at(d, 'f1'), { ...LAPTOP.box, folded: '', foldable: false }]]);
    expect(seenTabs(d)).toEqual(['f1']);
    expect(show(d, LAPTOP, ':tests').max).toBe('');
    expect(maximize(d, LAPTOP, at(d, 'f1')).max).toBe('');
    expect(open(d, LAPTOP, 'f2').max).toBe(at(d, 'f1'));
  });
});

describe('the drop-down', () => {
  it('is a layout of its own: tabs, splits and folding', () => {
    const d = go(start(), put(':term1', 'drop'), put(':term2', 'drop'));
    expect(text(d)).toBe(text(start()));
    expect(text(d, d.drop.tree)).toBe(':term1 :term2*');
    const two = split(d, LAPTOP, ':term2', 'right').dock;
    expect(text(two, two.drop.tree)).toBe('row(:term1* | :term2*)');
    expect(layOutDrop(two, LAPTOP).panes.size).toBe(2);
    const less = resize(two, LAPTOP, layOutDrop(two, LAPTOP).dividers[0], 100, true);
    expect(layOutDrop(less, LAPTOP).panes.get(at(less, ':term2'))?.w).toBe(608);
    expect(text(close(two, LAPTOP, [':term1', ':term2']))).toBe(text(start()));
  });

  it('as high as it was made, or as the whole area', () => {
    const d = place(start(), LAPTOP, ':term1', 'drop');
    const high = (x: Dock) => layOutDrop(x, LAPTOP).panes.get(at(x, ':term1'))?.h;
    expect(high(d)).toBe(Math.round(818 * 0.45));
    const full = maximize(d, LAPTOP, at(d, ':term1'));
    expect([high(full), full.max, isSeen(full, at(full, 'f1'))]).toEqual([818, '', true]);
    expect(high(maximize(full, LAPTOP, at(d, ':term1')))).toBe(high(d));
  });
});

describe('terminals', () => {
  const drop = (d: Dock) => text(d, d.drop.tree);

  it('go to the drop-down at first, and then beside the one used last', () => {
    const one = addTerminal(start(), LAPTOP, ':term1', undefined);
    expect([drop(one), one.drop.open, one.focus]).toEqual([':term1*', true, at(one, ':term1')]);
    expect(drop(addTerminal(one, LAPTOP, ':term2', ':term1'))).toBe(':term1 :term2*');
    expect(drop(addTerminal(one, LAPTOP, ':term2', ':term1', 'bottom'))).toBe('col(:term1* | :term2*)');
    const right = addTerminal(place(one, LAPTOP, ':term1', 'right'), LAPTOP, ':term2', ':term1');
    expect(text(right)).toBe('row(:files* | f1* | :console :input :tests :term1 :term2*)');
  });

  it('are hidden and shown together, each where it was; the keyboard goes to the code and back', () => {
    const d = go(
      addTerminal(start(), LAPTOP, ':term1', undefined),
      (x) => addTerminal(x, LAPTOP, ':term2', ':term1'),
      put(':term2', 'bottom'),
    );
    const off = hideTerminals(d, LAPTOP);
    expect([text(off), off.drop.open, off.focus]).toEqual([text(start()), false, at(d, 'f1')]);
    const on = showTerminals(off, LAPTOP, ':term1');
    expect([text(on), drop(on), on.drop.open, on.focus]).toEqual([text(d), ':term1*', true, at(d, ':term1')]);
  });

  it('in the drop-down go out of the way of a pane that is to fill the window', () => {
    const d = addTerminal(start(), LAPTOP, ':term1', undefined);
    expect(maximize(d, LAPTOP, at(d, 'f1')).drop.open).toBe(false);
    expect(maximize(d, LAPTOP, at(d, ':term1'))).toMatchObject({ max: '', drop: { open: true, full: true } });
  });

  it('closed on one side of a split, leave the keyboard to the other side; the last one closes the drop-down', () => {
    const d = go(addTerminal(start(), LAPTOP, ':term1', undefined), (x) => addTerminal(x, LAPTOP, ':term2', ':term1', 'right'));
    const left = close(d, LAPTOP, [':term2']);
    expect([drop(left), left.focus]).toEqual([':term1*', at(left, ':term1')]);
    expect(close(left, LAPTOP, [':term1'])).toMatchObject({ drop: { tree: null, open: false }, focus: at(d, 'f1') });
  });

  it('after the last one, the next goes where that was', () => {
    const d = go(addTerminal(start(), LAPTOP, ':term1', undefined), put(':term1', 'bottom'), (x) => close(x, LAPTOP, [':term1']));
    expect(text(addTerminal(d, LAPTOP, ':term2', undefined))).toBe('row(:files* | col(f1* | :term2*) | :console :input* :tests)');
  });

  it('a layout that does not know them gives them a tab with the others, and shows nothing new', () => {
    const d = giveTabs(start(), LAPTOP, [':term1', ':term2']);
    expect([text(d), drop(d), d.drop.open]).toEqual([text(start()), ':term1 :term2*', false]);
    const below = go(addTerminal(start(), LAPTOP, ':term1', undefined), put(':term1', 'bottom'));
    expect(text(giveTabs(below, LAPTOP, [':term1', ':term2']))).toBe('row(:files* | col(f1* | :term1* :term2) | :console :input* :tests)');
    const away = giveTabs(hideTerminals(below, LAPTOP), LAPTOP, [':term2']);
    expect(text(away)).toBe(text(start()));
    expect(text(showTerminals(away, LAPTOP, ':term2'))).toContain(':term1 :term2*');
  });

  it('a kept layout leaves out those that are gone', () => {
    const d = go(addTerminal(start(), LAPTOP, ':term1', undefined), (x) => addTerminal(x, LAPTOP, ':term2', ':term1'));
    expect(drop(loadLayout(saveLayout(d), saveRows(d), [':term1']))).toBe(':term1*');
    expect(loadLayout(saveLayout(d), saveRows(d), []).drop).toMatchObject({ tree: null, open: false });
  });
});

describe('a kept layout', () => {
  it('puts files into its code panes, and makes more when there are more', () => {
    expect(text(start(TWO_FILES, ['f1'], ['f2', 'f3']))).toBe('col(row(f1* | f2* f3) | row(:input* | :tests* :console))');
    expect(text(start(TWO_FILES, ['f1']))).toBe('col(f1* | row(:input* | :tests* :console))');
    expect(text(start(DEFAULT_LAYOUT, ['f1'], ['f1']))).toBe('row(:files* | f1* | f1~2* | :console :input* :tests)');
    expect(text(loadLayout(DEFAULT_LAYOUT, []))).toBe('row(:files* | empty | :console :input* :tests)');
  });

  it('keeps the order of a row, with the panels among its files', () => {
    const d = start({ tree: { tabs: ['code'] } }, ['f1', 'f2']);
    d.panes[at(d, 'f1')].tabs.splice(1, 0, ':console');
    d.panes[at(d, 'f1')].front = ':console';
    expect(text(loadLayout(saveLayout(d), saveRows(d)))).toBe('f1 :console* f2');
  });

  it('leaves out what it does not know', () => {
    const odd = {
      tree: { dir: 'row', kids: [{ tabs: [':files', ':radio', 7] }, { tabs: [':files'] }, { tabs: 'x' }, { tabs: ['code'], size: -4 }] },
    };
    expect(text(start(odd as unknown as SavedDock))).toBe('row(:files* | f1*)');
  });
});

// ---------------------------------------------------------------- anything, in any order

/** The same numbers every time. */
function dice(seed: number): (sides: number) => number {
  let s = seed;
  return (sides) => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return Math.floor((s / 2147483648) * sides);
  };
}

function check(d: Dock, k: Desk): void {
  const ids = Object.keys(d.panes) as PaneId[];
  const places = [...panesIn(d.tree), ...panesIn(d.drop.tree), ...d.floating.map((f) => f.pane)];
  expect([...places].sort(), 'every pane is in one place').toEqual([...ids].sort());
  const tabs = ids.flatMap((p) => d.panes[p].tabs);
  expect(new Set(tabs).size, 'every tab is in one pane').toBe(tabs.length);
  const code = panesIn(d.tree).filter((p) => d.panes[p].code);
  expect(code.length, 'there is a pane for code').toBeGreaterThan(0);
  for (const p of ids) {
    const shownHere = shownTabs(d, p);
    if (d.panes[p].tabs.length === 0) expect([d.panes[p].code, code.length], 'an empty pane is the last one for code').toEqual([true, 1]);
    expect(shownHere.length ? shownHere.includes(d.panes[p].front as TabKey) : d.panes[p].front === '', 'the tab in front is shown').toBe(
      true,
    );
  }
  expect(isSeen(d, d.focus), 'the keyboard is in a pane that can be seen').toBe(true);
  expect(d.panes[d.code]?.code).toBe(true);
  expect(d.current !== '', 'a file is the current one while one is open').toBe(tabs.some(isFileTab));
  if (d.current) expect(tabs).toContain(d.current);
  if (d.max) expect(ids).toContain(d.max);

  expect(d.drop.open && !d.drop.tree, 'an empty drop-down is closed').toBe(false);

  const drawn = layOut(d, k);
  const open = [...drawn.panes.values()];
  expect(
    open.some((r) => !r.folded),
    'something is open',
  ).toBe(true);
  // The panes and the gaps between them fill the area exactly.
  const whole = (node: Node, r: { w: number; h: number }): void => {
    if (!isSplit(node)) return;
    const kids = node.kids.flatMap((kid) => drawn.boxes.get(kid) ?? []);
    if (kids.length === 0) return;
    const along = kids.reduce((a, b) => a + (node.dir === 'row' ? b.w : b.h), 0) + 8 * (kids.length - 1);
    expect(along, 'sizes and gaps add up').toBe(node.dir === 'row' ? r.w : r.h);
    for (const kid of node.kids) {
      const b = drawn.boxes.get(kid);
      if (b) whole(kid, b);
    }
  };
  if (!d.max) whole(d.tree, k.box);
  for (const r of open) expect(Math.min(r.w, r.h), 'no pane is without size').toBeGreaterThan(0);

  for (const r of layOutWindows(d, k).values()) {
    const { x, y, w, h } = k.box;
    expect(r.x < x + w - 80 && r.x + r.w > x + 80 && r.y >= y && r.y <= y + h - 60, 'a window can be taken hold of').toBe(true);
  }

  const again = loadLayout(JSON.parse(JSON.stringify(saveLayout(d))), saveRows(d));
  expect([...layOutWindows(again, k).values()], 'the windows too').toEqual([...layOutWindows(d, k).values()]);
  expect(text(again), 'it is the same after a reload').toBe(text(d));
  expect(text(again, again.drop.tree)).toBe(text(d, d.drop.tree));
}

it.each([
  ['a laptop', LAPTOP, 11],
  ['a big screen', SCREEN, 12],
  ['a low window', desk(1350, 560), 13],
])('thousands of changes on %s keep every rule', (_name, k, seed) => {
  const roll = dice(seed);
  const pick = <T>(list: readonly T[]): T => list[roll(list.length)];
  const PANELS: TabKey[] = [':files', ':console', ':input', ':output', ':tests', ':result', ':board', ':term1', ':term2'];
  const SIDES = ['left', 'right', 'bottom', 'top'] as const;
  let d = start();
  for (let step = 0; step < 1500; step++) {
    const ids = Object.keys(d.panes) as PaneId[];
    const tabs = ids.flatMap((p) => shownTabs(d, p));
    const lines = layOut(d, k).dividers;
    const before = JSON.stringify(d);
    const next = [
      () => show(d, k, pick(PANELS)),
      () => hide(d, k, pick(PANELS)),
      () => place(d, k, pick(PANELS.slice(0, 7)), pick(['left', 'right', 'bottom', 'float'] as const)),
      () => place(d, k, pick([':term1', ':term2'] as const), pick(['drop', 'bottom', 'right'] as const)),
      () => open(d, k, `f${1 + roll(5)}` as FileKey),
      () => (tabs.length ? split(d, k, pick(tabs), pick(SIDES), roll(3) === 0).dock : d),
      () =>
        close(
          d,
          k,
          tabs.filter((t) => (isFileTab(t) || t.startsWith(':term')) && roll(3) === 0),
        ),
      () => fold(d, k, pick(ids)),
      () => maximize(d, k, pick(ids)),
      () => focus(d, pick(ids)),
      () => (lines.length ? resize(d, k, pick(lines), roll(1200) - 600) : d),
      () => (lines.length ? even(d, k, pick(lines)) : d),
      () => hideTerminals(d, k),
      () => showTerminals(d, k, pick([':term1', ':term2'] as const)),
      () => {
        const fresh = [':term1', ':term2', ':term3'].filter((t) => !paneOf(d, t as TabKey))[0];
        const near = tabs.find((t) => t.startsWith(':term'));
        return fresh ? addTerminal(d, k, fresh as ':term1', near as ':term1', pick([undefined, 'right', 'bottom'] as const)) : d;
      },
      () => (d.floating.length ? putBack(d, k, pick(d.floating).pane) : d),
      () => focusNext(d, k, pick([1, -1] as const)),
      () => (paneOf(d, ':term1') ? placeTerminals(d, k, ':term1', pick(['drop', 'bottom', 'right', 'float'] as const)) : d),
      () => (roll(4) === 0 ? arrange(d, k, pick(readyMade(2560))) : d),
      () => {
        // As one of someone's own, used at once: nothing moves but what was hidden.
        const own = { name: 'Mine', ...presetOf(d) };
        const same = arrange(d, k, own);
        const views = tabs.filter((t) => isFileTab(t)).length;
        if (views > 0) expect(isSame(presetOf(same), own), `${text(d)} as a layout: ${text(same)}`).toBe(true);
        return roll(4) === 0 ? same : d;
      },
      () => {
        if (d.floating.length === 0) return d;
        const grip = { x: pick([-1, 0, 1] as const), y: pick([-1, 0, 1] as const) };
        return resizeWindow(d, k, pick(d.floating).pane, grip, roll(800) - 400, roll(800) - 400);
      },
      ...[0, 1, 2, 3].map(() => () => {
        // A tab or a whole pane, dragged anywhere; sometimes a part that has no tab.
        const from = pick(ids);
        const all = shownTabs(d, from);
        const part = pick([':output', ':result'] as const);
        const tab = all.length ? pick(all) : part;
        if (!all.length && paneOf(d, tab)) return d;
        const whole = all.length > 1 && roll(4) === 0;
        const held: Held = {
          tabs: whole ? all : [tab],
          front: whole ? (d.panes[from].front as TabKey) : tab,
          from: all.length ? from : '',
          grip: { x: 20, y: 10 },
          width: 90,
        };
        const spot = { x: k.box.x - 20 + roll(k.box.w + 40), y: k.box.y - 20 + roll(k.box.h + 40) };
        const at = [...layOut(d, k).panes, ...layOutWindows(d, k)];
        const rowsNow = new Map(at.map(([p, r]) => [p, shownTabs(d, p).map((t, i) => ({ tab: t, x: r.x + i * 90, w: 88 }))]));
        const to = aim(d, k, held, spot, rowsNow, roll(5) === 0);
        return to ? land(d, k, held, to) : d;
      }),
    ][roll(25)]();
    expect(JSON.stringify(d), 'the old layout is left alone').toBe(before);
    try {
      check(next, k);
    } catch (err) {
      throw new Error(`change ${step}: ${text(d)} → ${text(next)}\n${(err as Error).message}`);
    }
    d = next;
  }
  expect(leaves(d.tree).length).toBeGreaterThan(0);
  expect(placeOf(d, d.code)).toMatch(/code|float/);
});
