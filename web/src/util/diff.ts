// Line diff (Myers' algorithm) and the rows a diff view shows: side by side or in one
// column, with long unchanged stretches folded.

import { splitContent } from './lineEndings';

export type LineKind = 'same' | 'del' | 'add';

export interface DiffLine {
  kind: LineKind;
  /** Line number in the old text (del, same), 1-based. */
  old?: number;
  /** Line number in the new text (add, same), 1-based. */
  new?: number;
  text: string;
}

/** Edits looked for before giving up on a minimal diff (memory grows with its square). */
const MAX_EDITS = 2000;

export function splitLines(text: string): string[] {
  if (text === '') return [];
  const lines = text.split(/\r?\n/);
  if (lines[lines.length - 1] === '') lines.pop(); // the final newline ends the last line
  return lines;
}

/** The lines of `a` and `b`, as kept, deleted (from a) and added (in b). */
export function diffLines(a: string[], b: string[]): DiffLine[] {
  // Common start and end aren't part of the search.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const out: DiffLine[] = [];
  for (let i = 0; i < start; i++) out.push({ kind: 'same', old: i + 1, new: i + 1, text: a[i] });
  const middle = myers(a.slice(start, endA), b.slice(start, endB));
  for (const op of middle) {
    if (op.kind === 'same') out.push({ kind: 'same', old: op.i + start + 1, new: op.j + start + 1, text: a[op.i + start] });
    else if (op.kind === 'del') out.push({ kind: 'del', old: op.i + start + 1, text: a[op.i + start] });
    else out.push({ kind: 'add', new: op.j + start + 1, text: b[op.j + start] });
  }
  for (let i = endA, j = endB; i < a.length; i++, j++) out.push({ kind: 'same', old: i + 1, new: j + 1, text: a[i] });
  return out;
}

interface Op {
  kind: LineKind;
  i: number;
  j: number;
}

/** Myers' shortest edit script; past MAX_EDITS, everything is replaced (still correct). */
function myers(a: string[], b: string[]): Op[] {
  const n = a.length;
  const m = b.length;
  if (n === 0) return b.map((_, j) => ({ kind: 'add', i: 0, j }));
  if (m === 0) return a.map((_, i) => ({ kind: 'del', i, j: 0 }));
  const max = Math.min(n + m, MAX_EDITS);
  const offset = max + 1;
  let v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice());
    const next = v.slice();
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]) ? v[offset + k + 1] : v[offset + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      next[offset + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
    v = next;
    if (found >= 0) break;
  }
  if (found < 0) {
    // Too different: the old lines out, the new ones in.
    return [...a.map((_, i): Op => ({ kind: 'del', i, j: 0 })), ...b.map((_, j): Op => ({ kind: 'add', i: n, j }))];
  }
  // Walk back through the trace.
  const ops: Op[] = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d--) {
    const vd = trace[d];
    const k = x - y;
    const down = k === -d || (k !== d && vd[offset + k - 1] < vd[offset + k + 1]);
    const prevK = down ? k + 1 : k - 1;
    const prevX = vd[offset + prevK];
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      x--;
      y--;
      ops.push({ kind: 'same', i: x, j: y });
    }
    if (down) {
      y--;
      ops.push({ kind: 'add', i: x, j: y });
    } else {
      x--;
      ops.push({ kind: 'del', i: x, j: y });
    }
  }
  while (x > 0 && y > 0) {
    x--;
    y--;
    ops.push({ kind: 'same', i: x, j: y });
  }
  return ops.reverse();
}

// ---------------------------------------------------------------- rows

/** A side-by-side row: the old line on the left, the new one on the right. */
export interface SplitRow {
  left?: DiffLine;
  right?: DiffLine;
}

/** Folded unchanged lines: `count` lines starting at `start` (index into the lines). */
export interface Fold {
  fold: true;
  start: number;
  count: number;
}

/** Lines kept around each change. */
export const CONTEXT = 3;

/**
 * The lines to show, folding unchanged stretches longer than twice the context (except
 * those listed in `open`, by start index).
 */
export function foldLines(lines: DiffLine[], open: Set<number>): (DiffLine | Fold)[] {
  const out: (DiffLine | Fold)[] = [];
  let i = 0;
  while (i < lines.length) {
    if (lines[i].kind !== 'same') {
      out.push(lines[i++]);
      continue;
    }
    let j = i;
    while (j < lines.length && lines[j].kind === 'same') j++;
    const first = i === 0;
    const last = j === lines.length;
    const keepBefore = first ? 0 : CONTEXT;
    const keepAfter = last ? 0 : CONTEXT;
    const hidden = j - i - keepBefore - keepAfter;
    const foldStart = i + keepBefore;
    if (hidden > 1 && !open.has(foldStart)) {
      for (let k = i; k < foldStart; k++) out.push(lines[k]);
      out.push({ fold: true, start: foldStart, count: hidden });
      for (let k = j - keepAfter; k < j; k++) out.push(lines[k]);
    } else {
      for (let k = i; k < j; k++) out.push(lines[k]);
    }
    i = j;
  }
  return out;
}

/** Side-by-side rows: deleted and added runs are paired line by line. */
export function splitRows(items: (DiffLine | Fold)[]): (SplitRow | Fold)[] {
  const rows: (SplitRow | Fold)[] = [];
  let i = 0;
  while (i < items.length) {
    const item = items[i];
    if ('fold' in item) {
      rows.push(item);
      i++;
      continue;
    }
    if (item.kind === 'same') {
      rows.push({ left: item, right: item });
      i++;
      continue;
    }
    const dels: DiffLine[] = [];
    const adds: DiffLine[] = [];
    while (i < items.length && !('fold' in items[i]) && (items[i] as DiffLine).kind === 'del') dels.push(items[i++] as DiffLine);
    while (i < items.length && !('fold' in items[i]) && (items[i] as DiffLine).kind === 'add') adds.push(items[i++] as DiffLine);
    for (let k = 0; k < Math.max(dels.length, adds.length); k++) rows.push({ left: dels[k], right: adds[k] });
  }
  return rows;
}

/**
 * The changed part of a changed line: what's left once the common start and end are
 * taken off (for highlighting it within the line).
 */
export function changedSpan(oldText: string, newText: string): { old: [number, number]; new: [number, number] } {
  let s = 0;
  while (s < oldText.length && s < newText.length && oldText[s] === newText[s]) s++;
  let eo = oldText.length;
  let en = newText.length;
  while (eo > s && en > s && oldText[eo - 1] === newText[en - 1]) {
    eo--;
    en--;
  }
  return { old: [s, eo], new: [s, en] };
}

/**
 * What differs between two texts whose lines are all the same, as a sentence ("" = nothing):
 * the line endings, or the newline at the very end.
 */
export function unseenChange(a: string, b: string): string {
  if (a === b) return '';
  const [was, is] = [splitContent(a), splitContent(b)];
  const newline = was.text !== is.text;
  if (was.ending === is.ending && newline) return `Only the newline at the end was ${is.text.endsWith('\n') ? 'added' : 'removed'}.`;
  if (newline) return 'Only the line endings and the newline at the end changed.';
  return was.ending === is.ending ? 'Only line endings changed.' : `Only the line endings changed, from ${was.ending} to ${is.ending}.`;
}

export function countChanges(lines: DiffLine[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const l of lines) {
    if (l.kind === 'add') added++;
    else if (l.kind === 'del') removed++;
  }
  return { added, removed };
}
