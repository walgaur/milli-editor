// What a wrong answer's view shows, line by line (drawing it needs a page; these rows don't).
import { expect, it } from 'vitest';
import { compareOutput, MAX_MARKED_LINES } from '../util/compare';
import { diffRows } from './caseLines';

const rows = (actual: string, expected: string) => diffRows(actual, expected, compareOutput(actual, expected));
const text = (n: number, line = (i: number) => `e${i}`) => Array.from({ length: n }, (_, i) => line(i)).join('\n');

it('shares the lines that match, and shows both where they differ', () => {
  expect(rows('1\n2\n3', '1\nx\n3').map((r) => (r.kind === 'more' ? r : [r.kind, r.line, r.text]))).toEqual([
    ['same', 0, '1'],
    ['exp', 1, 'x'],
    ['got', 1, '2'],
    ['same', 2, '3'],
  ]);
});

it('stops after the last line it marks, and says how many more differ', () => {
  const all = rows('e0', text(MAX_MARKED_LINES + 501));
  expect(all.filter((r) => r.kind === 'exp')).toHaveLength(MAX_MARKED_LINES);
  expect(all.filter((r) => r.kind === 'same')).toHaveLength(1);
  expect(all.at(-1)).toEqual({ kind: 'more', count: 500 });
});

it('shows every line when all that differ are marked', () => {
  const all = rows(`${text(MAX_MARKED_LINES, (i) => `a${i}`)}\nend`, `${text(MAX_MARKED_LINES)}\nend`);
  expect(all.at(-1)).toMatchObject({ kind: 'same', text: 'end' });
});
