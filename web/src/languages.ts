// The page's part of each language: its mark, and its colours in each editor engine. The
// languages themselves (names, extensions, starter code, how they run) come from the server
// (internal/language/definitions.go). The table has exactly its languages: one missing here,
// or a part of it missing, is a type error.
//
// Colours load when a file in the language is first shown (each `() => import(…)` is a file
// of its own), so a language nobody opens costs nothing. `null` instead of an engine's part
// means plain text there.
import type { Extension } from '@codemirror/state';
import type {} from 'ace-builds'; // the types of its mode files
import type { languages } from 'monaco-editor/editor/editor.api';
import type { LanguageId } from './api/languages.gen';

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

export const LANGUAGE_IDS = Object.keys(LANGUAGES) as LanguageId[];

/** The page's part of a language; null for plain text (and for one this page doesn't know). */
export function pageLanguage(id: string | undefined): PageLanguage | null {
  return id !== undefined && Object.hasOwn(LANGUAGES, id) ? LANGUAGES[id as LanguageId] : null;
}
