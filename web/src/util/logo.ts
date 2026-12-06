// The Milli logo: "Milli" with a text cursor, in the accent, standing in for the first i. The
// cursor's bars reach back over and under the M, as if the cursor holds it: a place where you
// write code yourself. The short mark is the M and its cursor. The letters take the text
// colour and the cursor the accent, so it suits every theme and every accent. The shapes are
// Inter's letters, drawn by scripts/make-logo.py (logoArt.ts), so the logo stays the same
// whatever font the app uses. In the app the name is just "Milli"; milli-editor is only the
// package name.
import { h } from './dom';
import { MARK_SMALL, WORDMARK } from './logoArt';

export const APP_NAME = 'Milli';

const SVG = 'http://www.w3.org/2000/svg';

type Art = typeof WORDMARK;

/** The art's SVG markup, `height` px tall. */
export function logoSVG(art: Art, height: number, className: string): string {
  const width = Math.round(height * art.aspect * 100) / 100;
  return (
    `<svg xmlns="${SVG}" class="${className}" width="${width}" height="${height}" viewBox="${art.viewBox}" aria-hidden="true">` +
    `<path class="logo-letters" d="${art.letters}"/>` +
    `<path class="logo-cursor" d="${art.cursor}"/>` +
    '</svg>'
  );
}

function svgElement(markup: string): SVGElement {
  const t = document.createElement('template');
  t.innerHTML = markup;
  return t.content.firstElementChild as SVGElement;
}

/**
 * The logo. `bar`: the top bar (the short mark takes over in narrow windows);
 * `hero`: empty screens (larger, quieter).
 */
export function logo(kind: 'bar' | 'hero'): HTMLElement {
  const parts =
    kind === 'bar'
      ? [svgElement(logoSVG(WORDMARK, 17, 'logo-word')), svgElement(logoSVG(MARK_SMALL, 18, 'logo-mark'))]
      : [svgElement(logoSVG(WORDMARK, 30, 'logo-word'))];
  return h('div', { class: `logo logo-${kind}`, attrs: { role: 'img', 'aria-label': APP_NAME } }, parts);
}
