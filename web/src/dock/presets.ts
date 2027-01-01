// Whole layouts: the ready-made ones and someone's own. One says where code and panels go, not
// which files or how many terminals: 'code' stands for the open files, ':terminal' for every
// terminal there is.
import { type FileKey, isSplit, type Node, type PaneId, panesIn, type TabKey } from './layout';
import {
  type Desk,
  type Dock,
  DROP_HEIGHT,
  fileOf,
  inDrop,
  isFileTab,
  isTerminal,
  isTextTab,
  kindsOf,
  type Pane,
  paneOf,
  placeOf,
  prune,
  seenTabs,
  setCurrent,
  tidy,
} from './moves';
import { DEFAULT_LAYOUT, loadLayout, type Row, type SavedDock, type SavedNode, saveLayout } from './saved';

export interface Preset {
  name: string;
  tree: SavedNode;
  floating?: SavedDock['floating'];
}

const row = (size: number, ...kids: SavedNode[]): SavedNode => ({ dir: 'row', size, kids });
const col = (size: number, ...kids: SavedNode[]): SavedNode => ({ dir: 'col', size, kids });
/** The first tab is in front. */
const pane = (size: number, ...tabs: string[]): SavedNode => ({ tabs, front: tabs[0], size });

/** From this window width on there's room for everything at once. */
const WIDE = 1900;

/** Sizes are for a window of 1440 × 900. */
const READY: readonly (Preset & { from?: number })[] = [
  { name: 'Default', tree: DEFAULT_LAYOUT.tree },
  {
    name: 'Below',
    tree: row(1, pane(232, ':files'), col(1184, pane(540, 'code'), row(330, pane(470, ':input'), pane(706, ':tests', ':console')))),
  },
  {
    name: 'Cases left',
    tree: row(1, pane(440, ':tests', ':input'), col(976, pane(560, 'code'), pane(308, ':result', ':console'))),
  },
  {
    name: 'Two files',
    tree: col(1, row(520, pane(700, 'code'), pane(700, 'code')), row(342, pane(560, ':input'), pane(856, ':tests', ':console'))),
  },
  {
    name: 'Board',
    tree: row(1, col(740, pane(540, 'code'), pane(322, ':tests', ':console', ':input')), pane(676, ':board')),
  },
  {
    name: 'Everything',
    from: WIDE,
    tree: row(
      1,
      pane(250, ':files'),
      col(
        1400,
        row(960, pane(700, 'code'), pane(700, 'code')),
        row(400, pane(440, ':input'), pane(440, ':console'), pane(500, ':terminal')),
      ),
      col(860, pane(740, ':board'), pane(640, ':tests')),
    ),
  },
];

/** The ready-made ones there's room for in a window this wide. */
export const readyMade = (windowWidth: number): Preset[] => READY.filter((p) => windowWidth >= (p.from ?? 0));

/** The name a new one gets: "Mine", "Mine 2"… */
export function freeName(taken: readonly Preset[]): string {
  for (let n = 1; ; n++) {
    const name = n === 1 ? 'Mine' : `Mine ${n}`;
    if (!taken.some((p) => p.name === name)) return name;
  }
}

// ---------------------------------------------------------------- the layout there is

/** What can be seen now, as a layout to come back to. (The drop-down lies over it, and isn't part of it.) */
export function presetOf(from: Dock): Omit<Preset, 'name'> {
  const d = structuredClone(from);
  d.undo = null;
  const kinds = kindsOf(d);
  let terminals = false;
  for (const id of [...panesIn(d.tree), ...d.floating.map((f) => f.pane)]) {
    const p = d.panes[id];
    const all = (k: TabKey): TabKey => (isTerminal(k) ? (':terminal' as TabKey) : k);
    p.tabs = [...new Set(p.tabs.filter((k) => !d.hidden.includes(k) && !(isTerminal(k) && terminals)).map(all))];
    p.front = p.front && all(p.front);
    terminals ||= p.tabs.some(isTerminal);
    if (kinds.get(id) !== 'gone' && (p.tabs.length > 0 || p.code)) continue;
    d.tree = prune(d.tree, id) ?? d.tree;
    d.floating = d.floating.filter((f) => f.pane !== id);
  }
  d.hidden = [];
  const { tree, floating = [] } = saveLayout(d);
  return { tree, ...(floating.length > 0 ? { floating } : {}) };
}

/** The same panes with the same tabs, whatever their sizes and whichever is in front. */
export function isSame(a: Omit<Preset, 'name'>, b: Omit<Preset, 'name'>): boolean {
  const shape = (n: SavedNode): string =>
    'kids' in n ? `${n.dir}(${n.kids.map(shape).join()})` : `[${[...n.tabs].sort().join()}${n.folded ? '-' : ''}]`;
  const whole = (p: Omit<Preset, 'name'>): string => [p.tree, ...(p.floating ?? [])].map(shape).join('+');
  return whole(a) === whole(b);
}

// ---------------------------------------------------------------- using one

const leavesOf = (n: SavedNode): Extract<SavedNode, { tabs: string[] }>[] => ('kids' in n ? n.kids.flatMap(leavesOf) : [n]);

export const hasTerminal = (p: Preset): boolean =>
  [p.tree, ...(p.floating ?? [])].flatMap(leavesOf).some((l) => l.tabs.includes(':terminal'));

/**
 * Puts everything where a layout has it. Files go into its first code pane that's open, the current one in
 * front; each other code pane gets another file (one that could be seen before comes first), or a
 * second view of the current one. Panels it doesn't name are hidden. Terminals it has no place
 * for wait in the drop-down.
 */
export function arrange(from: Dock, desk: Desk, preset: Preset): Dock {
  const ids = [...panesIn(from.tree), ...panesIn(from.drop.tree), ...from.floating.map((f) => f.pane)];
  const all = ids.flatMap((id) => from.panes[id].tabs);
  const terminals = all.filter(isTerminal).sort((a, b) => Number(a.slice(5)) - Number(b.slice(5)));
  const here = hasTerminal(preset);
  const place = <T extends SavedNode>(n: T): T =>
    'kids' in n
      ? { ...n, kids: n.kids.map(place) }
      : {
          ...n,
          tabs: n.tabs.flatMap((k) => (k === ':terminal' ? terminals : [k])),
          ...(n.front === ':terminal' ? { front: terminals[0] } : {}),
        };
  const leaves = [preset.tree, ...(preset.floating ?? [])].flatMap(leavesOf);
  const spots = leaves.filter((l) => l.tabs.includes('code'));
  const main = spots.find((l) => !l.folded) ?? spots[0];
  const dropped = here ? null : waiting(from, terminals);
  // (Panes count in the order of the tree, the drop-down and the windows.)
  const inTree = leavesOf(preset.tree).length;
  const at = Math.max(0, leaves.indexOf(main));
  const code = at < inTree || !dropped ? at : at + leavesOf(dropped).length;
  const saved: SavedDock = {
    tree: place(preset.tree),
    floating: preset.floating?.map(place),
    focus: code,
    code,
    drop: here ? undefined : { ...from.drop, open: false, full: false, tree: dropped },
  };
  const next = loadLayout(saved, rowsFor(from, all, spots.length, spots.indexOf(main)), terminals);
  const home = here && terminals.length > 0 ? placeOf(next, paneOf(next, terminals[0]) as PaneId) : 'drop';
  next.terminals = home === 'code' || home === 'top' || home === 'float' ? 'drop' : home;
  next.drop.height = from.drop.height || DROP_HEIGHT.usual;
  // (A pane that's folded there has neither.)
  return tidy(from.current ? setCurrent(next, desk, fileOf(from.current)) : next);
}

/** The drop-down with every terminal in it: those in there stay as they are, the others join the last. */
function waiting(from: Dock, terminals: TabKey[]): SavedNode | null {
  const others = terminals.filter((k) => !inDrop(from, paneOf(from, k) as PaneId));
  const { tree } = from.drop;
  if (!tree) return others.length > 0 ? { tabs: others } : null;
  const last = panesIn(tree).at(-1);
  const keep = (n: Node): SavedNode => {
    if (isSplit(n)) return { dir: n.dir, size: n.size, kids: n.kids.map(keep) };
    const { tabs, front }: Pane = from.panes[n.pane];
    return { tabs: n.pane === last ? [...tabs, ...others] : tabs, front, size: n.size };
  };
  return keep(tree);
}

/** Which files go into which of its code panes; `main` is the one for most of them. */
function rowsFor(from: Dock, all: readonly TabKey[], spots: number, main: number): Row[] {
  const current = isTextTab(from.current) ? (from.current as TabKey) : all.find(isTextTab);
  if (!current) return [];
  const taken = new Set<FileKey>();
  /** One view of each file, and every file's changes. */
  const once = [current, ...all].filter((k) => isTextTab(k) && !taken.has(fileOf(k)) && taken.add(fileOf(k)));
  const files = all.filter((k) => once.includes(k) || (isFileTab(k) && !isTextTab(k)));
  const seen = seenTabs(from).map((k) => once.find((o) => isFileTab(k) && fileOf(o) === fileOf(k)));
  const others = [...new Set([...seen, ...once])].filter((k) => k !== undefined && k !== current) as TabKey[];
  const rest: Row[] = [];
  for (let n = 1; n < spots; n++) {
    const file = others.shift();
    let view = 2;
    while ([...once, ...rest.flatMap((r) => r.tabs)].includes(`${fileOf(current)}~${view}`)) view++;
    rest.push({ tabs: [file ?? `${fileOf(current)}~${view}`], front: 0 });
  }
  const moved = rest.flatMap((r) => r.tabs);
  const first = files.filter((k) => !moved.includes(k));
  rest.splice(main, 0, { tabs: first, front: first.indexOf(current) });
  return rest;
}

// ---------------------------------------------------------------- someone's own, from what was kept

const isText = (v: unknown): v is string => typeof v === 'string';

function isNode(v: unknown): v is SavedNode {
  if (typeof v !== 'object' || v === null) return false;
  const n = v as Record<string, unknown>;
  if (Array.isArray(n.kids)) return n.kids.length > 0 && n.kids.every(isNode);
  return Array.isArray(n.tabs) && n.tabs.every(isText);
}

/** Leaves out what can't be made out (the text may be damaged, or from a newer Milli). */
export function readPresets(v: unknown): Preset[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((p: Partial<Preset> | null) => {
    if (!p || !isText(p.name) || !isNode(p.tree)) return [];
    const floating = Array.isArray(p.floating) && p.floating.every(isNode) ? p.floating : [];
    return [{ name: p.name, tree: p.tree, ...(floating.length > 0 ? { floating } : {}) }];
  });
}
