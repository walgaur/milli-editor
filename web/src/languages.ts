// The page's part of each language: its mark, and its colours in each editor engine. The
// languages themselves (names, extensions, starter code, how they run) come from the server
// (internal/language/definitions.go). The table has exactly its languages: one missing here,
// or a part of it missing, is a type error.
//
// And the formats: files that are written but not run (JSON, Markdown…). Only the page knows
// them, so they're here whole.
//
// Colours load when a file in the language is first shown (each `() => import(…)` is a file
// of its own), so a language nobody opens costs nothing. `null` instead of an engine's part
// means plain text there.
import type { Language, StreamParser } from '@codemirror/language';
import type { Extension } from '@codemirror/state';
import type {} from 'ace-builds'; // the types of its mode files
import type { languages } from 'monaco-editor/editor/editor.api';
import { LANGUAGE_NAMES, type LanguageId } from './api/languages.gen';
import { basename, extname } from './util/paths';

// The marks files have: flat, each language in a colour of its own (Python in its two), on the
// icons' 15 px grid (util/icons.ts). A colour is a pair, for light and dark surroundings; the
// browser picks by the colour scheme of where the mark stands.
type Ink = [light: string, dark: string];
const ink = ([light, dark]: Ink): string => `light-dark(${light}, ${dark})`;
const line = (d: string, color: Ink, width: number): string => `<path d="${d}" style="stroke: ${ink(color)}" stroke-width="${width}"/>`;
const fill = (d: string, color: Ink): string => `<path d="${d}" style="fill: ${ink(color)}" stroke="none"/>`;

const CPP: Ink = ['#2f68c9', '#6ea0f0'];
const SNAKE =
  'M7 1h.5C9.2 1 10 1.7 10 3v2c0 1.3-.7 2-2 2H6C4.7 7 4 7.7 4 9v1H3C1.7 10 1 9 1 7.5S1.8 5 3.2 5h4.3V4H4V3C4 1.7 5.2 1 7 1zM5.5 2v1h1V2z';

/** VS Code's grammar, by scope: the language's own first, then others it uses. */
export interface MonacoLanguage {
  /** Scope → file in engines/vscode/grammars (scripts/vscode-grammars.sh fetches them). */
  grammars: Record<string, string>;
  /** Comments, brackets and indentation: Monaco's own definition. */
  conf: () => Promise<{ conf: languages.LanguageConfiguration }>;
}

export interface AceLanguage {
  mode: string;
  load: () => Promise<unknown>;
}

export interface PageLanguage {
  /** SVG, on a 15 px grid. */
  mark: string;
  /** Its code is indented with tabs, not spaces (gofmt). */
  tabs?: true;
  monaco: MonacoLanguage | null;
  codemirror: (() => Promise<Extension>) | null;
  ace: AceLanguage | null;
}

const LANGUAGES: Record<LanguageId, PageLanguage> = {
  c: {
    mark: line('M10.8 4.7A4.3 4.3 0 1 0 10.8 10.3', ['#56678f', '#9aabd0'], 2),
    monaco: {
      grammars: { 'source.c': 'c.tmLanguage.json' },
      conf: () => import('monaco-editor/languages/definitions/cpp/cpp'),
    },
    codemirror: async () => (await import('@codemirror/lang-cpp')).cppLanguage,
    ace: { mode: 'c_cpp', load: () => import('ace-builds/src-noconflict/mode-c_cpp') },
  },
  cpp: {
    mark: line('M7 5.2A3.3 3.3 0 1 0 7 9.8', CPP, 1.9) + line('M9.5 6v3M8 7.5h3M13.5 6v3M12 7.5h3', CPP, 1.2),
    monaco: {
      grammars: { 'source.cpp': 'cpp.tmLanguage.json', 'source.cpp.embedded.macro': 'cpp.embedded.macro.tmLanguage.json' },
      conf: () => import('monaco-editor/languages/definitions/cpp/cpp'),
    },
    codemirror: async () => (await import('@codemirror/lang-cpp')).cppLanguage,
    ace: { mode: 'c_cpp', load: () => import('ace-builds/src-noconflict/mode-c_cpp') },
  },
  python: {
    mark: `${fill(SNAKE, ['#2f74b0', '#62a3dc'])}<g transform="rotate(180 7.5 7.5)">${fill(SNAKE, ['#c7950a', '#e6c453'])}</g>`,
    monaco: {
      grammars: { 'source.python': 'MagicPython.tmLanguage.json', 'source.regexp.python': 'MagicRegExp.tmLanguage.json' },
      conf: () => import('monaco-editor/languages/definitions/python/python'),
    },
    codemirror: async () => (await import('@codemirror/lang-python')).pythonLanguage,
    ace: { mode: 'python', load: () => import('ace-builds/src-noconflict/mode-python') },
  },
  javascript: {
    mark: line(
      'M5.5 4v5.7a1.9 1.9 0 0 1-3.6.7M13 5.5C12.6 4.5 11.7 4 10.6 4 9.3 4 8.4 4.7 8.4 5.7c0 2.4 4.7 1.2 4.7 3.8 0 1.2-1 2-2.4 2-1.3 0-2.2-.6-2.6-1.6',
      ['#a37a00', '#e6c453'],
      1.7,
    ),
    monaco: {
      grammars: { 'source.js': 'JavaScript.tmLanguage.json' },
      conf: () => import('monaco-editor/languages/definitions/javascript/javascript'),
    },
    codemirror: async () => (await import('@codemirror/lang-javascript')).javascriptLanguage,
    ace: { mode: 'javascript', load: () => import('ace-builds/src-noconflict/mode-javascript') },
  },
  java: {
    mark: line(
      'M2.5 6.5h8V9a3.5 3.5 0 0 1-3.5 3.5H6A3.5 3.5 0 0 1 2.5 9zM10.5 7.5h.8a1.6 1.6 0 0 1 0 3.2h-1.1M5 4.3C4.2 3.4 5.6 2.7 5 1.7M8 4.3c-.8-.9.6-1.6 0-2.6',
      ['#c2521f', '#ee8f62'],
      1.4,
    ),
    monaco: {
      grammars: { 'source.java': 'java.tmLanguage.json' },
      conf: () => import('monaco-editor/languages/definitions/java/java'),
    },
    codemirror: async () => (await import('@codemirror/lang-java')).javaLanguage,
    ace: { mode: 'java', load: () => import('ace-builds/src-noconflict/mode-java') },
  },
  go: {
    mark: line('M5.7 5.2A3 3 0 1 0 6.5 7.9H4.2M8.5 7.5a2.8 2.8 0 1 0 5.6 0 2.8 2.8 0 1 0-5.6 0', ['#0e88a6', '#56c4de'], 1.6),
    tabs: true,
    monaco: {
      grammars: { 'source.go': 'go.tmLanguage.json' },
      conf: () => import('monaco-editor/languages/definitions/go/go'),
    },
    codemirror: async () => (await import('@codemirror/lang-go')).goLanguage,
    ace: { mode: 'golang', load: () => import('ace-builds/src-noconflict/mode-golang') },
  },
};

export interface Format extends PageLanguage {
  name: string;
  extensions: string[];
  /** Files that have it by their whole name. */
  files?: string[];
}

const PAIRS = [
  { open: '{', close: '}' },
  { open: '[', close: ']' },
  { open: '"', close: '"' },
];
const BRACKETS: languages.CharacterPair[] = [
  ['{', '}'],
  ['[', ']'],
];

const FORMATS = {
  json: {
    name: 'JSON',
    extensions: ['.json', '.jsonc', '.jsonl', '.geojson', '.webmanifest', '.ipynb'],
    files: ['.babelrc', '.eslintrc', 'composer.lock'],
    mark: line('M5.5 2.5C3 2.5 5 7.5 2 7.5c3 0 1 5 3.5 5M9.5 2.5c2.5 0 .5 5 3.5 5-3 0-1 5-3.5 5M7.5 7.4v.2', ['#5c861c', '#a5cc66'], 1.5),
    monaco: {
      grammars: { 'source.json': 'JSON.tmLanguage.json' },
      // (Monaco has JSON only with a checker of its own, which comments are faults for.)
      conf: async () => ({
        conf: {
          comments: { lineComment: '//', blockComment: ['/*', '*/'] },
          brackets: BRACKETS,
          autoClosingPairs: PAIRS,
        },
      }),
    },
    codemirror: async () => {
      const { json } = await import('@codemirror/legacy-modes/mode/javascript');
      // It colours comments, but says JSON has none (Ctrl+/).
      const commentTokens = { line: '//', block: { open: '/*', close: '*/' } };
      return streamed({ ...json, languageData: { ...json.languageData, commentTokens } });
    },
    ace: { mode: 'json5', load: () => import('ace-builds/src-noconflict/mode-json5') },
  },
  yaml: {
    name: 'YAML',
    extensions: ['.yaml', '.yml'],
    files: ['.clang-format', '.clang-tidy', '.clangd'],
    mark: line('M3.5 2.5l4 5 4-5M7.5 7.5v5', ['#b0447a', '#e58fb8'], 1.8),
    monaco: {
      grammars: {
        'source.yaml': 'yaml.tmLanguage.json',
        'source.yaml.1.0': 'yaml-1.0.tmLanguage.json',
        'source.yaml.1.1': 'yaml-1.1.tmLanguage.json',
        'source.yaml.1.2': 'yaml-1.2.tmLanguage.json',
        'source.yaml.1.3': 'yaml-1.3.tmLanguage.json',
        'source.yaml.embedded': 'yaml-embedded.tmLanguage.json',
      },
      conf: () => import('monaco-editor/languages/definitions/yaml/yaml'),
    },
    codemirror: async () => (await import('@codemirror/lang-yaml')).yamlLanguage,
    ace: { mode: 'yaml', load: () => import('ace-builds/src-noconflict/mode-yaml') },
  },
  toml: {
    name: 'TOML',
    extensions: ['.toml'],
    files: ['Cargo.lock', 'Pipfile', 'poetry.lock', 'uv.lock'],
    mark: line('M4 2.5H1.5v10H4M11 2.5h2.5v10H11M4.5 5.5h6M7.5 5.5v4.6', ['#9a5530', '#dc9c74'], 1.5),
    monaco: {
      grammars: { 'source.toml': 'toml.tmLanguage.json' },
      conf: async () => ({
        conf: { comments: { lineComment: '#' }, brackets: BRACKETS, autoClosingPairs: [...PAIRS, { open: "'", close: "'" }] },
      }),
    },
    codemirror: async () => streamed((await import('@codemirror/legacy-modes/mode/toml')).toml),
    ace: { mode: 'toml', load: () => import('ace-builds/src-noconflict/mode-toml') },
  },
  markdown: {
    name: 'Markdown',
    extensions: ['.md', '.markdown'],
    mark: line('M1.5 10.5v-6L4 7.8l2.5-3.3v6M11 4.5v6M8.8 8.4l2.2 2.1 2.2-2.1', ['#3d748f', '#84b9d4'], 1.5),
    monaco: {
      grammars: { 'text.html.markdown': 'markdown.tmLanguage.json' },
      conf: () => import('monaco-editor/languages/definitions/markdown/markdown'),
    },
    codemirror: markdown,
    ace: { mode: 'markdown', load: () => import('ace-builds/src-noconflict/mode-markdown') },
  },
} satisfies Record<string, Format>;

export type FormatId = keyof typeof FORMATS;

/** One of CodeMirror's older, line by line languages. */
async function streamed(parser: StreamParser<unknown>): Promise<Extension> {
  return (await import('@codemirror/language')).StreamLanguage.define(parser);
}

/** CodeMirror's Markdown, with the code blocks in it coloured in their language. */
async function markdown(): Promise<Extension> {
  const [lang, { LanguageDescription, LanguageSupport }] = await Promise.all([
    import('@codemirror/lang-markdown'),
    import('@codemirror/language'),
  ]);
  const blocks = PAGE_LANGUAGES.filter((id) => id !== 'markdown').map((id) => {
    const load = pageLanguage(id)?.codemirror;
    return LanguageDescription.of({
      name: languageName(id),
      alias: [id, ...(BLOCK_NAMES[id] ?? [])],
      load: async () => new LanguageSupport((await load?.()) as Language),
    });
  });
  // Its keys (Enter goes on with a list) and what it does to pasted links stay out: the other
  // engines don't have them.
  return lang.markdown({
    base: lang.markdownLanguage,
    codeLanguages: blocks,
    addKeymap: false,
    pasteURLAsLink: false,
    completeHTMLTags: false,
  });
}

/** What code blocks call some languages, besides their id and name. */
const BLOCK_NAMES: Record<string, string[]> = {
  python: ['py'],
  javascript: ['js', 'mjs', 'cjs'],
  cpp: ['cc', 'cxx'],
  go: ['golang'],
  yaml: ['yml'],
};

const ALL: Record<string, PageLanguage> = { ...LANGUAGES, ...FORMATS };

/** Every language and format: what has colours and a mark. */
export const PAGE_LANGUAGES = Object.keys(ALL) as (LanguageId | FormatId)[];

/** The page's part of a language or format; null for plain text (and for one this page doesn't know). */
export function pageLanguage(id: string | undefined): PageLanguage | null {
  return id !== undefined && Object.hasOwn(ALL, id) ? ALL[id] : null;
}

/** What one of them is called. */
export function languageName(id: LanguageId | FormatId): string {
  return id in FORMATS ? FORMATS[id as FormatId].name : LANGUAGE_NAMES[id as LanguageId];
}

const formatByName = new Map<string, FormatId>();
for (const [id, { extensions, files = [] }] of Object.entries(FORMATS) as [FormatId, Format][])
  for (const name of [...extensions, ...files]) formatByName.set(name.toLowerCase(), id);

/** The format a file has by its name. */
export function formatOf(path: string): FormatId | undefined {
  return formatByName.get(basename(path).toLowerCase()) ?? formatByName.get(extname(path));
}
