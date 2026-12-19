// Colour theme choices for the active editor engine (status bar menu, command bar, Settings).
// Each engine keeps two: one for dark, one for light; the whole app follows the one in use.
// Picking a theme uses it: it becomes the engine's theme for its kind, and Milli switches to
// that kind (light or dark).
import type { EditorEngineId, Settings, ThemeName } from '../api/types';
import { colorThemeId, colorThemesFor, DEFAULT_COLOR_THEME, defaultThemeLabel } from '../engines/themes';
import { store } from '../state/appState';
import { previewSettings, updateSettings } from '../state/settings';
import { h } from '../util/dom';
import type { MenuEntry, MenuItem } from './menu';

/** The settings change that makes `id` the engine's theme for `mode` and switches to that mode. */
function colorThemeChange(engine: EditorEngineId, mode: ThemeName, id: string): (d: Settings) => void {
  return (d) => {
    const next = { ...d.editor.colorThemes };
    const pair = { dark: '', light: '', ...next[engine], [mode]: id === DEFAULT_COLOR_THEME ? '' : id };
    if (pair.dark === '' && pair.light === '') delete next[engine];
    else next[engine] = pair;
    d.editor.colorThemes = next;
    d.editor.theme = mode;
  };
}

export function setColorTheme(engine: EditorEngineId, mode: ThemeName, id: string): void {
  updateSettings(colorThemeChange(engine, mode, id));
}

/** Shows colour theme `id` live without saving it (moving through a list of themes). */
function previewColorTheme(engine: EditorEngineId, mode: ThemeName, id: string): void {
  previewSettings(colorThemeChange(engine, mode, id));
}

/** Dark themes, then light ones, each kind with its Default first; the one in use checked. */
export function colorThemeMenu(engine: EditorEngineId): MenuEntry[] {
  const editor = store.get().settings.editor;
  const entries: MenuEntry[] = [];
  for (const mode of ['dark', 'light'] as const) {
    const current = editor.theme === mode ? colorThemeId(editor, engine, mode) : null;
    entries.push({ heading: mode === 'dark' ? 'Dark' : 'Light' });
    const item = (label: string, id: string): MenuItem => ({
      label,
      checked: current === id,
      run: () => setColorTheme(engine, mode, id),
      preview: () => previewColorTheme(engine, mode, id),
    });
    entries.push(item(defaultThemeLabel(engine, mode), DEFAULT_COLOR_THEME));
    for (const t of colorThemesFor(engine)) if (t.dark === (mode === 'dark')) entries.push(item(t.name, t.id));
  }
  return entries;
}

/** <option>s for the engine's themes of one kind, its Default first. */
export function colorThemeOptions(engine: EditorEngineId, mode: ThemeName): HTMLElement[] {
  return [
    h('option', { text: defaultThemeLabel(engine, mode), attrs: { value: DEFAULT_COLOR_THEME } }),
    ...colorThemesFor(engine)
      .filter((t) => t.dark === (mode === 'dark'))
      .map((t) => h('option', { text: t.name, attrs: { value: t.id } })),
  ];
}
