// Output vs expected output, the way online judges compare: line by line, ignoring "\r",
// spaces/tabs at line ends and empty lines at the very end. Everything else must match.
import { changedSpan } from './diff';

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
  const lines = text.replace(/\r\n?/g, '\n').split('\n').map(withoutTrailingBlanks);
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** A line without the spaces and tabs at its end (a pattern gets very slow on long runs of spaces elsewhere in it). */
function withoutTrailingBlanks(line: string): string {
  let end = line.length;
  while (end > 0 && (line[end - 1] === ' ' || line[end - 1] === '\t')) end--;
  return line.slice(0, end);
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
  const spans = al !== undefined && el !== undefined ? changedSpan(al, el) : null;
  return {
    pass: false,
    marked,
    differing,
    first: {
      line: first,
      actual: spans ? { start: spans.old[0], end: spans.old[1] } : null,
      expected: spans ? { start: spans.new[0], end: spans.new[1] } : null,
    },
    summary: summarize(a, e, first),
  };
}

function summarize(a: string[], e: string[], first: number): string {
  if (a.length === 0) return 'No output.';
  if (e.length === 0) return `Expected no output, got ${a.length} line${a.length === 1 ? '' : 's'}.`;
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
