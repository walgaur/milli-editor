// The Milli editor logo: a mark (a capital M on a blue-violet tile) and the wordmark
// "Milli editor". The CLI command is just `milli`; the product is Milli editor.
import { h } from './dom';

export const APP_NAME = 'Milli editor';

const SVG = 'http://www.w3.org/2000/svg';
let gradientSeq = 0;

/** The mark's SVG markup (also used for the favicon). */
export function markSVG(gradientId: string, size: number): string {
  return (
    `<svg xmlns="${SVG}" width="${size}" height="${size}" viewBox="0 0 32 32" aria-hidden="true">` +
    `<defs><linearGradient id="${gradientId}" x1="0" y1="0" x2="1" y2="1">` +
    `<stop offset="0" stop-color="#4f8cff"/><stop offset="1" stop-color="#8b5cf6"/></linearGradient></defs>` +
    `<rect width="32" height="32" rx="8" fill="url(#${gradientId})"/>` +
    `<path d="M9.5 22V10.5l6.5 8 6.5-8V22" fill="none" stroke="#fff" ` +
    `stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`
  );
}

/** The mark alone. Each instance gets its own gradient id (a shared id breaks when hidden). */
export function logoMark(size: number): SVGElement {
  const t = document.createElement('template');
  t.innerHTML = markSVG(`milli-mark-${++gradientSeq}`, size);
  return t.content.firstElementChild as SVGElement;
}

/** Mark + "Milli editor". `bar`: the top bar; `hero`: empty screens (larger, quieter). */
export function logo(kind: 'bar' | 'hero'): HTMLElement {
  return h('div', { class: `logo logo-${kind}`, attrs: { role: 'img', 'aria-label': APP_NAME } }, [
    logoMark(kind === 'bar' ? 22 : 44),
    h('span', { class: 'logo-word', attrs: { 'aria-hidden': 'true' } }, [
      h('span', { class: 'logo-milli', text: 'Milli' }),
      h('span', { class: 'logo-editor', text: 'editor' }),
    ]),
  ]);
}
