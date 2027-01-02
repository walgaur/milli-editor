// Applies Settings → Appearance to the page: light or dark, the accent colour (with the
// text colour that reads best on it), the app's font and its size, and whether anything moves.
import { DEFAULT_UI_FONT_SIZE } from '../state/settingsDefaults';
import type { Store } from '../state/store';

interface AppearanceSource {
  settings: { editor: { theme: string; accent: string; uiFont: string; uiFontSize: number; animations: boolean } };
}

/** Text colour for an accent fill: whichever of near-black and white contrasts more. */
export function onAccent(hex: string): string {
  const light = relativeLuminance(hex);
  const dark = relativeLuminance('#0b0c0e');
  const onWhite = 1.05 / (light + 0.05);
  const onDark = (light + 0.05) / (dark + 0.05);
  return onDark >= onWhite ? '#0b0c0e' : '#ffffff';
}

/** WCAG relative luminance of a #rrggbb colour. */
export function relativeLuminance(hex: string): number {
  const n = Number.parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The CSS font-family value for the app font ("" = Inter). Names are validated in settings. */
export function appFontFamily(name: string): string {
  return name ? `"${name.replace(/["\\]/g, '')}"` : '"Inter"';
}

export function applyAppearance<S extends AppearanceSource>(store: Store<S>): void {
  const root = document.documentElement;
  store.select(
    (s) => s.settings.editor.theme,
    (theme) => {
      root.dataset.theme = theme;
      // An installed app's title bar takes the page's colour (the top bar's).
      const canvas = getComputedStyle(root).getPropertyValue('--canvas').trim();
      if (canvas) document.querySelector('meta[name="theme-color"]')?.setAttribute('content', canvas);
    },
  );
  store.select(
    (s) => s.settings.editor.accent,
    (accent) => {
      root.style.setProperty('--accent', accent);
      root.style.setProperty('--on-accent', onAccent(accent));
    },
  );
  store.select(
    (s) => s.settings.editor.uiFont,
    (font) => {
      root.style.setProperty('--app-font', appFontFamily(font));
    },
  );
  // Nothing moves (util/motion.ts, styles/base/motion.css) when either says so.
  const less = window.matchMedia('(prefers-reduced-motion: reduce)');
  const still = (): boolean => root.toggleAttribute('data-still', less.matches || !store.get().settings.editor.animations);
  less.addEventListener('change', still);
  store.select((s) => s.settings.editor.animations, still);
  // The app's text size: the theme's text sizes and the heights of what holds text grow
  // from --ui-scale (1 at the default 13 px). Icons, gaps and borders don't.
  store.select(
    (s) => s.settings.editor.uiFontSize,
    (size) => {
      root.style.setProperty('--ui-scale', String((size || DEFAULT_UI_FONT_SIZE) / DEFAULT_UI_FONT_SIZE));
    },
  );
}
