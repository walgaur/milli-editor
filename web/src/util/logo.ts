// The Milli editor logo: the ME mark (an M whose right leg is also the back of an E; the E's
// middle bar grows out of it in the accent colour) and the wordmark "Milli editor". The mark
// has no colours of its own: the letters take the theme's text colour and the bar turns from
// it into the theme's accent (app.css), so it suits every theme, including ones added later.
// The CLI command is just `milli`; the product is Milli editor.
import { h } from './dom';

export const APP_NAME = 'Milli editor';

const SVG = 'http://www.w3.org/2000/svg';

/** The M and the E's back, top and bottom arms, on a 24×24 grid. */
export const MARK_LETTERS = 'M4 18V6.5l4.5 6 4.5-6V18M13 6.5h7M13 18h7';

/** The E's middle bar. */
export const MARK_BAR = 'M13 12.25h5.5';

let gradientSeq = 0;

/** The mark's SVG markup. Smaller sizes get heavier strokes so they stay crisp. */
export function markSVG(size: number): string {
  const stroke = size <= 18 ? 3 : size <= 28 ? 2.6 : 2.4;
  // Each mark needs its own gradient id: ids are shared by the whole page.
  const id = `milli-bar-${++gradientSeq}`;
  return (
    `<svg xmlns="${SVG}" class="logo-mark" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" aria-hidden="true">` +
    `<defs><linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="13.9" y1="0" x2="16.4" y2="0">` +
    `<stop offset="0" class="logo-bar-from"/><stop offset="1" class="logo-bar-to"/></linearGradient></defs>` +
    `<path class="logo-letters" d="${MARK_LETTERS}" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round"/>` +
    `<path d="${MARK_BAR}" stroke="url(#${id})" stroke-width="${stroke}" stroke-linecap="round"/>` +
    `</svg>`
  );
}

/** The mark alone. */
export function logoMark(size: number): SVGElement {
  const t = document.createElement('template');
  t.innerHTML = markSVG(size);
  return t.content.firstElementChild as SVGElement;
}

/** Mark + "Milli editor". `bar`: the top bar; `hero`: empty screens (larger, quieter). */
export function logo(kind: 'bar' | 'hero'): HTMLElement {
  return h('div', { class: `logo logo-${kind}`, attrs: { role: 'img', 'aria-label': APP_NAME } }, [
    logoMark(kind === 'bar' ? 24 : 46),
    h('span', { class: 'logo-word', attrs: { 'aria-hidden': 'true' } }, [
      h('span', { class: 'logo-milli', text: 'Milli' }),
      h('span', { class: 'logo-editor', text: 'editor' }),
    ]),
  ]);
}
