// Color theme catalogs, one per editor engine. Each engine only uses its own native themes
// (no shared palettes): Monaco uses VS Code's themes and grammars, Ace its built-in themes,
// CodeMirror One Dark plus the @uiw theme pack.
// This module is metadata only (small); the theme code loads with the engine on demand.
import type { EditorEngineId, EditorSettings, ThemeName } from '../api/types';

export interface ColorThemeOption {
  id: string;
  name: string;
  /** Dark or light editor background (used to group the menu). */
  dark: boolean;
}

/** "Default" is the engine's own theme for dark, or for light; every engine has it. */
export const DEFAULT_COLOR_THEME = 'default';

const opt = (id: string, name: string, dark: boolean): ColorThemeOption => ({ id, name, dark });

/** Monaco: VS Code's built-in themes. Default = Dark 2026 / Light 2026 (VS Code's defaults). */
const MONACO: ColorThemeOption[] = [
  opt('dark-2026', 'Dark 2026', true),
  opt('dark-modern', 'Dark Modern', true),
  opt('dark-plus', 'Dark+', true),
  opt('dark-vs', 'Dark (Visual Studio)', true),
  opt('hc-black', 'Dark High Contrast', true),
  opt('light-2026', 'Light 2026', false),
  opt('light-modern', 'Light Modern', false),
  opt('light-plus', 'Light+', false),
  opt('light-vs', 'Light (Visual Studio)', false),
  opt('hc-light', 'Light High Contrast', false),
];

/** Ace: its bundled themes (ids are Ace's theme module names). Default = One Dark / Chrome. */
const ACE: ColorThemeOption[] = [
  ...(
    [
      ['ambiance', 'Ambiance'],
      ['chaos', 'Chaos'],
      ['cloud9_night', 'Cloud9 Night'],
      ['cloud9_night_low_color', 'Cloud9 Night Low Color'],
      ['clouds_midnight', 'Clouds Midnight'],
      ['cloud_editor_dark', 'CloudEditor Dark'],
      ['cobalt', 'Cobalt'],
      ['dracula', 'Dracula'],
      ['github_dark', 'GitHub Dark'],
      ['gob', 'Green on Black'],
      ['gruvbox', 'Gruvbox'],
      ['gruvbox_dark_hard', 'Gruvbox Dark Hard'],
      ['idle_fingers', 'idle Fingers'],
      ['kr_theme', 'krTheme'],
      ['merbivore', 'Merbivore'],
      ['merbivore_soft', 'Merbivore Soft'],
      ['mono_industrial', 'Mono Industrial'],
      ['monokai', 'Monokai'],
      ['nord_dark', 'Nord Dark'],
      ['one_dark', 'One Dark'],
      ['pastel_on_dark', 'Pastel on Dark'],
      ['solarized_dark', 'Solarized Dark'],
      ['terminal', 'Terminal'],
      ['tomorrow_night', 'Tomorrow Night'],
      ['tomorrow_night_blue', 'Tomorrow Night Blue'],
      ['tomorrow_night_bright', 'Tomorrow Night Bright'],
      ['tomorrow_night_eighties', 'Tomorrow Night 80s'],
      ['twilight', 'Twilight'],
      ['vibrant_ink', 'Vibrant Ink'],
    ] as const
  ).map(([id, name]) => opt(id, name, true)),
  ...(
    [
      ['chrome', 'Chrome'],
      ['cloud9_day', 'Cloud9 Day'],
      ['clouds', 'Clouds'],
      ['cloud_editor', 'CloudEditor'],
      ['crimson_editor', 'Crimson Editor'],
      ['dawn', 'Dawn'],
      ['dreamweaver', 'Dreamweaver'],
      ['eclipse', 'Eclipse'],
      ['github_light_default', 'GitHub Light Default'],
      ['github', 'GitHub (Legacy)'],
      ['gruvbox_light_hard', 'Gruvbox Light Hard'],
      ['iplastic', 'IPlastic'],
      ['katzenmilch', 'KatzenMilch'],
      ['kuroir', 'Kuroir'],
      ['solarized_light', 'Solarized Light'],
      ['sqlserver', 'SQL Server'],
      ['textmate', 'TextMate'],
      ['tomorrow', 'Tomorrow'],
      ['xcode', 'XCode'],
    ] as const
  ).map(([id, name]) => opt(id, name, false)),
];

/**
 * CodeMirror: One Dark (@codemirror/theme-one-dark) and the @uiw theme pack. Ids are the
 * pack's export names in kebab case. Default = milli's look (One Dark colors / CodeMirror's
 * default highlighting).
 */
const CODEMIRROR_PACK: [exportName: string, name: string, dark: boolean][] = [
  ['abcdef', 'abcdef', true],
  ['abyss', 'Abyss', true],
  ['androidstudio', 'Android Studio', true],
  ['andromeda', 'Andromeda', true],
  ['atomone', 'Atom One', true],
  ['aura', 'Aura', true],
  ['basicDark', 'Basic Dark', true],
  ['bespin', 'Bespin', true],
  ['consoleDark', 'Console Dark', true],
  ['copilot', 'Copilot', true],
  ['darcula', 'Darcula', true],
  ['dracula', 'Dracula', true],
  ['duotoneDark', 'Duotone Dark', true],
  ['githubDark', 'GitHub Dark', true],
  ['gruvboxDark', 'Gruvbox Dark', true],
  ['kimbie', 'Kimbie', true],
  ['material', 'Material', true],
  ['materialDark', 'Material Dark', true],
  ['monokai', 'Monokai', true],
  ['monokaiDimmed', 'Monokai Dimmed', true],
  ['nord', 'Nord', true],
  ['okaidia', 'Okaidia', true],
  ['red', 'Red', true],
  ['solarizedDark', 'Solarized Dark', true],
  ['sublime', 'Sublime', true],
  ['tokyoNight', 'Tokyo Night', true],
  ['tokyoNightStorm', 'Tokyo Night Storm', true],
  ['tomorrowNightBlue', 'Tomorrow Night Blue', true],
  ['vscodeDark', 'VS Code Dark', true],
  ['whiteDark', 'White Dark', true],
  ['xcodeDark', 'Xcode Dark', true],
  ['basicLight', 'Basic Light', false],
  ['bbedit', 'BBEdit', false],
  ['consoleLight', 'Console Light', false],
  ['duotoneLight', 'Duotone Light', false],
  ['eclipse', 'Eclipse', false],
  ['githubLight', 'GitHub Light', false],
  ['gruvboxLight', 'Gruvbox Light', false],
  ['materialLight', 'Material Light', false],
  ['noctisLilac', 'Noctis Lilac', false],
  ['quietlight', 'Quiet Light', false],
  ['solarizedLight', 'Solarized Light', false],
  ['tokyoNightDay', 'Tokyo Night Day', false],
  ['vscodeLight', 'VS Code Light', false],
  ['whiteLight', 'White Light', false],
  ['xcodeLight', 'Xcode Light', false],
];

const kebab = (s: string): string => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** CodeMirror theme id → @uiw/codemirror-themes-all export name. */
export const CODEMIRROR_EXPORTS: Record<string, string> = Object.fromEntries(CODEMIRROR_PACK.map(([e]) => [kebab(e), e]));

const CODEMIRROR: ColorThemeOption[] = [
  opt('one-dark', 'One Dark', true),
  ...CODEMIRROR_PACK.map(([e, name, dark]) => opt(kebab(e), name, dark)),
].sort((a, b) => Number(b.dark) - Number(a.dark));

const CATALOGS: Record<EditorEngineId, ColorThemeOption[]> = { monaco: MONACO, ace: ACE, codemirror: CODEMIRROR };

const DEFAULT_NAMES: Record<EditorEngineId, Record<ThemeName, string>> = {
  monaco: { dark: 'Dark 2026', light: 'Light 2026' },
  ace: { dark: 'One Dark', light: 'Chrome' },
  codemirror: { dark: 'One Dark', light: 'Light' },
};

/** The engine's color themes (without "Default"). */
export function colorThemesFor(engine: EditorEngineId): readonly ColorThemeOption[] {
  return CATALOGS[engine];
}

/**
 * What Default is in each engine: one theme for dark, one for light. CodeMirror's default is
 * its own look on Milli's colours, so it resolves in its adapter.
 */
const DEFAULT_THEMES = {
  monaco: { dark: 'dark-2026', light: 'light-2026' },
  ace: { dark: 'one_dark', light: 'chrome' },
} as const;

/** The theme an engine shows now: its theme for the current mode (or Default's). */
export function resolvedColorTheme(s: EditorSettings, engine: keyof typeof DEFAULT_THEMES): string {
  const id = colorThemeId(s, engine);
  return id === DEFAULT_COLOR_THEME ? DEFAULT_THEMES[engine][s.theme] : id;
}

/** Label for a mode's Default entry, e.g. "Default (Dark 2026)". */
export function defaultThemeLabel(engine: EditorEngineId, mode: ThemeName): string {
  return `Default (${DEFAULT_NAMES[engine][mode]})`;
}

/**
 * An engine's theme for a mode (the current one unless given): the one chosen for it, or
 * "default" when none is, or the one chosen isn't known or is of the other kind (a dark
 * theme kept as the light one, as settings from before theme pairs can have).
 */
export function colorThemeId(s: EditorSettings, engine: EditorEngineId = s.engine, mode: ThemeName = s.theme): string {
  const id = s.colorThemes[engine]?.[mode];
  const t = id ? CATALOGS[engine].find((x) => x.id === id) : undefined;
  return t && t.dark === (mode === 'dark') ? t.id : DEFAULT_COLOR_THEME;
}

/** Display name of an engine's theme now. */
export function colorThemeName(s: EditorSettings, engine: EditorEngineId = s.engine): string {
  const id = colorThemeId(s, engine);
  return id === DEFAULT_COLOR_THEME ? 'Default' : (CATALOGS[engine].find((t) => t.id === id)?.name ?? id);
}
