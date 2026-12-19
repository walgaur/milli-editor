// Settings defaults and rules. The numbers, lists, patterns and defaults are the server's
// (internal/settings/rules.go), generated into settingsRules.gen.ts, so the page and the
// server never disagree about what a setting accepts. Normalizing follows the server's
// policy: numbers are clamped into range, unknown choices take their default, and invalid
// list entries are dropped.
import type { AutoSave, EditorEngineId, LanguageSettings, Settings, TerminalSettings, TerminalThemeId } from '../api/types';
import { DEFAULT_SETTINGS, FIELDS, type Field, RULES, type SettingPath } from './settingsRules.gen';

export const FONT_SIZE_MIN = RULES.fontSize.min;
export const FONT_SIZE_MAX = RULES.fontSize.max;
/** The editor's and the terminal's, each set on its own. */
export const DEFAULT_FONT_SIZE = DEFAULT_SETTINGS.editor.fontSize;
/** The app's own text size: what the UI is drawn at. */
export const DEFAULT_UI_FONT_SIZE = DEFAULT_SETTINGS.editor.uiFontSize;
export const TAB_SIZES = RULES.tabSizes;
export const MEMORY_LIMIT_MAX_MB = RULES.memoryLimitMB.max;
/** The autosave choices, as the Settings window and the command bar name them. */
export const AUTO_SAVES: readonly { id: AutoSave; name: string; hint: string }[] = [
  { id: 'off', name: 'Off', hint: 'Only Ctrl+S (and Run) save' },
  { id: 'delay', name: 'After a delay', hint: 'A moment after you stop typing' },
  { id: 'focus', name: 'When focus leaves', hint: 'Switching to another file, tab or window' },
];
/** At most this many programs added (and folders skipped) per language. */
export const MAX_TOOL_PATHS = RULES.maxToolPaths;

/** Editor engines, in the order shown in Settings. Each loads only when selected. */
export const EDITOR_ENGINES: { id: EditorEngineId; name: string; hint: string }[] = [
  { id: 'monaco', name: 'Monaco', hint: 'The VS Code editor. Most features, largest download.' },
  { id: 'codemirror', name: 'CodeMirror 6', hint: 'Fast and light, with search and multi-cursor.' },
  { id: 'ace', name: 'Ace', hint: 'Mature classic editor, VS Code-like feel.' },
];

/** An editor engine's display name ("CodeMirror 6"). */
export function engineName(id: EditorEngineId): string {
  return EDITOR_ENGINES.find((e) => e.id === id)?.name ?? id;
}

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

/** Terminal colour themes, in the order shown in Settings ("editor" matches the editor). */
export const TERMINAL_THEMES: { id: TerminalThemeId; name: string }[] = [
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

const pattern = (source: string): RegExp => new RegExp(source, 'u');
const COLOR_THEME_ID = pattern(RULES.colorThemeId);
const STATUS_ITEM_ID = pattern(RULES.statusItemId);
const KEYBINDING_ID = pattern(RULES.keybindingId);

export function defaultSettings(): Settings {
  return structuredClone(DEFAULT_SETTINGS);
}

export function defaultTerminal(): TerminalSettings {
  return structuredClone(DEFAULT_SETTINGS.terminal);
}

// ---------------------------------------------------------------- path checks
//
// The same checks as the server's checkToolPath and checkFolder (internal/settings/languages.go);
// settingsDefaults.test.ts runs them on the server's examples (PATH_CHECKS) so they stay the same.

/**
 * Why a compiler or interpreter path isn't accepted ("" = it is): a program name on PATH
 * ("python3.12") or a full path ("/opt/jdk/bin/java", "~/venvs/ml/bin/python"); "" means the usual one.
 */
export function toolPathProblem(p: string): string {
  if (p === '') return '';
  if (p.length > RULES.maxPathLength) return 'too long';
  if (/[\0\n\r]/.test(p)) return 'must be a single line';
  if (p.trim() !== p) return 'has spaces at the start or end';
  if (p.includes('/') && !p.startsWith('/') && !p.startsWith('~/')) {
    return 'must be a program name (python3) or a full path (/usr/bin/python3, ~/bin/python)';
  }
  return '';
}

/**
 * Why a folder or pattern to skip isn't accepted ("" = it is): "/opt/python", "~/.local/share/uv",
 * "* /uv/*", "uv" ("*" within a name, "**" any folders; without a leading / it matches at any depth).
 */
export function folderProblem(p: string): string {
  if (p === '') return 'empty';
  if (p.length > RULES.maxPathLength) return 'too long';
  if (/[\0\n\r]/.test(p)) return 'must be a single line';
  if (p.replace(/^[/*~]+|[/*~]+$/g, '') === '') return 'would skip everything';
  for (const name of p.split('/')) {
    if (!validGlob(name)) return `bad pattern "${name}"`;
  }
  return '';
}

/** Whether a name is a valid glob the way Go's path.Match parses it ([…] classes, \ escapes). */
function validGlob(name: string): boolean {
  for (let i = 0; i < name.length; i++) {
    const c = name[i];
    if (c === '\\') {
      if (++i >= name.length) return false; // a trailing backslash
    } else if (c === '[') {
      let j = i + 1;
      if (name[j] === '^') j++;
      let first = true;
      for (; j < name.length && (first || name[j] !== ']'); j++, first = false) {
        if (name[j] === '\\') j++;
        if (name[j + 1] === '-' && name[j + 2] !== undefined && name[j + 2] !== ']') j += 2;
      }
      if (j >= name.length || first) return false; // unclosed or empty class
      i = j;
    }
  }
  return true;
}

// ---------------------------------------------------------------- normalizing

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function clampInt(v: unknown, range: { min: number; max: number }, fallback: number): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : fallback;
  return Math.min(range.max, Math.max(range.min, n));
}

function oneOf<T>(v: unknown, values: readonly T[], fallback: T): T {
  return values.includes(v as T) ? (v as T) : fallback;
}

function matching(v: unknown, re: RegExp, fallback: string): string {
  return typeof v === 'string' && re.test(v) ? v : fallback;
}

function bool(v: unknown, fallback: boolean): boolean {
  return typeof v === 'boolean' ? v : fallback;
}

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : [];
}

/** Keeps the valid entries of a list, without duplicates, at most `max`. */
function cleanList(list: string[], valid: (s: string) => boolean, max: number): string[] {
  return [...new Set(list.filter(valid))].slice(0, max);
}

function normalizeLanguage(raw: Record<string, unknown>): LanguageSettings {
  const out: LanguageSettings = { flags: typeof raw.flags === 'string' ? raw.flags : '' };
  const paths = cleanList(
    strings(raw.paths).map((p) => p.trim()),
    (p) => p !== '' && toolPathProblem(p) === '',
    MAX_TOOL_PATHS,
  );
  if (paths.length > 0) out.paths = paths;
  const program = typeof raw.program === 'string' ? raw.program.trim() : '';
  if (program !== '' && toolPathProblem(program) === '') out.program = program;
  const skip = cleanList(
    strings(raw.skip).map((p) => {
      const t = p.trim();
      return t.length > 1 ? t.replace(/\/+$/, '') : t;
    }),
    (p) => folderProblem(p) === '',
    MAX_TOOL_PATHS,
  );
  if (skip.length > 0) out.skip = skip;
  return out;
}

/** The settings whose checks are written out (kind "special"), each like its rule on the server. */
const SPECIAL: Record<string, (v: unknown) => unknown> = {
  // Theme ids are checked against each engine's catalog where they're used. One theme for an
  // engine (settings kept by a page from before theme pairs) becomes both of its themes.
  'editor.colorThemes': (v) => {
    const out: Settings['editor']['colorThemes'] = {};
    const id = (x: unknown): string => (typeof x === 'string' && COLOR_THEME_ID.test(x) ? x : '');
    if (isObject(v)) {
      for (const [engine, pair] of Object.entries(v)) {
        if (!RULES.engines.includes(engine)) continue;
        if (typeof pair === 'string') out[engine as EditorEngineId] = { dark: id(pair), light: id(pair) };
        else if (isObject(pair)) out[engine as EditorEngineId] = { dark: id(pair.dark), light: id(pair.light) };
      }
    }
    return out;
  },
  'editor.statusBarHidden': (v) => cleanList(strings(v), (id) => STATUS_ITEM_ID.test(id), RULES.maxStatusHidden),
  languages: (v) => {
    const out: Settings['languages'] = {};
    if (isObject(v)) {
      for (const [id, value] of Object.entries(v)) {
        if (isObject(value)) out[id] = normalizeLanguage(value);
      }
    }
    return out;
  },
  'terminal.shell': (v) => {
    const shell = typeof v === 'string' ? v.trim() : '';
    return shell.length <= RULES.maxShellLength && !/[\0\n\r]/.test(shell) ? shell : '';
  },
  keybindings: (v) => {
    const out: Settings['keybindings'] = {};
    if (isObject(v)) {
      for (const id of Object.keys(v).sort()) {
        const combo = v[id];
        if (Object.keys(out).length >= RULES.maxKeybindings) break;
        if (typeof combo === 'string' && KEYBINDING_ID.test(id) && combo.length <= RULES.maxKeyComboLength) out[id] = combo;
      }
    }
    return out;
  },
};

const patterns = new Map<string, RegExp>();

/** What a setting accepts, from the server's rules. */
export function fieldOf(path: SettingPath): Field {
  const f = FIELDS.find((x) => x.path === path);
  if (!f) throw new Error(`no setting ${path}`);
  return f;
}

/** A setting's value put right, the way the server's rule does (`def` is its default). */
function normalizeField(f: Field, v: unknown, def: unknown): unknown {
  switch (f.kind) {
    case 'number':
      return clampInt(v, { min: f.min ?? 0, max: f.max ?? 0 }, def as number);
    case 'choice':
      return oneOf(v, f.values ?? [], def);
    case 'text': {
      let re = patterns.get(f.path);
      if (!re) patterns.set(f.path, (re = pattern(f.pattern ?? '')));
      const text = matching(v, re, def as string);
      return f.lower ? text.toLowerCase() : text;
    }
    case 'toggle':
      return bool(v, def as boolean);
    case 'special': {
      const put = SPECIAL[f.path];
      if (!put) throw new Error(`no check for the setting ${f.path}`);
      return put(v);
    }
  }
}

/** The value at a path in a settings document ("editor.fontSize"); undefined where there's none. */
export function settingAt(doc: unknown, path: string): unknown {
  let v = doc;
  for (const key of path.split('.')) v = isObject(v) ? v[key] : undefined;
  return v;
}

/** Puts a value at a path in a settings document ("editor.fontSize"). */
export function putSetting(doc: Settings, path: string, value: unknown): void {
  const keys = path.split('.');
  const last = keys.pop() as string;
  let v = doc as unknown as Record<string, unknown>;
  for (const key of keys) v = v[key] as Record<string, unknown>;
  v[last] = value;
}

/**
 * Coerces any (possibly partial or stale) value into a valid Settings document: each
 * setting (FIELDS, from the server's rules) is put right the way the server's Normalize
 * does; a missing one gets its default.
 */
export function normalizeSettings(raw: unknown): Settings {
  const d = defaultSettings();
  const settings = defaultSettings();
  for (const f of FIELDS) {
    putSetting(settings, f.path, normalizeField(f, settingAt(raw, f.path), settingAt(d, f.path)));
  }
  if (isObject(raw) && typeof raw.version === 'string') settings.version = raw.version;
  return settings;
}
