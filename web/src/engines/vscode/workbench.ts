// The whole app's colours for a VS Code theme (Monaco): VS Code's workbench colours under
// Milli's own colour names. A theme file sets only some of them (Dark+ hardly any); the rest
// are VS Code's defaults for the theme's kind, as VS Code registers them: Monaco's colour
// registry (vs/platform/theme/common/colors), and the workbench's own for the title bar, the
// side bar and the panel border (vs/workbench/common/theme.ts).
import type { LoadedTheme, ThemeKind } from './textmate';

const DEFAULTS: Record<ThemeKind, Record<string, string>> = {
  dark: {
    'titleBar.activeBackground': '#3C3C3C',
    'sideBar.background': '#252526',
    'input.background': '#3C3C3C',
    'dropdown.background': '#3C3C3C',
    'menu.background': '#3C3C3C',
    'editorWidget.background': '#252526',
    'list.hoverBackground': '#2A2D2E',
    'list.inactiveSelectionBackground': '#37373D',
    'panel.border': '#80808059',
    'dropdown.border': '#3C3C3C',
    foreground: '#CCCCCC',
    descriptionForeground: '#CCCCCCB3',
    disabledForeground: '#CCCCCC80',
    'scrollbarSlider.background': '#79797966',
  },
  light: {
    'titleBar.activeBackground': '#DDDDDD',
    'sideBar.background': '#F3F3F3',
    'input.background': '#FFFFFF',
    'dropdown.background': '#FFFFFF',
    'menu.background': '#FFFFFF',
    'editorWidget.background': '#F3F3F3',
    'list.hoverBackground': '#F0F0F0',
    'list.inactiveSelectionBackground': '#E4E6F1',
    'panel.border': '#80808059',
    'dropdown.border': '#CECECE',
    foreground: '#616161',
    descriptionForeground: '#717171',
    disabledForeground: '#61616180',
    'scrollbarSlider.background': '#64646466',
  },
  'hc-dark': {
    'titleBar.activeBackground': '#000000',
    'sideBar.background': '#000000',
    'input.background': '#000000',
    'dropdown.background': '#000000',
    'menu.background': '#000000',
    'editorWidget.background': '#0C141F',
    'list.hoverBackground': '#FFFFFF1A',
    'panel.border': '#6FC3DF',
    'sideBar.border': '#6FC3DF',
    'dropdown.border': '#6FC3DF',
    foreground: '#FFFFFF',
    descriptionForeground: '#FFFFFFB3',
    disabledForeground: '#A5A5A5',
    'scrollbarSlider.background': '#6FC3DF99',
  },
  'hc-light': {
    'titleBar.activeBackground': '#FFFFFF',
    'sideBar.background': '#FFFFFF',
    'input.background': '#FFFFFF',
    'dropdown.background': '#FFFFFF',
    'menu.background': '#FFFFFF',
    'editorWidget.background': '#FFFFFF',
    'list.hoverBackground': '#0F4A851A',
    'list.inactiveSelectionBackground': '#0F4A851A',
    'panel.border': '#0F4A85',
    'sideBar.border': '#0F4A85',
    'dropdown.border': '#0F4A85',
    foreground: '#292929',
    descriptionForeground: '#292929B3',
    disabledForeground: '#7F7F7F',
    'scrollbarSlider.background': '#0F4A8566',
  },
};

/** Milli's colour → the VS Code colours it takes: the first one the theme (or its kind) has. */
const MAP: readonly (readonly [string, readonly string[]])[] = [
  ['--canvas', ['titleBar.activeBackground', 'sideBar.background']], // behind the cards; the top and status bars
  ['--surface', ['sideBar.background']], // the cards: Files, the run panel
  ['--surface-2', ['input.background', 'dropdown.background']],
  ['--raised', ['menu.background', 'editorWidget.background']], // menus, pickers, dialogs
  ['--hover', ['list.hoverBackground']],
  ['--press', ['list.inactiveSelectionBackground', 'list.hoverBackground']],
  ['--line', ['sideBar.border', 'panel.border']],
  ['--line-strong', ['dropdown.border', 'panel.border']],
  ['--text', ['foreground']],
  ['--muted', ['descriptionForeground']],
  ['--faint', ['disabledForeground']],
  ['--scrollbar', ['scrollbarSlider.background']],
];

/** The app's colours for a theme: Milli's colour name → CSS colour. */
export function workbenchColors(theme: LoadedTheme): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, keys] of MAP) {
    for (const key of keys) {
      const value = theme.colors[key] ?? DEFAULTS[theme.kind][key];
      if (value) {
        out[name] = value;
        break;
      }
    }
  }
  return out;
}
