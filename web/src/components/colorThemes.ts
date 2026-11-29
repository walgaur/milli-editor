// Color theme choices for the active editor engine (status bar menu and Settings select).
// Each engine has its own themes; the choice is remembered per engine.
import type { EditorEngineId } from '../api/types';
import { DEFAULT_COLOR_THEME, colorThemeId, colorThemesFor, defaultThemeLabel } from '../engines/themes';
import { store } from '../state/appState';
import { updateSettings } from '../state/settings';
import { h } from '../util/dom';
import type { MenuItem } from './popupMenu';

export function setColorTheme(engine: EditorEngineId, id: string): void {
  updateSettings((d) => {
    const next = { ...d.editor.colorThemes };
    if (id === DEFAULT_COLOR_THEME) delete next[engine];
    else next[engine] = id;
    d.editor.colorThemes = next;
  });
}

export function colorThemeMenu(engine: EditorEngineId): MenuItem[] {
  const current = colorThemeId(store.get().settings.editor, engine);
  return [
    {
      label: defaultThemeLabel(engine),
      hint: 'Follows Light/Dark',
      checked: current === DEFAULT_COLOR_THEME,
      onSelect: () => setColorTheme(engine, DEFAULT_COLOR_THEME),
    },
    ...colorThemesFor(engine).map(
      (t): MenuItem => ({
        label: t.name,
        group: t.dark ? 'Dark' : 'Light',
        checked: current === t.id,
        onSelect: () => setColorTheme(engine, t.id),
      }),
    ),
  ];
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
