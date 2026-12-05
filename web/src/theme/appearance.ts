// Applies Settings → Appearance to the page: light or dark, the accent colour (with the
// text colour that reads best on it) and the app's font.
import type { Store } from '../state/store';

interface AppearanceSource {
  settings: { editor: { theme: string; accent: string; uiFont: string } };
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
}
