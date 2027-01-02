// A layout as it's kept: the tree with its panes' tabs in place, and panes named by their number.
// It says where code goes ('code'), not which files: those belong to the folder (Row).
import { type FileKey, isSplit, type Node, type PaneId, panesIn, shapeOf, type TabKey } from './layout';
import { type Dock, DROP_HEIGHT, fileOf, isFileTab, isTerminal, type Place, prune, seenTabs, tidy, type Undo } from './moves';
import { PANELS } from './panels';

interface SavedPane {
  tabs: string[];
  front?: string;
  hidden?: string[];
  size?: number;
  folded?: boolean;
}
interface SavedSplit {
  dir: 'row' | 'col';
  kids: SavedNode[];
  size?: number;
}
export type SavedNode = SavedPane | SavedSplit;
/** What the board moved: a pane that's gone for now, with its tabs, or the number of one that's there. */
type SavedUndoNode =
  | (SavedPane & { size: number })
  | { is: number; back?: string[]; front?: string; size: number }
  | { dir: 'row' | 'col'; kids: SavedUndoNode[]; size: number };

/** Panes are numbered in the order of the tree, then the drop-down's, then the floating ones. */
export interface SavedDock {
  tree: SavedNode;
  drop?: { tree: SavedNode | null; open?: boolean; height?: number; full?: boolean };
  /** Where the first terminal goes. */
  terminals?: string;
  floating?: (SavedPane & { x: number; y: number; w: number; h: number; of: { w: number; h: number }; home: string })[];
  focus?: number;
  code?: number;
  max?: number | null;
  undo?: { tree: SavedUndoNode; into: number } | { widened: number; size: number } | null;
}

/** The tabs of one code pane, in their order, its panels among them. */
export interface Row {
  tabs: TabKey[];
  front: number;
}

/** What someone sees who never changed anything. Sizes are for a window of 1440 × 900. */
export const DEFAULT_LAYOUT: SavedDock = {
  tree: {
    dir: 'row',
    kids: [
      { tabs: [':files'], size: 232 },
      { tabs: ['code'], size: 744 },
      { tabs: [':console', ':input', ':tests'], front: ':input', size: 424 },
    ],
  },
  focus: 1,
  code: 1,
};

/** A terminal as it's kept: the shell it shows, and where to start another one once that's gone. */
export interface SavedTerminal {
  /** Its tab is ":term<id>". */
  id: number;
  session: string;
  cwd: string;
  /** The name someone gave it ('' = named after what runs in it). */
  name: string;
  /** What ran in it: its tab says so until the shell is heard from again. */
  title?: string;
}

interface OldTerminalPane {
  session?: string;
  cwd?: string;
  children?: OldTerminalPane[];
}

/** What an older Milli knew of its layout, as it was in its state.toml (internal/settings/layout.go). */
export interface OldLayout {
  explorer_width?: number;
  explorer_hidden?: boolean;
  io_panel_width?: number;
  io_panel_collapsed?: boolean;
  io_mode?: string;
  test_cases?: boolean;
  /** Its tabs, each one terminal or a few split. */
  terminal?: { open?: boolean; dropdown_height?: number; panel_height?: number; tabs?: { name?: string; root: OldTerminalPane }[] };
  /** How it opened: "dropdown", or "panel" (also for who never opened one). */
  terminal_mode?: string;
}

/** The terminals it had, each with a tab of its own. */
export function oldTerminals(old: OldLayout): SavedTerminal[] {
  const inside = (p: OldTerminalPane): OldTerminalPane[] => p.children?.flatMap(inside) ?? [p];
  const all = (old.terminal?.tabs ?? []).flatMap((t) => inside(t.root).map((p, i) => ({ ...p, name: i === 0 ? (t.name ?? '') : '' })));
  return all.map(({ session = '', cwd = '', name }, i) => ({ id: i + 1, session, cwd, name }));
}

/**
 * The layout someone had before panels could be moved: Files, the code, the run panel's three, and
 * the terminals in the drop-down or in a panel under the code.
 */
export function fromOld(old: OldLayout): SavedDock {
  const tabs = oldTerminals(old).map((t) => `:term${t.id}`);
  const below = tabs.length > 0 && old.terminal_mode !== 'dropdown';
  const { open = false, dropdown_height: height, panel_height: panelHeight } = old.terminal ?? {};
  const code: SavedNode = { tabs: ['code'], size: 744 };
  return {
    drop: { tree: below || tabs.length === 0 ? null : { tabs }, open, height },
    terminals: below ? 'bottom' : 'drop',
    tree: {
      dir: 'row',
      kids: [
        { tabs: [':files'], size: old.explorer_width || 232, ...(old.explorer_hidden ? { hidden: [':files'] } : {}) },
        below
          ? {
              dir: 'col',
              size: 744,
              kids: [
                { ...code, size: 540 },
                { tabs, size: panelHeight, ...(open ? {} : { hidden: tabs }) },
              ],
            }
          : code,
        {
          tabs: [':console', ':input', ':tests'],
          front: old.io_mode === 'console' ? ':console' : old.test_cases ? ':tests' : ':input',
          size: old.io_panel_width || 424,
          ...(old.io_panel_collapsed ? { folded: true } : {}),
        },
      ],
    },
    focus: 1,
    code: 1,
  };
}

/**
 * For a narrow window: one column, the code over every other panel that's there. Files stands
 * beside it, or not at all (a phone has it in a drawer). The drop-down stays what it is.
 */
export function oneColumn(d: Dock, files: boolean): SavedDock {
  const all = [...new Set([...order(d).flatMap((p) => d.panes[p].tabs), ':console', ':input', ':tests'])];
  const dropped = panesIn(d.drop.tree).flatMap((p) => d.panes[p].tabs);
  const panels = all.filter((k) => k[0] === ':' && k !== ':files' && !dropped.includes(k as TabKey) && !d.hidden.includes(k as TabKey));
  const front = seenTabs(d).find((k) => panels.includes(k)) ?? ':input';
  const column: SavedNode = {
    dir: 'col',
    kids: [
      { tabs: ['code'], size: 620 },
      { tabs: panels, front, size: 380 },
    ],
  };
  const tree: SavedNode = files ? { dir: 'row', kids: [{ tabs: [':files'], size: 180 }, column] } : column;
  const code = files ? 1 : 0;
  const { open, height, full } = d.drop;
  const shown = seenTabs(d).find((k) => dropped.includes(k));
  const drop = dropped.length > 0 ? { tabs: dropped, front: shown } : null;
  return { tree, drop: { tree: drop, open, height, full }, terminals: d.terminals, focus: code, code };
}

const order = (d: Dock): PaneId[] => [...panesIn(d.tree), ...panesIn(d.drop.tree), ...d.floating.map((f) => f.pane)];

// ---------------------------------------------------------------- keeping it

export function saveLayout(d: Dock): SavedDock {
  const all = order(d);
  const number = (p: PaneId | ''): number => all.indexOf(p as PaneId);
  const pane = (id: PaneId): SavedPane => {
    const { tabs, front, code } = d.panes[id];
    const names = [...new Set(tabs.map((k) => (isFileTab(k) ? 'code' : k)))];
    if (code && !names.includes('code')) names.push('code');
    const hidden = tabs.filter((k) => d.hidden.includes(k));
    return {
      tabs: names,
      front: isFileTab(front) || front === '' ? 'code' : front,
      ...(hidden.length > 0 ? { hidden } : {}),
    };
  };
  const node = (n: Node): SavedNode =>
    isSplit(n)
      ? { dir: n.dir, size: Math.round(n.size), kids: n.kids.map(node) }
      : { ...pane(n.pane), size: Math.round(n.size), ...(n.folded ? { folded: true } : {}) };
  return {
    tree: node(d.tree),
    drop: { ...d.drop, tree: d.drop.tree && node(d.drop.tree) },
    terminals: d.terminals,
    floating: d.floating.map(({ pane: id, ...at }) => ({ ...pane(id), ...at })),
    focus: number(d.focus),
    code: number(d.code),
    max: d.max ? number(d.max) : null,
    undo: saveUndo(d, number),
  };
}

function saveUndo(d: Dock, number: (p: PaneId) => number): SavedDock['undo'] {
  const { undo } = d;
  if (!undo) return null;
  if ('widened' in undo) return d.panes[undo.widened] ? { widened: number(undo.widened), size: undo.size } : null;
  if (undo.shape !== shapeOf(d.tree)) return null; // rearranged since: nothing would be put back
  const node = (n: Node): SavedUndoNode => {
    const size = Math.round(n.size);
    if (isSplit(n)) return { dir: n.dir, size, kids: n.kids.map(node) };
    const home = undo.home.find((h) => h.pane === n.pane);
    if (!home) return { is: number(n.pane), size };
    if (home.pane === undo.into) return { is: number(n.pane), back: home.tabs, front: home.front, size };
    return { tabs: home.tabs, front: home.front, size };
  };
  return { tree: node(undo.tree), into: number(undo.into) };
}

/** The tabs of the panes with code, in the layout's order: none for an empty one, when a window has the files. */
export function saveRows(d: Dock): Row[] {
  const rows = order(d).flatMap((id) => {
    const { tabs, front, code } = d.panes[id];
    if (!code) return [];
    return [tabs.some(isFileTab) ? { tabs, front: front ? tabs.indexOf(front) : -1 } : { tabs: [], front: -1 }];
  });
  return rows.some((r) => r.tabs.length > 0) ? rows : [];
}

// ---------------------------------------------------------------- putting it back

const size = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 300);
const number = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const PLACES: readonly Place[] = ['left', 'right', 'bottom', 'drop'];
const isPanelTab = (k: unknown): k is TabKey => typeof k === 'string' && k[0] === ':' && (k.slice(1) in PANELS || /^:term\d+$/.test(k));

/**
 * A layout from what was kept, with the files that are open. The first row goes into the first
 * code pane and so on; rows left over get panes of their own beside the last one. What can't be
 * made out is left out (the text may be from a newer Milli, or damaged), and so are terminals
 * that aren't among `terminals`.
 */
export function loadLayout(saved: SavedDock, rows: readonly Row[], terminals?: readonly TabKey[]): Dock {
  const height = Number(saved.drop?.height) || DROP_HEIGHT.usual;
  const d: Dock = {
    panes: {},
    tree: { pane: 'g1', size: 1 },
    drop: {
      tree: null,
      open: saved.drop?.open === true,
      height: Math.min(DROP_HEIGHT.most, Math.max(DROP_HEIGHT.least, height)),
      full: saved.drop?.full === true,
    },
    terminals: PLACES.find((p) => p === saved.terminals) ?? 'drop',
    floating: [],
    hidden: [],
    focus: 'g1',
    code: 'g1',
    current: '',
    max: '',
    undo: null,
  };
  const placed = new Set<TabKey>();
  const waiting = [...rows];
  let count = 0;
  const add = (tabs: TabKey[], front: TabKey | '', code: boolean): PaneId => {
    const id: PaneId = `g${++count}`;
    d.panes[id] = { tabs, front: front && tabs.includes(front) ? front : (tabs[0] ?? ''), code };
    return id;
  };
  const pane = (p: SavedPane): PaneId => {
    const names = Array.isArray(p.tabs) ? p.tabs : [];
    const panels = names.filter(isPanelTab).filter((k) => !placed.has(k) && !(terminals && isTerminal(k) && !terminals.includes(k)));
    for (const k of panels) placed.add(k);
    for (const k of p.hidden ?? []) if (panels.includes(k as TabKey)) d.hidden.push(k as TabKey);
    const row = names.includes('code') ? waiting.shift() : undefined;
    if (!row) return add(panels, (p.front as TabKey) ?? '', names.includes('code'));
    // The row knows the order; panels it doesn't name stand where the layout has them.
    const files = withViews(row.tabs.filter((k) => isFileTab(k) || panels.includes(k)));
    const missing = panels.filter((k) => !files.includes(k));
    const first = names[0] === 'code' ? [...files, ...missing] : [...missing, ...files];
    const inFront = p.front && p.front !== 'code' ? (p.front as TabKey) : files[row.front];
    const fallback = files.find(isFileTab) ?? '';
    return add(first, inFront && first.includes(inFront) ? inFront : fallback, true);
  };
  const taken = new Set<TabKey>();
  function withViews(tabs: TabKey[]): TabKey[] {
    return tabs.map((k) => {
      let key = k;
      for (let n = 2; taken.has(key) && !k.endsWith('^'); n++) key = `${fileOf(k) as FileKey}~${n}`;
      taken.add(key);
      return key;
    });
  }
  const node = (n: SavedNode): Node => {
    if ('kids' in n && Array.isArray(n.kids)) {
      if (n.kids.length === 1) return node(n.kids[0]);
      return { dir: n.dir === 'col' ? 'col' : 'row', size: size(n.size), kids: n.kids.map(node) };
    }
    return { pane: pane(n as SavedPane), size: size(n.size), ...('folded' in n && n.folded ? { folded: true as const } : {}) };
  };
  d.tree = node(saved.tree);
  if (saved.drop?.tree) d.drop.tree = node(saved.drop.tree);
  for (const f of saved.floating ?? []) {
    d.floating.push({
      pane: pane(f),
      ...{ x: number(f.x), y: number(f.y), w: size(f.w), h: size(f.h) },
      of: { w: size(f.of?.w), h: size(f.of?.h) },
      home: PLACES.find((p) => p === f.home) ?? 'right',
    });
  }
  const all = order(d);
  const at = (n: unknown): PaneId | undefined => (typeof n === 'number' ? all[n] : undefined);
  d.focus = at(saved.focus) ?? all[0];
  d.code = at(saved.code) ?? all[0];
  d.max = at(saved.max) ?? '';
  const more = waiting.filter((r) => r.tabs.some(isFileTab));
  if (more.length === 0) d.undo = loadUndo(saved.undo, at, () => `g${++count}`);

  const before = Object.keys(d.panes).length;
  const done = tidy(d);
  if (Object.keys(done.panes).length !== before)
    done.undo = null; // a pane it counts on is gone
  else if (done.undo && 'shape' in done.undo) done.undo.shape = shapeOf(done.tree);
  for (const row of more) addRow(done, withViews(row.tabs.filter(isFileTab)), row.front);
  return more.length > 0 ? tidy(done) : done;

  /** One more code pane, to the right of the last one. */
  function addRow(to: Dock, tabs: TabKey[], front: number): void {
    const last = panesIn(to.tree)
      .filter((p) => to.panes[p].code)
      .at(-1);
    const id = add(tabs, tabs[front] ?? tabs[0], true);
    const insert = (n: Node): Node => {
      if (isSplit(n)) return { ...n, kids: n.kids.map(insert) };
      if (n.pane !== last) return n;
      return {
        dir: 'row',
        size: n.size,
        kids: [
          { ...n, size: 500 },
          { pane: id, size: 500 },
        ],
      };
    };
    to.tree = prune(insert(to.tree), 'g0') ?? to.tree; // (a row in a row is one row)
  }
}

function loadUndo(saved: SavedDock['undo'], at: (n: unknown) => PaneId | undefined, fresh: () => PaneId): Undo | null {
  if (!saved) return null;
  if ('widened' in saved) {
    const widened = at(saved.widened);
    return widened ? { widened, size: size(saved.size) } : null;
  }
  const into = at(saved.into);
  const home: Extract<Undo, { home: unknown }>['home'] = [];
  let whole = into !== undefined;
  const node = (n: SavedUndoNode): Node => {
    if ('kids' in n) return { dir: n.dir, size: size(n.size), kids: n.kids.map(node) };
    const pane = 'is' in n ? at(n.is) : fresh();
    const tabs = ('tabs' in n ? n.tabs : 'back' in n ? n.back : undefined)?.filter(isPanelTab);
    if (pane && tabs) home.push({ pane, tabs, front: (n as SavedPane).front as TabKey | '' });
    if (!pane) whole = false;
    return { pane: pane ?? 'g0', size: size(n.size) };
  };
  const tree = node(saved.tree);
  return whole && into ? { tree, into, home, shape: '' } : null;
}
