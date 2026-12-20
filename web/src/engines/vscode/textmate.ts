// VS Code's syntax coloring for Monaco: VS Code's TextMate grammars, tokenized by
// vscode-textmate with the oniguruma regex engine (WASM), colored by VS Code's theme files.
// These are the same libraries, grammars and themes VS Code uses, so code looks the same.
//
// Monaco can't take TextMate colors directly, so each token is named after its resolved
// style ("c<color index>[.f<font style>][.comment|.string|.regex]") and the Monaco theme gets
// one rule per color/style from the TextMate registry's color map (the approach Shiki uses).
import * as monaco from 'monaco-editor/editor/editor.api';
import { loadWASM, OnigScanner, OnigString } from 'vscode-oniguruma';
import onigWasmUrl from 'vscode-oniguruma/release/onig.wasm?url';
import { type IGrammar, INITIAL, type IRawTheme, parseRawGrammar, Registry, type StateStack } from 'vscode-textmate';
import { type HighlightId, highlightId } from '../engine';

type IRawThemeSetting = IRawTheme['settings'][number];

/** Monaco language id → root grammar scope. */
const LANGUAGE_SCOPES: Record<HighlightId, string> = {
  c: 'source.c',
  cpp: 'source.cpp',
  python: 'source.python',
  javascript: 'source.js',
  java: 'source.java',
};

/** Grammar scope → file in ./grammars. Other scopes the grammars reference (asm, glsl, ...) aren't bundled. */
const GRAMMAR_FILES: Record<string, string> = {
  'source.c': 'c.tmLanguage.json',
  'source.cpp': 'cpp.tmLanguage.json',
  'source.cpp.embedded.macro': 'cpp.embedded.macro.tmLanguage.json',
  'source.python': 'MagicPython.tmLanguage.json',
  'source.regexp.python': 'MagicRegExp.tmLanguage.json',
  'source.js': 'JavaScript.tmLanguage.json',
  'source.java': 'java.tmLanguage.json',
};

const grammarSources = import.meta.glob<string>('./grammars/*.json', { query: '?raw', import: 'default' });
const themeSources = import.meta.glob<string>('./themes/*.json', { query: '?raw', import: 'default' });

export type ThemeKind = 'dark' | 'light' | 'hc-dark' | 'hc-light';

/** milli theme id → VS Code theme file and kind (VS Code's uiTheme), and colours changed. */
const VSCODE_THEMES: Record<string, { file: string; kind: ThemeKind; colors?: Record<string, string> }> = {
  // Default: VS Code's 2026 themes, on the tone of Milli's sections (theme.css --surface)
  // so the editor is one section among the others, with a current line that shows.
  'milli-dark': {
    file: '2026-dark.json',
    kind: 'dark',
    colors: {
      'editor.background': '#1E1F24',
      'editorGutter.background': '#1E1F24',
      'editorStickyScroll.background': '#1E1F24',
      'editor.lineHighlightBackground': '#2A2B31',
    },
  },
  'milli-light': { file: '2026-light.json', kind: 'light', colors: { 'editor.lineHighlightBackground': '#F0F0F0' } },
  'dark-2026': { file: '2026-dark.json', kind: 'dark' },
  'light-2026': { file: '2026-light.json', kind: 'light' },
  'dark-modern': { file: 'dark_modern.json', kind: 'dark' },
  'light-modern': { file: 'light_modern.json', kind: 'light' },
  'dark-plus': { file: 'dark_plus.json', kind: 'dark' },
  'light-plus': { file: 'light_plus.json', kind: 'light' },
  'dark-vs': { file: 'dark_vs.json', kind: 'dark' },
  'light-vs': { file: 'light_vs.json', kind: 'light' },
  'hc-black': { file: 'hc_black.json', kind: 'hc-dark' },
  'hc-light': { file: 'hc_light.json', kind: 'hc-light' },
};

/** VS Code's defaults for editor.background / editor.foreground when a theme doesn't set them. */
const DEFAULT_COLORS: Record<ThemeKind, { background: string; foreground: string }> = {
  dark: { background: '#1E1E1E', foreground: '#BBBBBB' },
  light: { background: '#FFFFFF', foreground: '#333333' },
  'hc-dark': { background: '#000000', foreground: '#FFFFFF' },
  'hc-light': { background: '#FFFFFF', foreground: '#292929' },
};

const MONACO_BASE: Record<ThemeKind, monaco.editor.BuiltinTheme> = {
  dark: 'vs-dark',
  light: 'vs',
  'hc-dark': 'hc-black',
  'hc-light': 'hc-light',
};

interface ThemeFile {
  include?: string;
  colors?: Record<string, string>;
  tokenColors?: IRawThemeSetting[];
}

async function readThemeFile(file: string): Promise<ThemeFile> {
  const load = themeSources[`./themes/${file}`];
  if (!load) throw new Error(`unknown theme file ${file}`);
  return JSON.parse(await load()) as ThemeFile;
}

/**
 * Resolves a theme's include chain the way VS Code does: included colors are overridden by
 * the including theme, token rules are concatenated (included first).
 */
async function resolveThemeFile(file: string, depth = 0): Promise<{ colors: Record<string, string>; tokenColors: IRawThemeSetting[] }> {
  const theme = await readThemeFile(file);
  let colors: Record<string, string> = {};
  let tokenColors: IRawThemeSetting[] = [];
  if (theme.include && depth < 8) {
    const parent = await resolveThemeFile(theme.include.replace(/^\.\//, ''), depth + 1);
    colors = parent.colors;
    tokenColors = parent.tokenColors;
  }
  return {
    colors: { ...colors, ...(theme.colors ?? {}) },
    tokenColors: [...tokenColors, ...(Array.isArray(theme.tokenColors) ? theme.tokenColors : [])],
  };
}

/** #RGB, #RGBA, #RRGGBB or #RRGGBBAA → #RRGGBB, blending any alpha over `background`. */
function opaqueHex(color: string, background: string): string {
  let hex = color.replace('#', '');
  if (hex.length === 3 || hex.length === 4) hex = [...hex].map((c) => c + c).join('');
  if (!/^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(hex)) return background;
  if (hex.length === 6) return `#${hex}`.toUpperCase();
  const alpha = parseInt(hex.slice(6), 16) / 255;
  const bg = background.replace('#', '');
  const mix = (i: number): string =>
    Math.round(parseInt(hex.slice(i, i + 2), 16) * alpha + parseInt(bg.slice(i, i + 2), 16) * (1 - alpha))
      .toString(16)
      .padStart(2, '0');
  return `#${mix(0)}${mix(2)}${mix(4)}`.toUpperCase();
}

export interface LoadedTheme {
  kind: ThemeKind;
  colors: Record<string, string>;
  background: string;
  foreground: string;
  /** The TextMate theme, as VS Code builds it (editor colors as the default rule). */
  raw: IRawTheme;
}

const loadedThemes = new Map<string, Promise<LoadedTheme>>();

function loadVSCodeTheme(id: string): Promise<LoadedTheme> {
  let promise = loadedThemes.get(id);
  if (!promise) {
    promise = (async () => {
      const meta = VSCODE_THEMES[id];
      if (!meta) throw new Error(`unknown theme ${id}`);
      const file = await resolveThemeFile(meta.file);
      const colors = { ...file.colors, ...meta.colors };
      const tokenColors = file.tokenColors;
      const defaults = DEFAULT_COLORS[meta.kind];
      const background = opaqueHex(colors['editor.background'] ?? defaults.background, defaults.background);
      const foreground = opaqueHex(colors['editor.foreground'] ?? defaults.foreground, background);
      // Like VS Code: a default rule from the editor colors, then every rule that has a scope.
      const settings: IRawThemeSetting[] = [{ settings: { foreground, background } }, ...tokenColors.filter((r) => r.scope && r.settings)];
      return { kind: meta.kind, colors, background, foreground, raw: { name: id, settings } };
    })();
    loadedThemes.set(id, promise);
    promise.catch(() => loadedThemes.delete(id));
  }
  return promise;
}

// ---------------------------------------------------------------- registry + tokenization

let registryPromise: Promise<Registry> | null = null;

function getRegistry(): Promise<Registry> {
  registryPromise ??= (async () => {
    const wasm = await fetch(onigWasmUrl).then((r) => {
      if (!r.ok) throw new Error(`oniguruma: HTTP ${r.status}`);
      return r.arrayBuffer();
    });
    await loadWASM(wasm);
    return new Registry({
      onigLib: Promise.resolve({
        createOnigScanner: (patterns: string[]) => new OnigScanner(patterns),
        createOnigString: (s: string) => new OnigString(s),
      }),
      loadGrammar: async (scopeName) => {
        const file = GRAMMAR_FILES[scopeName];
        const load = file ? grammarSources[`./grammars/${file}`] : undefined;
        return load ? parseRawGrammar(await load(), file) : null;
      },
    });
  })();
  registryPromise.catch(() => (registryPromise = null));
  return registryPromise;
}

class TokenizerState implements monaco.languages.IState {
  constructor(readonly stack: StateStack) {}
  clone(): TokenizerState {
    return new TokenizerState(this.stack.clone());
  }
  equals(other: monaco.languages.IState): boolean {
    return other instanceof TokenizerState && (other === this || other.stack.equals(this.stack));
  }
}

// vscode-textmate's encoded token metadata (EncodedTokenAttributes).
const TOKEN_TYPE_MASK = 0x300;
const TOKEN_TYPE_OFFSET = 8;
const FONT_STYLE_MASK = 0x7800;
const FONT_STYLE_OFFSET = 11;
const FOREGROUND_MASK = 0xff8000;
const FOREGROUND_OFFSET = 15;
const STANDARD_TYPES = ['', '.comment', '.string', '.regex'];
/** VS Code's tokenization time budget per line (ms); the rest of a long line stays plain. */
const LINE_TIME_LIMIT_MS = 500;

/** Token name for a metadata value: its color, font style and Monaco standard type. */
function tokenName(metadata: number): string {
  const fg = (metadata & FOREGROUND_MASK) >>> FOREGROUND_OFFSET;
  const fs = (metadata & FONT_STYLE_MASK) >>> FONT_STYLE_OFFSET;
  const type = (metadata & TOKEN_TYPE_MASK) >>> TOKEN_TYPE_OFFSET;
  // The standard type lets Monaco skip brackets in strings and comments (bracket colors).
  return `c${fg}${fs > 0 ? `.f${fs}` : ''}${STANDARD_TYPES[type] ?? ''}`;
}

function tokensProvider(grammar: IGrammar): monaco.languages.TokensProvider {
  return {
    getInitialState: () => new TokenizerState(INITIAL),
    tokenize(line, state) {
      const result = grammar.tokenizeLine2(line, (state as TokenizerState).stack, LINE_TIME_LIMIT_MS);
      const tokens: monaco.languages.IToken[] = [];
      const data = result.tokens;
      let previous = '';
      for (let i = 0; i < data.length; i += 2) {
        if (data[i] >= line.length && i > 0) break;
        const scopes = tokenName(data[i + 1]);
        if (scopes !== previous) tokens.push({ startIndex: data[i], scopes });
        previous = scopes;
      }
      return { tokens, endState: new TokenizerState(result.stoppedEarly ? (state as TokenizerState).stack : result.ruleStack) };
    },
  };
}

const FONT_STYLES: [bit: number, css: string][] = [
  [1, 'italic'],
  [2, 'bold'],
  [4, 'underline'],
  [8, 'strikethrough'],
];

/** Monaco token rules for every color in the registry's color map, in every font style. */
function themeRules(colorMap: string[], background: string): monaco.editor.ITokenThemeRule[] {
  const rules: monaco.editor.ITokenThemeRule[] = [];
  for (let i = 1; i < colorMap.length; i++) {
    const foreground = opaqueHex(colorMap[i], background).slice(1);
    rules.push({ token: `c${i}`, foreground });
    for (let fs = 1; fs < 16; fs++) {
      const fontStyle = FONT_STYLES.filter(([bit]) => fs & bit)
        .map(([, css]) => css)
        .join(' ');
      rules.push({ token: `c${i}.f${fs}`, foreground, fontStyle });
    }
  }
  return rules;
}

let appliedSeq = 0;
let themeApplied = false;
/** Languages Monaco has seen a model for: only their grammars are loaded. */
const encountered = new Set<string>();
const providerRegistrations = new Map<string, monaco.IDisposable>();

/** (Re-)registers a language's tokens provider; Monaco then re-tokenizes its models. */
async function registerProvider(languageId: string): Promise<void> {
  const registry = await getRegistry();
  const lang = highlightId(languageId);
  if (!lang) return;
  const grammar = await registry.loadGrammar(LANGUAGE_SCOPES[lang]);
  if (!grammar) return;
  providerRegistrations.get(languageId)?.dispose();
  providerRegistrations.set(languageId, monaco.languages.setTokensProvider(languageId, tokensProvider(grammar)));
}

type ConfModule = { conf: monaco.languages.LanguageConfiguration };

/** Monaco language registrations. Comments, brackets and indentation rules come from Monaco's own definitions. */
const LANGUAGES: (monaco.languages.ILanguageExtensionPoint & { conf: () => Promise<ConfModule> })[] = [
  { id: 'c', extensions: ['.c', '.h'], aliases: ['C', 'c'], conf: () => import('monaco-editor/languages/definitions/cpp/cpp') },
  {
    id: 'cpp',
    extensions: ['.cpp', '.cc', '.cxx', '.hpp', '.hh', '.hxx'],
    aliases: ['C++', 'Cpp', 'cpp'],
    conf: () => import('monaco-editor/languages/definitions/cpp/cpp'),
  },
  {
    id: 'python',
    extensions: ['.py', '.pyw'],
    aliases: ['Python', 'py'],
    conf: () => import('monaco-editor/languages/definitions/python/python'),
  },
  {
    id: 'javascript',
    extensions: ['.js', '.mjs', '.cjs'],
    aliases: ['JavaScript', 'js'],
    conf: () => import('monaco-editor/languages/definitions/javascript/javascript'),
  },
  {
    id: 'java',
    extensions: ['.java'],
    aliases: ['Java', 'java'],
    conf: () => import('monaco-editor/languages/definitions/java/java'),
  },
];

/**
 * Registers C, C++, Python, JavaScript and Java with Monaco. A language's configuration and grammar load the
 * first time a document in that language is opened.
 */
export function registerTextMateLanguages(): void {
  for (const { conf, ...language } of LANGUAGES) {
    const languageId = language.id;
    monaco.languages.register(language);
    monaco.languages.onLanguageEncountered(languageId, () => {
      void conf().then((m) => monaco.languages.setLanguageConfiguration(languageId, m.conf));
      encountered.add(languageId);
      if (themeApplied) void registerProvider(languageId).catch((err: unknown) => console.error(`milli: ${languageId} grammar`, err));
    });
  }
}

/**
 * Applies a VS Code theme to Monaco: TextMate token colors, Monaco editor colors, and fresh
 * tokenization of every model (token names depend on the theme's color map). Returns the
 * loaded theme, or null when a newer call superseded this one.
 */
export async function applyVSCodeTheme(id: string): Promise<LoadedTheme | null> {
  const seq = ++appliedSeq;
  const [registry, theme] = await Promise.all([getRegistry(), loadVSCodeTheme(id)]);
  if (seq !== appliedSeq) return null;
  registry.setTheme(theme.raw);
  const name = `milli-vscode-${id}`;
  monaco.editor.defineTheme(name, {
    base: MONACO_BASE[theme.kind],
    inherit: true,
    rules: [
      { token: '', foreground: theme.foreground.slice(1), background: theme.background.slice(1) },
      ...themeRules(registry.getColorMap(), theme.background),
    ],
    colors: theme.colors,
  });
  monaco.editor.setTheme(name);
  themeApplied = true;
  await Promise.all([...encountered].map((languageId) => registerProvider(languageId)));
  return theme;
}
