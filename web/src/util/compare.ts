// Output vs expected output, the way online judges compare: line by line, ignoring "\r",
// spaces/tabs at line ends and empty lines at the very end. Everything else must match.

/** Highlighting stops after this many differing lines (the count stays exact). */
export const MAX_MARKED_LINES = 1000;

export interface Comparison {
  pass: boolean;
  /** 0-based indexes of differing lines (at most MAX_MARKED_LINES), in both texts. */
  marked: Set<number>;
  /** Number of differing line positions (lines present in only one text count too). */
  differing: number;
  /** First differing line (0-based) and the differing part within it, per side. */
  first: { line: number; actual: Span | null; expected: Span | null } | null;
  /** One-line explanation of the first difference ("" when passing). */
  summary: string;
}

/** A [start, end) column range within a line. */
export interface Span {
  start: number;
  end: number;
}

/** The lines a judge compares: "\r" dropped, trailing blanks per line and at the end removed. */
export function normalizedLines(text: string): string[] {
  const lines = text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((l) => l.replace(/[ \t]+$/, ''));
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

export function compareOutput(actual: string, expected: string): Comparison {
  const a = normalizedLines(actual);
  const e = normalizedLines(expected);
  const marked = new Set<number>();
  let differing = 0;
  let first: number | null = null;
  const n = Math.max(a.length, e.length);
  for (let i = 0; i < n; i++) {
    if (a[i] === e[i]) continue;
    differing++;
    if (first === null) first = i;
    if (marked.size < MAX_MARKED_LINES) marked.add(i);
  }
  if (first === null) return { pass: true, marked, differing: 0, first: null, summary: '' };

  const al = a[first];
  const el = e[first];
  const spans = al !== undefined && el !== undefined ? diffSpans(al, el) : null;
  return {
    pass: false,
    marked,
    differing,
    first: { line: first, actual: spans?.actual ?? null, expected: spans?.expected ?? null },
    summary: summarize(a, e, first),
  };
}

function summarize(a: string[], e: string[], first: number): string {
  if (a.length === 0) return 'No output.';
  if (first >= a.length) {
    const missing = e.length - a.length;
    return `Missing ${missing} line${missing === 1 ? '' : 's'}: the output stopped after line ${a.length}.`;
  }
  if (first >= e.length) {
    const extra = a.length - e.length;
    return `${extra} extra line${extra === 1 ? '' : 's'} after the expected output.`;
  }
  return `Line ${first + 1} differs: expected ${quote(e[first])}, got ${quote(a[first])}.`;
}

function quote(line: string): string {
  if (line === '') return 'an empty line';
  return `“${line.length > 40 ? `${line.slice(0, 40)}…` : line}”`;
}

/** The differing middle of two lines: everything between their common prefix and suffix. */
export function diffSpans(actual: string, expected: string): { actual: Span; expected: Span } {
  let start = 0;
  const max = Math.min(actual.length, expected.length);
  while (start < max && actual[start] === expected[start]) start++;
  let endA = actual.length;
  let endE = expected.length;
  while (endA > start && endE > start && actual[endA - 1] === expected[endE - 1]) {
    endA--;
    endE--;
  }
  return { actual: { start, end: endA }, expected: { start, end: endE } };
}
