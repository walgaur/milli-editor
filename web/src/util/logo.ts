// The Milli logo: a lowercase m and, beside it, a text cursor (an I-beam) in the accent
// colour: a place where you write code yourself. The mark has no colours of its own: the m
// takes the theme's text colour and the cursor the accent, so it suits every theme and
// every accent. In the app the name is just "Milli"; milli-editor is only the package name.
import { h } from './dom';

export const APP_NAME = 'Milli';

const SVG = 'http://www.w3.org/2000/svg';

/** The m, on a 24×24 grid. */
export const MARK_M = 'M3.5 10v8M3.5 13a3 3 0 0 1 6 0v5M9.5 13a3 3 0 0 1 6 0v5';

/** The text cursor: a stem with short serifs, thinner than the m. */
export const MARK_CURSOR = 'M20 6v13M18.3 6h3.4M18.3 19h3.4';

/** The mark's SVG markup. Smaller sizes get heavier strokes so they stay crisp. */
export function markSVG(size: number): string {
  const m = size <= 18 ? 3 : size <= 28 ? 2.6 : 2.4;
  const cursor = size <= 18 ? 1.9 : size <= 28 ? 1.6 : 1.4;
  return (
    `<svg xmlns="${SVG}" class="logo-mark" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" aria-hidden="true" ` +
    'stroke-linecap="round" stroke-linejoin="round">' +
    `<path class="logo-m" d="${MARK_M}" stroke-width="${m}"/>` +
    `<path class="logo-cursor" d="${MARK_CURSOR}" stroke-width="${cursor}"/>` +
    '</svg>'
  );
}

/** The mark alone. */
export function logoMark(size: number): SVGElement {
  const t = document.createElement('template');
  t.innerHTML = markSVG(size);
  return t.content.firstElementChild as SVGElement;
}

/** Mark + "Milli". `bar`: the top bar; `hero`: empty screens (larger, quieter). */
export function logo(kind: 'bar' | 'hero'): HTMLElement {
  return h('div', { class: `logo logo-${kind}`, attrs: { role: 'img', 'aria-label': APP_NAME } }, [
    logoMark(kind === 'bar' ? 22 : 46),
    h('span', { class: 'logo-word', text: APP_NAME, attrs: { 'aria-hidden': 'true' } }),
  ]);
}
