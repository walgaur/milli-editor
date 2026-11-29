// Color themes shared by every engine. Each palette describes editor chrome and syntax roles;
// each engine maps the roles onto its own tokens, so a theme looks the same everywhere (as far
// as each engine's tokenizer can tell the roles apart).
//
// Sources (exact values, no approximations unless noted):
// - VS Code "Dark 2026": the 2026-dark.json shipped with VS Code 1.143 (as installed here in
//   VSCodium), with its include chain resolved (Dark Modern → Dark+ → Dark VS) the way VS Code
//   does: the most specific matching rule wins, later files win ties. Checked against pixel
//   colors of a real VSCodium screenshot. (GitHub's main branch has since recolored keyword and
//   storage to #569cd6; this follows the shipped release.) It defines no semanticTokenColors.
// - Monokai: Sublime Text 4 (Build 4215) "Color Scheme - Default/Monokai.sublime-color-scheme",
//   HSL variables converted to hex. Line-number colors come from Sublime's UI theme, not the
//   scheme, so those two are approximations.
import type { ColorTheme, EditorSettings } from '../api/types';

export interface SyntaxStyle {
  color: string;
  italic?: boolean;
}

export type SyntaxRole =
  | 'comment'
  | 'string'
  | 'escape'
  | 'char'
  | 'number'
  | 'constant' // true, false, null, None
  | 'keyword' // control flow: if, else, for, while, return, break, #include, import …
  | 'declKeyword' // other keywords: def, class, lambda, namespace, struct …
  | 'operatorKeyword' // sizeof, new, delete; Python and, or, not, in, is
  | 'typeKeyword' // int, char, void, double …
  | 'modifier' // const, static, extern …
  | 'type' // type and class names
  | 'functionDef' // name of a function (or class) where it is defined
  | 'functionCall'
  | 'builtin' // print, printf, len …
  | 'variable'
  | 'parameter'
  | 'self' // self, this
  | 'operator'
  | 'punctuation'
  | 'preprocessor'
  | 'includePath'
  | 'decorator';

export interface EditorPalette {
  /** Unique id, used for engine theme names. */
  id: string;
  dark: boolean;
  background: string;
  foreground: string;
  /** Current-line highlight: a background fill, or a 2 px border when `lineHighlightBorder`. */
  lineHighlight: string;
  lineHighlightBorder?: boolean;
  selection: string;
  cursor: string;
  lineNumber: string;
  lineNumberActive: string;
  /** Color nested bracket pairs (VS Code's default; Sublime doesn't). */
  bracketPairColors: boolean;
  /** Highlight of the bracket matching the one at the cursor. */
  bracketMatch?: { background: string; border: string };
  syntax: Record<SyntaxRole, SyntaxStyle>;
}

const vscodeDark2026: EditorPalette = {
  id: 'vscode-dark-2026',
  dark: true,
  background: '#121314',
  foreground: '#bbbebf',
  lineHighlight: '#242526',
  selection: '#276782dd',
  cursor: '#bbbebf',
  lineNumber: '#858889',
  lineNumberActive: '#bbbebf',
  bracketPairColors: true,
  bracketMatch: { background: '#3994bc55', border: '#2a2b2c' },
  syntax: {
    comment: { color: '#8b949e' },
    string: { color: '#a5d6ff' },
    escape: { color: '#d7ba7d' }, // constant.character.escape (Dark+, more specific than 2026's constant.character)
    char: { color: '#a5d6ff' }, // C char literals are string.quoted.single
    number: { color: '#b5cea8' }, // constant.numeric (Dark VS, more specific than 2026's constant)
    constant: { color: '#569cd6' }, // constant.language (Dark VS)
    keyword: { color: '#c586c0' }, // keyword.control (Dark+; more specific than 2026's keyword)
    declKeyword: { color: '#ff7b72' }, // keyword, storage.type (2026)
    operatorKeyword: { color: '#569cd6' }, // keyword.operator.sizeof/new, keyword.operator.logical (Dark+)
    typeKeyword: { color: '#ff7b72' }, // storage.type (2026)
    modifier: { color: '#569cd6' }, // storage.modifier (Dark+; more specific than 2026's storage)
    type: { color: '#4ec9b0' }, // entity.name.type, support.type (Dark+)
    functionDef: { color: '#d2a8ff' }, // entity.name.function
    functionCall: { color: '#d2a8ff' },
    builtin: { color: '#dcdcaa' }, // support.function (Dark+)
    variable: { color: '#c9d1d9' }, // variable.other
    parameter: { color: '#ffa657' }, // variable
    self: { color: '#79c0ff' }, // variable.language
    operator: { color: '#d4d4d4' }, // keyword.operator (Dark VS)
    punctuation: { color: '#bbbebf' },
    preprocessor: { color: '#c586c0' }, // keyword.control.directive (Dark+)
    includePath: { color: '#a5d6ff' },
    decorator: { color: '#d2a8ff' },
  },
};

// Sublime Text 4 Monokai variables (HSL → hex).
const ST = {
  black3: '#282923', // background
  white3: '#f8f8f2', // foreground
  white2: '#f8f8f1',
  yellow4: '#3e3d32', // line highlight
  grey: '#555449b3', // selection: hsla(55, 8%, 31%, 0.7)
  yellow5: '#74705d', // comment
  yellow: '#e7db74', // string
  purple: '#ac80ff', // number, constants
  red2: '#f92472', // keyword, storage
  blue: '#67d8ef', // storage.type (italic), calls, library
  yellow2: '#a6e22c', // entity names (definitions)
  orange: '#fd9621', // parameters, self (italic)
};

const monokaiST4: EditorPalette = {
  id: 'monokai-st4',
  dark: true,
  background: ST.black3,
  foreground: ST.white3,
  lineHighlight: ST.yellow4,
  selection: ST.grey,
  cursor: `${ST.white2}e6`, // alpha 0.9
  lineNumber: '#90908a', // approximation: Sublime's gutter color comes from the UI theme
  lineNumberActive: ST.white3,
  bracketPairColors: false,
  syntax: {
    comment: { color: ST.yellow5 },
    string: { color: ST.yellow },
    escape: { color: ST.purple }, // constant.character.escape
    char: { color: ST.yellow }, // C char literals are strings in Sublime's C syntax
    number: { color: ST.purple },
    constant: { color: ST.purple },
    keyword: { color: ST.red2 },
    declKeyword: { color: ST.red2 }, // keyword.declaration (def, class)
    operatorKeyword: { color: ST.red2 }, // keyword.operator.word
    typeKeyword: { color: ST.blue, italic: true }, // storage.type
    modifier: { color: ST.red2 }, // storage.modifier
    type: { color: ST.blue, italic: true }, // support.type / support.class
    functionDef: { color: ST.yellow2 }, // entity.name
    functionCall: { color: ST.blue }, // variable.function
    builtin: { color: ST.blue }, // support.function
    variable: { color: ST.white3 },
    parameter: { color: ST.orange, italic: true },
    self: { color: ST.orange, italic: true }, // variable.language
    operator: { color: ST.white3 }, // ST4 excludes C/C++ operators from the keyword color
    punctuation: { color: ST.white3 },
    preprocessor: { color: ST.red2 },
    includePath: { color: ST.yellow },
    decorator: { color: ST.blue }, // variable.annotation
  },
};

/** Color themes offered in Settings, in display order. */
export const COLOR_THEME_OPTIONS: { id: ColorTheme; name: string }[] = [
  { id: 'default', name: 'Default' },
  { id: 'vscode-dark-2026', name: 'VS Code Dark 2026' },
  { id: 'monokai', name: 'Monokai (Sublime Text 4)' },
];

/**
 * The palette for the current settings, or null for the engines' own default themes. VS Code Dark 2026 and Monokai are dark-only.
 */
export function paletteFor(s: EditorSettings): EditorPalette | null {
  switch (s.colorTheme) {
    case 'vscode-dark-2026':
      return vscodeDark2026;
    case 'monokai':
      return monokaiST4;
    default:
      return null;
  }
}

/** C/C++ keywords that name types (storage.type in TextMate/Sublime terms). */
export const C_TYPE_KEYWORDS = new Set([
  'auto', 'bool', 'char', 'char8_t', 'char16_t', 'char32_t', 'double', 'float', 'int', 'long',
  'short', 'signed', 'unsigned', 'void', 'wchar_t', 'size_t', 'class', 'struct', 'union', 'enum',
  'typename', 'typedef',
]);

/** C/C++ keywords that are storage modifiers. */
export const C_MODIFIER_KEYWORDS = new Set([
  'const', 'constexpr', 'consteval', 'constinit', 'extern', 'inline', 'mutable', 'register',
  'static', 'thread_local', 'virtual', 'volatile', 'explicit',
]);

/**
 * Keywords VS Code's grammars color as keyword.control (plus C++ `using`, which Dark+ colors the
 * same way); the other keywords are declKeyword or operatorKeyword.
 */
export const CONTROL_KEYWORDS = new Set([
  'if', 'else', 'elif', 'for', 'while', 'do', 'switch', 'case', 'default', 'break', 'continue',
  'return', 'goto', 'try', 'catch', 'except', 'finally', 'throw', 'raise', 'with', 'yield',
  'pass', 'import', 'from', 'as', 'await', 'async', 'del', 'assert', 'co_await', 'co_return', 'co_yield',
  'using',
]);

/** Keywords that act as operators (keyword.operator.*). */
export const OPERATOR_KEYWORDS = new Set([
  'sizeof', 'alignof', 'new', 'delete', 'typeid', 'noexcept', 'and', 'or', 'not', 'in', 'is',
]);

/** Language constants that some tokenizers report as keywords. */
export const CONSTANT_KEYWORDS = new Set(['true', 'false', 'nullptr', 'NULL', 'True', 'False', 'None']);

/** `#rrggbb[aa]` → `rrggbb[aa]` (Monaco token rules want no '#'). */
export function bareHex(color: string): string {
  return color.replace('#', '');
}
