// The page's part of each language: its logo, and its colours in each editor engine. The
// languages themselves (names, extensions, starter code, how they run) come from the server
// (internal/language/definitions.go). The table has exactly its languages: one missing here,
// or a part of it missing, is a type error.
//
// Colours load when a file in the language is first shown (each `() => import(…)` is a file
// of its own), so a language nobody opens costs nothing. `null` instead of an engine's part
// means plain text there.
import type { Extension } from '@codemirror/state';
import type {} from 'ace-builds'; // the types of its mode files
import cLogo from 'devicon/icons/c/c-original.svg?raw';
import cppLogo from 'devicon/icons/cplusplus/cplusplus-original.svg?raw';
import goLogo from 'devicon/icons/go/go-original.svg?raw';
import javaLogo from 'devicon/icons/java/java-original.svg?raw';
import jsLogo from 'devicon/icons/javascript/javascript-original.svg?raw';
import pythonLogo from 'devicon/icons/python/python-original.svg?raw';
import type { languages } from 'monaco-editor/editor/editor.api';
import type { LanguageId } from './api/languages.gen';

/**
 * A language's own logo (devicon, MIT; see THIRD_PARTY.md). The logos fill their 128-unit
 * boxes very differently (C's solid letter reaches every edge, Python sits well inside), so
 * each one is re-framed: `ink` is where the logo is drawn (its getBBox()) and `fill` how
 * much of the icon's box its longer side takes. Solid shapes look bigger than open ones, so
 * they get less.
 */
export interface Logo {
  svg: string;
  ink: [x: number, y: number, w: number, h: number];
  fill: number;
}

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
  logo: Logo;
  /** Its code is indented with tabs, not spaces (gofmt). */
  tabs?: true;
  monaco: MonacoLanguage | null;
  codemirror: (() => Promise<Extension>) | null;
  ace: AceLanguage | null;
}

const LANGUAGES: Record<LanguageId, PageLanguage> = {
  c: {
    logo: { svg: cLogo, ink: [3, 0, 122, 128], fill: 0.8 },
    monaco: {
      grammars: { 'source.c': 'c.tmLanguage.json' },
      conf: () => import('monaco-editor/languages/definitions/cpp/cpp'),
    },
    codemirror: async () => (await import('@codemirror/lang-cpp')).cppLanguage,
    ace: { mode: 'c_cpp', load: () => import('ace-builds/src-noconflict/mode-c_cpp') },
  },
  cpp: {
    logo: { svg: cppLogo, ink: [6.5, 0, 113.75, 128], fill: 0.92 },
    monaco: {
      grammars: { 'source.cpp': 'cpp.tmLanguage.json', 'source.cpp.embedded.macro': 'cpp.embedded.macro.tmLanguage.json' },
      conf: () => import('monaco-editor/languages/definitions/cpp/cpp'),
    },
    codemirror: async () => (await import('@codemirror/lang-cpp')).cppLanguage,
    ace: { mode: 'c_cpp', load: () => import('ace-builds/src-noconflict/mode-c_cpp') },
  },
  python: {
    logo: { svg: pythonLogo, ink: [12.75, 12.25, 102.5, 110.75], fill: 0.88 },
    monaco: {
      grammars: { 'source.python': 'MagicPython.tmLanguage.json', 'source.regexp.python': 'MagicRegExp.tmLanguage.json' },
      conf: () => import('monaco-editor/languages/definitions/python/python'),
    },
    codemirror: async () => (await import('@codemirror/lang-python')).pythonLanguage,
    ace: { mode: 'python', load: () => import('ace-builds/src-noconflict/mode-python') },
  },
  javascript: {
    logo: { svg: jsLogo, ink: [1.25, 1.25, 125.5, 125.5], fill: 0.8 },
    monaco: {
      grammars: { 'source.js': 'JavaScript.tmLanguage.json' },
      conf: () => import('monaco-editor/languages/definitions/javascript/javascript'),
    },
    codemirror: async () => (await import('@codemirror/lang-javascript')).javascriptLanguage,
    ace: { mode: 'javascript', load: () => import('ace-builds/src-noconflict/mode-javascript') },
  },
  java: {
    logo: { svg: javaLogo, ink: [18, 1.5, 92, 125], fill: 1 },
    monaco: {
      grammars: { 'source.java': 'java.tmLanguage.json' },
      conf: () => import('monaco-editor/languages/definitions/java/java'),
    },
    codemirror: async () => (await import('@codemirror/lang-java')).javaLanguage,
    ace: { mode: 'java', load: () => import('ace-builds/src-noconflict/mode-java') },
  },
  go: {
    logo: { svg: goLogo, ink: [20, 3.7, 88.3, 120.1], fill: 1 },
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
