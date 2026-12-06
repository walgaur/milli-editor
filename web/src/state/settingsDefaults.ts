// Settings defaults and validation (mirrors the server's rules so the UI never shows invalid values).
import type { EditorEngineId, Settings, TerminalSettings, ThemeName } from '../api/types';

export const FONT_SIZE_MIN = 8;
export const FONT_SIZE_MAX = 32;
/** The editor's and the terminal's, each set on its own. */
export const DEFAULT_FONT_SIZE = 14;
export const TAB_SIZES = [2, 4, 8] as const;
export const MEMORY_LIMIT_MIN_MB = 16;
export const OUTPUT_LIMIT_MIN_MB = 1;

/** Editor engines, in the order shown in Settings. Each loads only when selected. */
export const EDITOR_ENGINES: { id: EditorEngineId; name: string; hint: string }[] = [
  { id: 'monaco', name: 'Monaco', hint: 'The VS Code editor. Most features, largest download.' },
  { id: 'codemirror', name: 'CodeMirror 6', hint: 'Fast and light, with search and multi-cursor.' },
  { id: 'ace', name: 'Ace', hint: 'Mature classic editor, VS Code-like feel.' },
  { id: 'prism', name: 'Lightweight (prism-code-editor)', hint: 'Native textarea input: the fastest typing.' },
];

/** Old engine ids, mapped to their replacements. */
const RENAMED_ENGINES: Record<string, EditorEngineId> = { codejar: 'prism' };

/** Same rule as the server: names are used inside CSS strings. */
/** Same rule as the server: color theme ids are lowercase slugs. */
const COLOR_THEME_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;

const FONT_FAMILY_PATTERN = /^[\p{L}\p{N} ._\-+&'()!,]{0,100}$/u;

/** Status bar items you can turn off (right-click the status bar). System usage has its own setting. */
export const STATUS_ITEMS: { id: string; label: string }[] = [
  { id: 'save', label: 'Saved or not' },
  { id: 'cursor', label: 'Line and column' },
  { id: 'indent', label: 'Tab size' },
  { id: 'runs', label: 'Running programs' },
  { id: 'engine', label: 'Editor engine' },
  { id: 'colors', label: 'Color theme' },
  { id: 'theme', label: 'Light or dark' },
  { id: 'font-size', label: 'Font size' },
];
const STATUS_ITEM_ID = /^[a-z][a-z-]{0,31}$/;

/** The accent until one is picked (same as the server's). */
export const DEFAULT_ACCENT = '#7c8cff';
const ACCENT_PATTERN = /^#[0-9a-f]{6}$/i;

/** Accent presets in Settings → Appearance; any other colour can be picked too. */
export const ACCENT_PRESETS: { name: string; color: string }[] = [
  { name: 'Periwinkle', color: '#7c8cff' },
  { name: 'Blue', color: '#4f8cff' },
  { name: 'Violet', color: '#a07cf0' },
  { name: 'Teal', color: '#3fb8af' },
  { name: 'Green', color: '#5cbf7f' },
  { name: 'Amber', color: '#e0a84f' },
  { name: 'Rose', color: '#e57a8c' },
  { name: 'Graphite', color: '#a3a8b2' },
];

export const SCROLLBACK_MIN = 500;
export const SCROLLBACK_MAX = 100_000;

/** Terminal colour themes, in the order shown in Settings ("editor" matches the editor). */
export const TERMINAL_THEMES: { id: string; name: string }[] = [
  { id: 'editor', name: 'Match editor' },
  { id: 'one-dark', name: 'One Dark' },
  { id: 'dracula', name: 'Dracula' },
  { id: 'tokyo-night', name: 'Tokyo Night' },
  { id: 'nord', name: 'Nord' },
  { id: 'gruvbox-dark', name: 'Gruvbox Dark' },
  { id: 'solarized-dark', name: 'Solarized Dark' },
  { id: 'solarized-light', name: 'Solarized Light' },
  { id: 'github-light', name: 'GitHub Light' },
];

export function defaultTerminal(): TerminalSettings {
  return {
    enabled: true,
    allowRemote: false,
    mode: 'panel',
    shell: '',
    fontFamily: '',
    fontSize: DEFAULT_FONT_SIZE,
    colorTheme: 'editor',
    cursorStyle: 'block',
    cursorBlink: true,
    copyOnSelect: false,
    scrollback: 5000,
  };
}

/**
 * The terminal's font size is its own. Older versions had 0, "same as the editor": such a
 * terminal keeps the editor's size and from then on changes on its own.
 */
function normalizeTerminal(raw: unknown, editorFontSize: number): TerminalSettings {
  const d = defaultTerminal();
  if (!isObject(raw)) return { ...d, fontSize: editorFontSize };
  const bool = (v: unknown, fallback: boolean): boolean => (typeof v === 'boolean' ? v : fallback);
  const fontSize = intOr(raw.fontSize, 0) || editorFontSize;
  const scrollback = intOr(raw.scrollback, d.scrollback);
  return {
    enabled: bool(raw.enabled, d.enabled),
    allowRemote: bool(raw.allowRemote, d.allowRemote),
    mode: raw.mode === 'dropdown' ? 'dropdown' : 'panel',
    shell: typeof raw.shell === 'string' && !/[\n\r\0]/.test(raw.shell) ? raw.shell.trim() : '',
    fontFamily: typeof raw.fontFamily === 'string' && FONT_FAMILY_PATTERN.test(raw.fontFamily) ? raw.fontFamily : '',
    fontSize: fontSize >= FONT_SIZE_MIN && fontSize <= FONT_SIZE_MAX ? fontSize : d.fontSize,
    colorTheme: TERMINAL_THEMES.some((t) => t.id === raw.colorTheme) ? (raw.colorTheme as string) : d.colorTheme,
    cursorStyle: raw.cursorStyle === 'bar' || raw.cursorStyle === 'underline' ? raw.cursorStyle : 'block',
    cursorBlink: bool(raw.cursorBlink, d.cursorBlink),
    copyOnSelect: bool(raw.copyOnSelect, d.copyOnSelect),
    scrollback: scrollback >= SCROLLBACK_MIN && scrollback <= SCROLLBACK_MAX ? scrollback : d.scrollback,
  };
}

export function defaultSettings(): Settings {
  return {
    editor: {
      fontSize: DEFAULT_FONT_SIZE,
      theme: 'dark',
      colorThemes: {},
      wordWrap: false,
      tabSize: 4,
      engine: 'monaco',
      smoothCaret: false,
      minimap: false,
      fontFamily: '',
      showSystemUsage: true,
      gitChanges: true,
      accent: DEFAULT_ACCENT,
      uiFont: '',
      statusBarHidden: [],
    },
    languages: {},
    limits: { memoryLimitMB: 1024, outputLimitMB: 2 },
    terminal: defaultTerminal(),
    keybindings: {},
  };
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function intOr(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : fallback;
}

/** Coerces any (possibly partial or stale) value into a valid Settings document. */
export function normalizeSettings(raw: unknown): Settings {
  const d = defaultSettings();
  if (!isObject(raw)) return d;
  const editor = isObject(raw.editor) ? raw.editor : {};
  const limits = isObject(raw.limits) ? raw.limits : {};
  const languages: Settings['languages'] = {};
  if (isObject(raw.languages)) {
    for (const [id, value] of Object.entries(raw.languages)) {
      if (isObject(value) && typeof value.flags === 'string') {
        languages[id] = { flags: value.flags };
        const paths = Array.isArray(value.paths) ? value.paths.filter((p): p is string => typeof p === 'string' && p !== '') : [];
        // An older settings file's single path: added, and picked (the server does the same).
        if (typeof value.path === 'string' && value.path !== '' && !paths.includes(value.path)) paths.push(value.path);
        if (paths.length > 0) languages[id].paths = paths;
        const program =
          typeof value.program === 'string' && value.program !== '' ? value.program : typeof value.path === 'string' ? value.path : '';
        if (program !== '') languages[id].program = program;
        const skip = Array.isArray(value.skip) ? value.skip.filter((p): p is string => typeof p === 'string' && p !== '') : [];
        if (skip.length > 0) languages[id].skip = skip;
      }
    }
  }

  const keybindings: Settings['keybindings'] = {};
  if (isObject(raw.keybindings)) {
    for (const [id, combo] of Object.entries(raw.keybindings)) {
      if (typeof combo === 'string' && /^[A-Za-z][A-Za-z0-9]*$/.test(id)) keybindings[id] = combo;
    }
  }

  const theme: ThemeName = editor.theme === 'light' ? 'light' : editor.theme === 'dark' ? 'dark' : d.editor.theme;
  // Theme ids are checked against each engine's catalog where they're used.
  const colorThemes: Settings['editor']['colorThemes'] = {};
  if (isObject(editor.colorThemes)) {
    for (const [engineId, id] of Object.entries(editor.colorThemes)) {
      const known = EDITOR_ENGINES.find((e) => e.id === engineId);
      if (known && typeof id === 'string' && COLOR_THEME_ID.test(id)) colorThemes[known.id] = id;
    }
  }
  const tabSize = intOr(editor.tabSize, d.editor.tabSize);
  const engineId = typeof editor.engine === 'string' ? (RENAMED_ENGINES[editor.engine] ?? editor.engine) : '';
  const engine = EDITOR_ENGINES.find((e) => e.id === engineId)?.id ?? d.editor.engine;
  const fontSize = Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, intOr(editor.fontSize, d.editor.fontSize)));

  return {
    editor: {
      fontSize,
      theme,
      colorThemes,
      wordWrap: typeof editor.wordWrap === 'boolean' ? editor.wordWrap : d.editor.wordWrap,
      tabSize: (TAB_SIZES as readonly number[]).includes(tabSize) ? tabSize : d.editor.tabSize,
      engine,
      smoothCaret: typeof editor.smoothCaret === 'boolean' ? editor.smoothCaret : d.editor.smoothCaret,
      minimap: typeof editor.minimap === 'boolean' ? editor.minimap : d.editor.minimap,
      showSystemUsage: typeof editor.showSystemUsage === 'boolean' ? editor.showSystemUsage : d.editor.showSystemUsage,
      gitChanges: typeof editor.gitChanges === 'boolean' ? editor.gitChanges : d.editor.gitChanges,
      accent: typeof editor.accent === 'string' && ACCENT_PATTERN.test(editor.accent) ? editor.accent.toLowerCase() : d.editor.accent,
      uiFont: typeof editor.uiFont === 'string' && FONT_FAMILY_PATTERN.test(editor.uiFont) ? editor.uiFont : '',
      statusBarHidden: Array.isArray(editor.statusBarHidden)
        ? [...new Set(editor.statusBarHidden.filter((id): id is string => typeof id === 'string' && STATUS_ITEM_ID.test(id)))].slice(0, 32)
        : [],
      fontFamily:
        typeof editor.fontFamily === 'string' && FONT_FAMILY_PATTERN.test(editor.fontFamily) ? editor.fontFamily : d.editor.fontFamily,
    },
    languages,
    limits: {
      memoryLimitMB: Math.max(MEMORY_LIMIT_MIN_MB, intOr(limits.memoryLimitMB, d.limits.memoryLimitMB)),
      outputLimitMB: Math.max(OUTPUT_LIMIT_MIN_MB, intOr(limits.outputLimitMB, d.limits.outputLimitMB)),
    },
    terminal: normalizeTerminal(raw.terminal, fontSize),
    keybindings,
  };
}
