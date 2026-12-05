import { describe, expect, it } from 'vitest';
import { ACCENT_PRESETS } from '../state/settingsDefaults';
import { appFontFamily, onAccent, relativeLuminance } from './appearance';

describe('onAccent', () => {
  it('puts dark text on light accents and white text on dark ones', () => {
    expect(onAccent('#7c8cff')).toBe('#0b0c0e');
    expect(onAccent('#e0a84f')).toBe('#0b0c0e');
    expect(onAccent('#1d3fae')).toBe('#ffffff');
    expect(onAccent('#000000')).toBe('#ffffff');
  });

  it('gives every preset at least 4.5:1 contrast for its text', () => {
    for (const { color } of ACCENT_PRESETS) {
      const a = relativeLuminance(color);
      const t = relativeLuminance(onAccent(color));
      const ratio = (Math.max(a, t) + 0.05) / (Math.min(a, t) + 0.05);
      expect(ratio, color).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('appFontFamily', () => {
  it('is Inter by default, and quotes other names', () => {
    expect(appFontFamily('')).toBe('"Inter"');
    expect(appFontFamily('IBM Plex Sans')).toBe('"IBM Plex Sans"');
  });
});
