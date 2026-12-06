import { describe, expect, it } from 'vitest';
import { DEFAULT_FONT_SIZE, defaultSettings, normalizeSettings } from './settingsDefaults';

describe('terminal font size', () => {
  it('is its own, 14 by default', () => {
    expect(defaultSettings().terminal.fontSize).toBe(DEFAULT_FONT_SIZE);
    const s = defaultSettings();
    s.editor.fontSize = 20;
    s.terminal.fontSize = 12;
    expect(normalizeSettings(s).terminal.fontSize).toBe(12);
  });

  it('keeps the size it showed when an older version followed the editor (0)', () => {
    const s = defaultSettings();
    s.editor.fontSize = 18;
    s.terminal.fontSize = 0;
    expect(normalizeSettings(s).terminal.fontSize).toBe(18);
    expect(normalizeSettings({ editor: { fontSize: 17 } }).terminal.fontSize).toBe(17);
  });

  it('falls back to the default when out of range', () => {
    const s = defaultSettings();
    s.terminal.fontSize = 99;
    expect(normalizeSettings(s).terminal.fontSize).toBe(DEFAULT_FONT_SIZE);
  });
});
