// Drawing a test case's output: its stdout and stderr, its lines numbered with the
// differences from the expected output marked, and the time and memory it took.
import type { RunResult } from '../api/types';
import type { OutputSegment } from '../state/testcases';
import { type Comparison, normalizedLines } from '../util/compare';
import { h } from '../util/dom';
import { formatMs, formatPeak } from '../util/format';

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

/** Text as numbered lines, with differing lines marked and the first difference underlined. */
export function linesView(text: string, cmp: Comparison, side: 'actual' | 'expected'): HTMLElement {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  const shown = normalizedLines(text).length;
  const view = h('div', { class: `case-lines ${side}` });
  lines.forEach((line, i) => {
    const marked = cmp.marked.has(i);
    const content = h('span', { class: 'case-line-text' });
    const span = cmp.first?.line === i ? (side === 'actual' ? cmp.first.actual : cmp.first.expected) : null;
    if (span && span.end > span.start) {
      content.append(
        line.slice(0, span.start),
        h('span', { class: 'case-char-diff', text: line.slice(span.start, span.end) }),
        line.slice(span.end),
      );
    } else if (span) {
      // Same text up to here, but one line is longer: mark where the shorter one ends.
      content.append(line.slice(0, span.start), h('span', { class: 'case-char-gap' }), line.slice(span.start));
    } else {
      content.textContent = line;
    }
    view.append(
      h('div', { class: `case-line${marked ? ' diff' : ''}${cmp.first?.line === i ? ' first' : ''}` }, [
        h('span', { class: 'case-line-no', text: String(i + 1) }),
        content,
      ]),
    );
  });
  // Where one side has fewer lines than the other, say so at the first missing line.
  const first = cmp.first?.line;
  if (first !== undefined && first >= shown) {
    view.append(
      h('div', { class: 'case-line diff first missing' }, [
        h('span', { class: 'case-line-no', text: String(first + 1) }),
        h('span', { class: 'case-line-text', text: side === 'actual' ? 'output ends here' : 'expected output ends here' }),
      ]),
    );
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

export function metaText(r: RunResult | null): string {
  if (!r) return '';
  const parts: string[] = [];
  if (r.runTimeMs !== null) parts.push(formatMs(r.runTimeMs));
  const peak = formatPeak(r);
  if (peak) parts.push(peak);
  if (r.exitCode !== null && r.exitCode !== 0) parts.push(`exit code ${r.exitCode}`);
  return parts.join(' · ');
}

export function isScrolledToBottom(el: HTMLElement): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight < 24;
}
