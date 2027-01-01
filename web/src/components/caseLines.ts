// Drawing a test case's output: its stdout and stderr, the differences from the expected
// output line by line, and the time and memory it took.
import type { OutputSegment } from '../state/testcases';
import type { Comparison, Span } from '../util/compare';
import { h } from '../util/dom';

/** Output longer than this many lines is shown as plain text (the summary still says where it differs). */
export const MAX_LINES_VIEW = 5000;

export function appendSegment(pre: HTMLElement, s: OutputSegment): void {
  if (s.stream === 'stdout') {
    pre.append(s.data);
    return;
  }
  const last = pre.lastChild;
  if (last instanceof HTMLElement && last.className === 'console-stderr') last.append(s.data);
  else pre.append(h('span', { class: 'console-stderr', text: s.data }));
}

/** A text's lines as shown: "\r" dropped, without the empty lines at its very end. */
function shownLines(text: string): string[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

type DiffRow =
  | { kind: 'same' | 'exp' | 'got'; line: number; text: string }
  /** The comparison marks only so many lines: how many more differ after the last one shown. */
  | { kind: 'more'; count: number };

/** The rows of a wrong answer: a line both share once, else the expected one, then the program's. */
export function diffRows(actual: string, expected: string, cmp: Comparison): DiffRow[] {
  const a = shownLines(actual);
  const e = shownLines(expected);
  const rows: DiffRow[] = [];
  const unmarked = cmp.differing - cmp.marked.size;
  const end = unmarked > 0 ? Math.max(...cmp.marked) + 1 : Math.max(a.length, e.length);
  for (let i = 0; i < end; i++) {
    if (!cmp.marked.has(i)) {
      rows.push({ kind: 'same', line: i, text: a[i] ?? e[i] ?? '' });
      continue;
    }
    if (i < e.length) rows.push({ kind: 'exp', line: i, text: e[i] });
    if (i < a.length) rows.push({ kind: 'got', line: i, text: a[i] });
  }
  if (unmarked > 0) rows.push({ kind: 'more', count: unmarked });
  return rows;
}

/**
 * The program's output against the expected output, line by line: a line they share shows
 * once; where they differ, the expected line (−) comes first, then the program's (+), the
 * first difference within them marked. The first differing row has the class "first".
 */
export function diffLines(actual: string, expected: string, cmp: Comparison): HTMLElement {
  const view = h('div', { class: 'case-diff' });
  const firstLine = cmp.first?.line;
  let firstMarked = false;
  const row = (i: number, kind: 'same' | 'exp' | 'got', text: string, span: Span | null): void => {
    const content = h('span', { class: 'case-line-text' });
    if (span && span.end > span.start) {
      content.append(
        text.slice(0, span.start),
        h('span', { class: 'case-char-diff', text: text.slice(span.start, span.end) }),
        text.slice(span.end),
      );
    } else if (span) {
      // Same text up to here, but one line is longer: mark where the shorter one ends.
      content.append(text.slice(0, span.start), h('span', { class: 'case-char-gap' }), text.slice(span.start));
    } else {
      content.textContent = text;
    }
    const first = kind !== 'same' && i === firstLine && !firstMarked;
    if (first) firstMarked = true;
    view.append(
      h('div', { class: `case-line ${kind}${first ? ' first' : ''}` }, [
        h('span', { class: 'case-line-no', text: String(i + 1) }),
        h('span', { class: 'case-line-sign', text: kind === 'exp' ? '−' : kind === 'got' ? '+' : '' }),
        content,
      ]),
    );
  };
  for (const r of diffRows(actual, expected, cmp)) {
    if (r.kind === 'more') {
      view.append(h('div', { class: 'case-line-more', text: `${r.count} more line${r.count === 1 ? ' differs' : 's differ'}` }));
      continue;
    }
    const first = r.line === firstLine ? cmp.first : null;
    row(r.line, r.kind, r.text, (r.kind === 'exp' ? first?.expected : r.kind === 'got' ? first?.actual : null) ?? null);
  }
  return view;
}

export function lineCount(text: string): number {
  let n = 1;
  for (let i = text.indexOf('\n'); i >= 0 && n <= MAX_LINES_VIEW; i = text.indexOf('\n', i + 1)) n++;
  return n;
}

/**
 * Scrolls a container so the first differing line of `lines` is in view. Only the container:
 * scrollIntoView would also scroll the panels around it, even ones that can't be scrolled
 * back (overflow: hidden), hiding the top of the Tests panel in a short window.
 */
export function scrollToFirst(container: HTMLElement, lines: HTMLElement): void {
  const first = lines.querySelector<HTMLElement>('.case-line.first');
  if (!first) return;
  const top = first.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
  if (top < container.scrollTop || top + first.offsetHeight > container.scrollTop + container.clientHeight) {
    container.scrollTop = Math.max(0, top - container.clientHeight / 3);
  }
}
