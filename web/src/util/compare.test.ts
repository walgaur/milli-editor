import { describe, expect, it } from 'vitest';
import { compareOutput, MAX_MARKED_LINES, normalizedLines } from './compare';

describe('normalizedLines', () => {
  it('ignores what judges ignore: \\r, trailing blanks and empty lines at the end', () => {
    expect(normalizedLines('1 2 \r\n3\t\n\n\n')).toEqual(['1 2', '3']);
  });

  it('keeps leading spaces and empty lines in the middle', () => {
    expect(normalizedLines('  a\n\nb')).toEqual(['  a', '', 'b']);
  });

  it('takes no longer for very long runs of spaces inside a line', () => {
    const wide = `${' '.repeat(200_000)}x`; // about 25 s when each space was tried in turn
    const from = performance.now();
    expect(normalizedLines(`${wide} \t\n`)).toEqual([wide]);
    expect(performance.now() - from).toBeLessThan(1000);
  });
});

describe('compareOutput', () => {
  it('passes when only line ends and trailing space differ', () => {
    const c = compareOutput('6 \r\n', '6\n');
    expect(c.pass).toBe(true);
    expect(c.summary).toBe('');
    expect(c.first).toBeNull();
  });

  it('reports the first differing line and where it differs', () => {
    const c = compareOutput('1\n22\n3\n', '1\n25\n3\n');
    expect(c.pass).toBe(false);
    expect(c.differing).toBe(1);
    expect(c.first?.line).toBe(1);
    expect(c.first?.actual).toEqual({ start: 1, end: 2 });
    expect(c.summary).not.toBe('');
  });

  it('counts missing lines as differing', () => {
    const c = compareOutput('1\n', '1\n2\n3\n');
    expect(c.differing).toBe(2);
    expect(c.first?.actual).toBeNull();
  });

  it('an empty expected output expects no output', () => {
    const c = compareOutput('7 8 9\n', '');
    expect(c.pass).toBe(false);
    expect(c.differing).toBe(1);
    expect(c.first?.line).toBe(0);
    expect(c.first?.expected).toBeNull(); // nothing was expected there
    expect(compareOutput('', '').pass).toBe(true);
    expect(compareOutput('\n\n', '').pass).toBe(true); // trailing empty lines don't count
  });

  it(`marks at most ${MAX_MARKED_LINES} lines but counts them all`, () => {
    const n = MAX_MARKED_LINES + 50;
    const c = compareOutput('a\n'.repeat(n), 'b\n'.repeat(n));
    expect(c.marked.size).toBe(MAX_MARKED_LINES);
    expect(c.differing).toBe(n);
  });
});
