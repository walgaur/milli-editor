// The dock's geometry: a tree of splits whose leaves are panes, worked out into a rectangle for
// each pane and the dividers between them. Nothing here touches the page or changes a layout
// (moves.ts does that).
import type { PanelId } from './panels';

export type PaneId = `g${number}`;

/**
 * What a tab shows. A file's tab is its id ("f7"); another view of it "f7~2"; its changes
 * "f7^". A panel's is ":input", a terminal's ":term3".
 */
export type FileKey = `f${number}`;
export type PanelKey = `:${PanelId}`;
export type TerminalKey = `:term${number}`;
export type TabKey = FileKey | `${FileKey}~${number}` | `${FileKey}^` | PanelKey | TerminalKey;

export interface Leaf {
  pane: PaneId;
  /** Pixels along the direction its parent is cut in. */
  size: number;
  folded?: true;
}
export interface Split {
  dir: 'row' | 'col';
  size: number;
  kids: Node[];
}
export type Node = Leaf | Split;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** What a pane holds, as far as its size goes. gone: nothing that's shown, so it takes no room. */
export type Kind = 'code' | 'board' | 'files' | 'panel' | 'gone';
export type Kinds = ReadonlyMap<PaneId, Kind>;

/** A pane on screen. folded: only its names show, beside each other or (in a row) upright. */
export interface Placed extends Rect {
  folded: '' | 'across' | 'upright';
  /** It can be folded or opened: something else stays open beside it. */
  foldable: boolean;
}

/** The gap between two neighbours, which resizes the nearest open one on each side. */
export interface Divider extends Rect {
  dir: 'row' | 'col';
  /** Where its split is in the tree: the place of each child on the way down. */
  path: number[];
  /** The two children it resizes. */
  before: number;
  after: number;
}

export interface Spread {
  panes: Map<PaneId, Placed>;
  dividers: Divider[];
  /** Where each part of the tree ended up. */
  boxes: Map<Node, Rect>;
}

export const GAP = 8;
/** The least sizes. A pane with only Files may be narrower, one with code must be wider. */
const LEAST_WIDTH: Record<Kind, number> = { code: 330, board: 300, files: 180, panel: 200, gone: 0 };
const LEAST_HEIGHT = 104;
export const FILES_WIDTH = 232;

export const isSplit = (n: Node): n is Split => 'kids' in n;

export function leaves(n: Node | null): Leaf[] {
  if (!n) return [];
  return isSplit(n) ? n.kids.flatMap(leaves) : [n];
}

export function panesIn(n: Node | null): PaneId[] {
  return leaves(n).map((l) => l.pane);
}

const isGone = (n: Node, kinds: Kinds): boolean => panesIn(n).every((p) => kinds.get(p) === 'gone');
const isFolded = (n: Node): boolean => !isSplit(n) && n.folded === true;
const sum = (numbers: readonly number[]): number => numbers.reduce((a, b) => a + b, 0);

/** Code and the board take the room that's left; the others keep their size. */
const stretches = (n: Node, kinds: Kinds): boolean => panesIn(n).some((p) => kinds.get(p) === 'code' || kinds.get(p) === 'board');

/** The least a part of the tree needs along `dir`. `row` is how high a row of tabs is. */
export function least(n: Node, dir: 'row' | 'col', kinds: Kinds, row: number): number {
  if (!isSplit(n)) return dir === 'row' ? LEAST_WIDTH[kinds.get(n.pane) ?? 'panel'] : LEAST_HEIGHT;
  const all = n.kids.filter((k) => !isGone(k, kinds)).map((k) => (n.dir === dir && isFolded(k) ? row : least(k, dir, kinds, row)));
  return n.dir === dir ? sum(all) + GAP * (all.length - 1) : Math.max(0, ...all);
}

/** The sizes of a split's children in `length` pixels (0 for one that isn't shown). */
function solve(split: Split, length: number, kinds: Kinds, row: number): number[] {
  const sizes = split.kids.map(() => 0);
  const seen = split.kids.flatMap((k, i) => (isGone(k, kinds) ? [] : [i]));
  const open = seen.filter((i) => !isFolded(split.kids[i]));
  if (open.length === 0 && seen.length > 0) open.push(seen[seen.length - 1]); // something always is
  for (const i of seen) if (!open.includes(i)) sizes[i] = row;
  const room = length - GAP * (seen.length - 1) - sum(sizes);

  const kids = open.map((i) => split.kids[i]);
  const onlyFiles = (k: Node): boolean => panesIn(k).every((p) => kinds.get(p) === 'files' || kinds.get(p) === 'gone');
  let flexible = kids.map((k) => stretches(k, kinds));
  if (!flexible.includes(true)) flexible = kids.map((k) => !onlyFiles(k));
  if (!flexible.includes(true)) flexible = kids.map(() => true);

  let needs = kids.map((k) => least(k, split.dir, kinds, row));
  if (sum(needs) > room) needs = needs.map((n) => (n * room) / sum(needs));

  // The fixed ones keep their size, unless the others would get less than they need.
  const fixed = sum(kids.map((k, i) => (flexible[i] ? 0 : k.size)));
  const shares = sum(kids.map((k, i) => (flexible[i] ? k.size : 0))) || 1;
  const needed = sum(needs.filter((_, i) => flexible[i]));
  const squeeze = fixed > 0 ? Math.min(1, Math.max(0, room - needed) / fixed) : 1;
  const rest = room - fixed * squeeze;
  const out = kids.map((k, i) => (flexible[i] ? (rest * k.size) / shares : k.size * squeeze));

  // Whoever has less than it needs takes it from whoever has the most to spare.
  for (let round = 0; round < 3; round++) {
    for (let i = 0; i < out.length; i++) {
      const lack = needs[i] - out[i];
      if (lack <= 0.5) continue;
      const spare = out.map((v, j) => v - needs[j]);
      const richest = spare.indexOf(Math.max(...spare));
      if (richest === i) continue;
      out[i] += lack;
      out[richest] -= lack;
    }
  }
  // Whole pixels; the last one takes the rounding.
  let used = 0;
  open.forEach((at, i) => {
    sizes[at] = i === open.length - 1 ? room - used : Math.round(out[i]);
    used += sizes[at];
  });
  return sizes;
}

/** Lays a tree out in a box. */
export function spread(tree: Node | null, box: Rect, kinds: Kinds, row: number): Spread {
  const panes = new Map<PaneId, Placed>();
  const dividers: Divider[] = [];
  const boxes = new Map<Node, Rect>();

  function walk(n: Node, r: Rect, path: number[], parent: Split | null): void {
    boxes.set(n, r);
    if (!isSplit(n)) {
      if (kinds.get(n.pane) === 'gone') return;
      const open = parent ? parent.kids.filter((k) => !isGone(k, kinds) && !isFolded(k)).length : 1;
      const folded = n.folded && parent && open > 0 ? (parent.dir === 'row' ? 'upright' : 'across') : '';
      panes.set(n.pane, { ...r, folded, foldable: parent !== null && (n.folded === true || open > 1) });
      return;
    }
    const across = n.dir === 'row';
    const sizes = solve(n, across ? r.w : r.h, kinds, row);
    const seen = n.kids.flatMap((k, i) => (isGone(k, kinds) ? [] : [i]));
    let at = across ? r.x : r.y;
    seen.forEach((i, place) => {
      const size = sizes[i];
      walk(n.kids[i], across ? { ...r, x: at, w: size } : { ...r, y: at, h: size }, [...path, i], n);
      at += size;
      if (place === seen.length - 1) return;
      // Folded ones in between go along; beside a folded end, that end.
      const openOf = (list: number[]): number => list.find((k) => !isFolded(n.kids[k])) ?? list[0];
      const before = openOf(seen.slice(0, place + 1).reverse());
      const after = openOf(seen.slice(place + 1));
      dividers.push({ ...r, ...(across ? { x: at, w: GAP } : { y: at, h: GAP }), dir: n.dir, path, before, after });
      at += GAP;
    });
  }
  if (tree && !isGone(tree, kinds)) walk(tree, box, [], null);
  return { panes, dividers, boxes };
}

/** A part of the tree, with the split it's in and its place there. */
export interface Found {
  node: Node;
  parent: Split | null;
  at: number;
}

export function find(tree: Node | null, test: (n: Node) => boolean, parent: Split | null = null, at = 0): Found | null {
  if (!tree) return null;
  if (test(tree)) return { node: tree, parent, at };
  if (!isSplit(tree)) return null;
  for (const [i, kid] of tree.kids.entries()) {
    const hit = find(kid, test, tree, i);
    if (hit) return hit;
  }
  return null;
}

export const findPane = (tree: Node | null, pane: PaneId): Found | null => find(tree, (n) => !isSplit(n) && n.pane === pane);

/** The smallest part of the tree that holds all of these panes. */
export function blockOf(tree: Node, panes: readonly PaneId[]): Found {
  let hit: Found = { node: tree, parent: null, at: 0 };
  for (;;) {
    const { node } = hit;
    if (!isSplit(node)) return hit;
    const at = node.kids.findIndex((k) => panes.every((p) => panesIn(k).includes(p)));
    if (at < 0) return hit;
    hit = { node: node.kids[at], parent: node, at };
  }
}

/** How a tree is cut and which pane is where, sizes aside. */
export function shapeOf(n: Node | null): string {
  if (!n) return '';
  return isSplit(n) ? `${n.dir}(${n.kids.map(shapeOf).join()})` : n.pane;
}
