// Marks the matched parts of a search result (<mark> around each range), for the lists
// that search: the command bar, Quick Open and the font picker.
import { h } from './dom';

/** `text` with the character ranges [start, end) wrapped in <mark>. */
export function highlighted(text: string, ranges: [number, number][]): (string | HTMLElement)[] {
  if (ranges.length === 0) return [text];
  const marks = new Array<boolean>(text.length).fill(false);
  for (const [a, b] of ranges) for (let i = a; i < b && i < text.length; i++) marks[i] = true;
  const out: (string | HTMLElement)[] = [];
  let i = 0;
  while (i < text.length) {
    const on = marks[i];
    let j = i;
    while (j < text.length && marks[j] === on) j++;
    out.push(on ? h('mark', { text: text.slice(i, j) }) : text.slice(i, j));
    i = j;
  }
  return out;
}
