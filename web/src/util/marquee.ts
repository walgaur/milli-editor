// A name cut off with "…" (a long file name in Files or on a tab) scrolls to show the rest
// while its row is hovered: to the end and back, in a loop, with a pause at each end. A
// name that fits doesn't move.
import { h } from './dom';

/** A name element (with class `cls`) that can scroll; its text is in an inner span. */
export function marqueeName(text: string, cls: string): HTMLElement {
  return h('span', { class: cls }, [h('span', { class: 'marquee-text', text })]);
}

/** Scrolls `name` (from marqueeName) while `row` is hovered, if it's cut off. */
export function marqueeOnHover(row: HTMLElement, name: HTMLElement): void {
  row.addEventListener('mouseenter', () => start(name));
  row.addEventListener('mouseleave', () => stop(name));
}

/** Pixels per second the name moves. */
const SPEED = 40;

function start(name: HTMLElement): void {
  const text = name.firstElementChild;
  if (!(text instanceof HTMLElement)) return;
  // The inline text is as wide as all of it, even where the name cuts it off.
  const hidden = Math.ceil(text.getBoundingClientRect().width - name.clientWidth);
  if (hidden <= 1) return;
  name.style.setProperty('--marquee-shift', `-${hidden}px`);
  // The move takes 70% of each way (the rest is the pause at the ends).
  name.style.setProperty('--marquee-time', `${(hidden / SPEED / 0.7).toFixed(2)}s`);
  name.classList.add('marquee');
}

function stop(name: HTMLElement): void {
  name.classList.remove('marquee');
}
