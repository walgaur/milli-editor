// Color theme choices for the active editor engine (status bar menu and Settings select).
// Each engine has its own themes; the choice is remembered per engine.
import type { EditorEngineId, Settings } from '../api/types';
import { colorThemeId, colorThemesFor, DEFAULT_COLOR_THEME, defaultThemeLabel } from '../engines/themes';
import { store } from '../state/appState';
import { previewSettings, updateSettings } from '../state/settings';
import { h } from '../util/dom';
import type { MenuEntry, MenuItem } from './menu';

/** The settings change that picks color theme `id` for `engine`. */
function colorThemeChange(engine: EditorEngineId, id: string): (d: Settings) => void {
  return (d) => {
    const next = { ...d.editor.colorThemes };
    if (id === DEFAULT_COLOR_THEME) delete next[engine];
    else next[engine] = id;
    d.editor.colorThemes = next;
  };
}

export function setColorTheme(engine: EditorEngineId, id: string): void {
  updateSettings(colorThemeChange(engine, id));
}

/** Shows color theme `id` live without saving it (moving through a list of themes). */
function previewColorTheme(engine: EditorEngineId, id: string): void {
  previewSettings(colorThemeChange(engine, id));
}

export function colorThemeMenu(engine: EditorEngineId): MenuEntry[] {
  const current = colorThemeId(store.get().settings.editor, engine);
  const entries: MenuEntry[] = [
    {
      label: defaultThemeLabel(engine),
      hint: 'Follows Light/Dark',
      checked: current === DEFAULT_COLOR_THEME,
      run: () => setColorTheme(engine, DEFAULT_COLOR_THEME),
      preview: () => previewColorTheme(engine, DEFAULT_COLOR_THEME),
    },
  ];
  // A heading where Dark changes to Light.
  let group = '';
  for (const t of colorThemesFor(engine)) {
    const next = t.dark ? 'Dark' : 'Light';
    if (next !== group) entries.push({ heading: next });
    group = next;
    entries.push({
      label: t.name,
      checked: current === t.id,
      run: () => setColorTheme(engine, t.id),
      preview: () => previewColorTheme(engine, t.id),
    } satisfies MenuItem);
  }
  return entries;
}

/** <option>s for the engine's themes, grouped Dark / Light. */
export function colorThemeOptions(engine: EditorEngineId): HTMLElement[] {
  const themes = colorThemesFor(engine);
  const group = (dark: boolean): HTMLElement =>
    h(
      'optgroup',
      { attrs: { label: dark ? 'Dark' : 'Light' } },
      themes.filter((t) => t.dark === dark).map((t) => h('option', { text: t.name, attrs: { value: t.id } })),
    );
  return [h('option', { text: defaultThemeLabel(engine), attrs: { value: DEFAULT_COLOR_THEME } }), group(true), group(false)];
}
