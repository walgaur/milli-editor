// The Milli editor logo: a mark (code braces with a text cursor between them) and the
// wordmark "Milli editor". The mark has no colours of its own: the braces take the theme's
// text colour and the cursor its accent colour (app.css), so it suits every theme, including
// ones added later. The CLI command is just `milli`; the product is Milli editor.
import { h } from './dom';

export const APP_NAME = 'Milli editor';

const SVG = 'http://www.w3.org/2000/svg';

/** The braces, on a 24×24 grid. */
export const MARK_BRACES =
  'M8.5 4.5C6.9 4.5 6 5.3 6 6.9v2.4c0 1.3-.7 2.2-2 2.7 1.3.5 2 1.4 2 2.7v2.4c0 1.6.9 2.4 2.5 2.4' +
  'M15.5 4.5c1.6 0 2.5.8 2.5 2.4v2.4c0 1.3.7 2.2 2 2.7-1.3.5-2 1.4-2 2.7v2.4c0 1.6-.9 2.4-2.5 2.4';

/** The text cursor between them. */
export const MARK_CURSOR = 'M12 8.5v7';

/** The mark's SVG markup. Smaller sizes get heavier strokes so they stay crisp. */
export function markSVG(size: number): string {
  const stroke = size <= 18 ? 2.6 : size <= 26 ? 2.2 : 2;
  return (
    `<svg xmlns="${SVG}" class="logo-mark" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" aria-hidden="true">` +
    `<path class="logo-braces" d="${MARK_BRACES}" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round"/>` +
    `<path class="logo-cursor" d="${MARK_CURSOR}" stroke-width="${stroke + 0.2}" stroke-linecap="round"/>` +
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
    logoMark(kind === 'bar' ? 22 : 44),
    h('span', { class: 'logo-word', attrs: { 'aria-hidden': 'true' } }, [
      h('span', { class: 'logo-milli', text: 'Milli' }),
      h('span', { class: 'logo-editor', text: 'editor' }),
    ]),
  ]);
}
