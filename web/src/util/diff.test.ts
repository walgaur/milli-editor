import { describe, expect, it } from 'vitest';
import {
  CONTEXT,
  changedSpan,
  countChanges,
  type DiffLine,
  diffLines,
  type Fold,
  foldLines,
  splitLines,
  splitRows,
  unseenChange,
} from './diff';

/** The old and new texts, put back together from a diff. */
function rebuild(lines: DiffLine[]): { a: string[]; b: string[] } {
  return {
    a: lines.filter((l) => l.kind !== 'add').map((l) => l.text),
    b: lines.filter((l) => l.kind !== 'del').map((l) => l.text),
  };
}

/** A small seeded random generator, so failures repeat. */
function random(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s / 0x7fffffff;
  };
}

describe('splitLines', () => {
  it('treats the final newline as the end of the last line', () => {
    expect(splitLines('a\nb\n')).toEqual(['a', 'b']);
    expect(splitLines('a\nb')).toEqual(['a', 'b']);
    expect(splitLines('')).toEqual([]);
    expect(splitLines('\n')).toEqual(['']);
  });

  it('accepts Windows line ends', () => {
    expect(splitLines('a\r\nb\r\n')).toEqual(['a', 'b']);
  });
});

describe('diffLines', () => {
  it('marks an edited line as deleted and added, with line numbers', () => {
    expect(diffLines(['a', 'b', 'c'], ['a', 'x', 'c'])).toEqual([
      { kind: 'same', old: 1, new: 1, text: 'a' },
      { kind: 'del', old: 2, text: 'b' },
      { kind: 'add', new: 2, text: 'x' },
      { kind: 'same', old: 3, new: 3, text: 'c' },
    ]);
  });

  it('handles empty sides', () => {
    expect(diffLines([], ['a']).map((l) => l.kind)).toEqual(['add']);
    expect(diffLines(['a'], []).map((l) => l.kind)).toEqual(['del']);
    expect(diffLines([], [])).toEqual([]);
  });

  it('finds the smallest diff for a moved line', () => {
    const { added, removed } = countChanges(diffLines(['a', 'b', 'c', 'd'], ['b', 'c', 'd', 'a']));
    expect(added + removed).toBe(2);
  });

  it('always rebuilds both texts, on random edits', () => {
    const rnd = random(7);
    for (let round = 0; round < 200; round++) {
      const a = Array.from({ length: Math.floor(rnd() * 30) }, () => String(Math.floor(rnd() * 6)));
      const b = a.filter(() => rnd() > 0.2);
      for (let k = 0; k < 5; k++) b.splice(Math.floor(rnd() * (b.length + 1)), 0, String(Math.floor(rnd() * 6)));
      expect(rebuild(diffLines(a, b))).toEqual({ a, b });
    }
  });

  it('still rebuilds both texts when they share nothing and are long', () => {
    const a = Array.from({ length: 3000 }, (_, i) => `a${i}`);
    const b = Array.from({ length: 3000 }, (_, i) => `b${i}`);
    expect(rebuild(diffLines(a, b))).toEqual({ a, b });
  });
});

describe('foldLines', () => {
  const same = (n: number): string[] => Array.from({ length: n }, (_, i) => `line ${i}`);

  it(`keeps ${CONTEXT} lines around a change and folds the rest`, () => {
    const a = same(40);
    const b = [...a];
    b[20] = 'changed';
    const items = foldLines(diffLines(a, b), new Set());
    const folds = items.filter((x): x is Fold => 'fold' in x);
    expect(folds).toHaveLength(2);
    expect(folds[0]).toEqual({ fold: true, start: 0, count: 20 - CONTEXT });
    expect(items.filter((x) => !('fold' in x))).toHaveLength(2 * CONTEXT + 2);
  });

  it('opens a fold that was asked for', () => {
    const a = same(40);
    const b = [...a];
    b[20] = 'changed';
    const items = foldLines(diffLines(a, b), new Set([0]));
    expect(items.filter((x) => 'fold' in x)).toHaveLength(1);
  });

  it('never folds a single line', () => {
    const a = same(2 * CONTEXT + 3);
    const b = [...a];
    b[0] = 'x';
    b[b.length - 1] = 'y';
    expect(foldLines(diffLines(a, b), new Set()).some((x) => 'fold' in x)).toBe(false);
  });
});

describe('unseenChange', () => {
  it('names what the lines don’t show', () => {
    expect(unseenChange('a\nb\n', 'a\nb\n')).toBe('');
    expect(unseenChange('a\nb\n', 'a\r\nb\r\n')).toBe('Only the line endings changed, from LF to CRLF.');
    expect(unseenChange('a\r\nb\n', 'a\nb\n')).toBe('Only line endings changed.'); // were mixed
    expect(unseenChange('a\nb', 'a\nb\n')).toBe('Only the newline at the end was added.');
    expect(unseenChange('a\nb\n', 'a\r\nb')).toBe('Only the line endings and the newline at the end changed.');
  });
});

describe('splitRows', () => {
  it('pairs deleted and added lines side by side', () => {
    const rows = splitRows(diffLines(['a', 'b', 'c'], ['x', 'y']));
    expect(rows).toHaveLength(3);
    expect(rows.map((r) => ('fold' in r ? null : [r.left?.text, r.right?.text]))).toEqual([
      ['a', 'x'],
      ['b', 'y'],
      ['c', undefined],
    ]);
  });
});

describe('changedSpan', () => {
  it('finds the part that differs', () => {
    expect(changedSpan('i = bisect_left(t, x)', 'i = bisect_right(t, x)')).toEqual({ old: [11, 14], new: [11, 15] }); // "lef" → "righ": both end in t;
  });

  it('is empty for equal lines', () => {
    expect(changedSpan('abc', 'abc')).toEqual({ old: [3, 3], new: [3, 3] });
  });
});
