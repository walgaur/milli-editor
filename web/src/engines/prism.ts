// Lightweight engine: prism-code-editor. Typing goes into a native <textarea> (the browser's
// own input path, so keystrokes are as fast as a plain text box) with Prism highlighting
// drawn underneath. Each document is its own small editor, so undo and scroll stay per tab.
import { createEditor, type PrismEditor } from 'prism-code-editor';
import type { Token } from 'prism-code-editor/prism';
import {
  copySelectedLines,
  defaultCommands,
  deleteSelectedLines,
  editHistory,
  moveSelectedLines,
  toggleComment,
} from 'prism-code-editor/commands';
import { cursorPosition } from 'prism-code-editor/cursor';
import { matchBrackets } from 'prism-code-editor/match-brackets';
import { searchWidget } from 'prism-code-editor/search';
import { loadTheme } from 'prism-code-editor/themes';
import { insertText } from 'prism-code-editor/utils';
// Grammars and language behavior (comment toggling, auto-indent) for C, C++ and Python.
import 'prism-code-editor/prism/languages/c';
import 'prism-code-editor/prism/languages/cpp';
import 'prism-code-editor/prism/languages/python';
import 'prism-code-editor/languages/clike';
import 'prism-code-editor/languages/python';
import 'prism-code-editor/layout.css';
import 'prism-code-editor/scrollbar.css';
import 'prism-code-editor/search.css';
import type { EditorSettings } from '../api/types';
import type { EditorActionId } from '../state/keybindings';
import type { EditorEngine, EditorSession, EngineFactory } from './engine';
import {
  CONTROL_KEYWORDS,
  C_MODIFIER_KEYWORDS,
  OPERATOR_KEYWORDS,
  C_TYPE_KEYWORDS,
  CONSTANT_KEYWORDS,
  type EditorPalette,
  type SyntaxStyle,
  paletteFor,
} from './palettes';
import './prism.css';

type TokenStream = (string | Token)[];

function addAlias(token: Token, alias: string): void {
  token.alias = token.alias ? `${token.alias} ${alias}` : alias;
}

/**
 * Prism's C/C++ grammar calls every keyword "keyword" and every function name "function".
 * Mark the roles color themes tell apart: type keywords (int, void), modifiers (const),
 * constants (true, nullptr), this/self, and function names where they are defined
 * (right after a type keyword, a class name, or Python's def).
 */
function annotateTokens(tokens: TokenStream, language: string): void {
  const cLike = language === 'c' || language === 'cpp';
  let prev: Token | null = null;
  for (const token of tokens) {
    if (typeof token === 'string') {
      if (token.trim()) prev = null; // other text between tokens breaks the pattern
      continue;
    }
    const word = typeof token.content === 'string' ? token.content : '';
    if (token.type === 'keyword') {
      if (cLike && C_TYPE_KEYWORDS.has(word)) addAlias(token, 'type-keyword');
      else if (cLike && C_MODIFIER_KEYWORDS.has(word)) addAlias(token, 'modifier-keyword');
      else if (CONSTANT_KEYWORDS.has(word)) addAlias(token, 'constant-keyword');
      else if (word === 'this' || word === 'self') addAlias(token, 'self-keyword');
      else if (CONTROL_KEYWORDS.has(word)) addAlias(token, 'control-keyword');
      else if (OPERATOR_KEYWORDS.has(word)) addAlias(token, 'operator-keyword');
    } else if (token.type === 'function' && prev) {
      const prevWord = typeof prev.content === 'string' ? prev.content : '';
      const afterType = prev.type === 'class-name' || (prev.type === 'keyword' && (C_TYPE_KEYWORDS.has(prevWord) || prevWord === 'def'));
      if (afterType) addAlias(token, 'function-definition');
    }
    if (Array.isArray(token.content)) annotateTokens(token.content, language);
    prev = token;
  }
}

/** Theme CSS for a shared palette, layered on the stock VS Code theme (widgets etc.). */
function paletteCss(p: EditorPalette): string {
  const r = '.pce-root.pce-palette .prism-code-editor';
  const x = p.syntax;
  const rule = (selectors: string[], style: SyntaxStyle): string =>
    `${selectors.map((sel) => `${r} ${sel}`).join(',')}{color:${style.color};font-style:${style.italic ? 'italic' : 'normal'}}`;
  return [
    `${r}{--pce-bg:${p.background};--pce-cursor:${p.cursor};--pce-selection:${p.selection};` +
      `--pce-line-number:${p.lineNumber};` +
      (p.lineHighlightBorder
        ? `--pce-bg-highlight:transparent;--pce-border-highlight:2px solid ${p.lineHighlight};`
        : `--pce-bg-highlight:${p.lineHighlight};--pce-border-highlight:0 solid transparent;`) +
      `color:${p.foreground};color-scheme:${p.dark ? 'dark' : 'light'}}`,
    `${r} .active-line{--pce-line-number:${p.lineNumberActive}}`,
    `${r}[class*=language-],${r} [class*=language-]{color:${p.foreground}}`,
    rule(['.token.punctuation'], x.punctuation),
    rule(['.token.operator'], x.operator),
    rule(['.token.comment', '.token.prolog'], x.comment),
    rule(['.token.string', '.token.triple-quoted-string'], x.string),
    rule(['.token.char'], x.char),
    rule(['.token.number'], x.number),
    rule(['.token.boolean', '.token.constant', '.token.keyword.constant-keyword'], x.constant),
    rule(['.token.keyword'], x.declKeyword),
    rule(['.token.keyword.control-keyword'], x.keyword),
    rule(['.token.keyword.operator-keyword'], x.operatorKeyword),
    rule(['.token.keyword.type-keyword'], x.typeKeyword),
    rule(['.token.keyword.modifier-keyword'], x.modifier),
    rule(['.token.keyword.self-keyword'], x.self),
    rule(['.token.class-name'], x.type),
    rule(['.token.function'], x.functionCall),
    rule(['.token.function.function-definition'], x.functionDef),
    rule(['.token.builtin'], x.builtin),
    rule(['.token.macro', '.token.directive', '.token.directive-hash', '.token.macro .token.keyword'], x.preprocessor),
    rule(['.token.macro .token.string'], x.includePath),
    rule(['.token.decorator', '.token.decorator .token.punctuation'], x.decorator),
  ].join('\n');
}

function languageFor(id: string): string {
  return id === 'c' || id === 'cpp' || id === 'python' ? id : 'text';
}

/** Opens the search widget; for replace, also expands its replace row. */
function openSearch(editor: PrismEditor, withReplace: boolean): boolean {
  const widget = editor.extensions.searchWidget;
  if (!widget) return false;
  widget.open();
  const expand = widget.element.querySelector<HTMLButtonElement>('.pce-expand');
  if (expand && (expand.getAttribute('aria-expanded') === 'true') !== withReplace) expand.click();
  return true;
}

/** milli actions → prism-code-editor commands. A textarea has one cursor, so the
 * multiple-cursor actions are not available in this engine. */
const ACTIONS: Record<EditorActionId, ((editor: PrismEditor) => boolean) | null> = {
  find: (e) => openSearch(e, false),
  replace: (e) => openSearch(e, true),
  gotoLine: null,
  moveLineUp: (e) => moveSelectedLines(e, true),
  moveLineDown: (e) => moveSelectedLines(e),
  copyLineUp: (e) => copySelectedLines(e, true),
  copyLineDown: (e) => copySelectedLines(e),
  deleteLine: deleteSelectedLines,
  toggleComment: (e) => toggleComment(e),
  addCursorAbove: null,
  addCursorBelow: null,
  selectNextOccurrence: null,
  selectAllOccurrences: null,
};

export const createPrismEngine: EngineFactory = ({ host, settings: initial, onCursorActivity }) => {
  let settings = initial;
  const root = document.createElement('div');
  root.className = 'pce-root';
  host.append(root);

  // Themes are plain CSS strings; one shared <style> is swapped when the theme changes.
  const themeStyle = document.createElement('style');
  document.head.append(themeStyle);
  let themeKey = '';
  function applyTheme(s: EditorSettings): void {
    const palette = paletteFor(s);
    root.dataset.theme = s.theme;
    root.classList.toggle('pce-palette', !!palette);
    root.style.fontSize = `${s.fontSize}px`;
    const dark = palette ? palette.dark : s.theme === 'dark';
    const base = dark ? 'vs-code-dark' : 'vs-code-light';
    const key = `${base}|${palette?.id ?? ''}`;
    if (key === themeKey) return;
    themeKey = key;
    void loadTheme(base).then((css) => {
      if (themeKey === key) themeStyle.textContent = (css ?? '') + (palette ? `\n${paletteCss(palette)}` : '');
    });
  }
  applyTheme(settings);

  let shown: PrismSession | null = null;
  const sessions = new Set<PrismSession>();

  class PrismSession implements EditorSession {
    readonly editor: PrismEditor;
    private suppressChange = false;

    constructor(content: string, languageId: string, onChange: () => void) {
      this.editor = createEditor(
        root,
        {
          value: content,
          language: languageFor(languageId),
          tabSize: settings.tabSize,
          insertSpaces: true,
          lineNumbers: true,
          wordWrap: settings.wordWrap,
          onTokenize: (tokens, language) => annotateTokens(tokens, language),
          onSelectionChange: () => {
            if (shown === this) onCursorActivity();
          },
          onUpdate: () => {
            if (!this.suppressChange) onChange();
          },
        },
        defaultCommands(),
        editHistory(),
        cursorPosition(),
        matchBrackets(),
        searchWidget(),
      );
      this.editor.container.hidden = true;
    }

    getValue(): string {
      return this.editor.value;
    }

    replaceAll(text: string): void {
      const { textarea } = this.editor;
      const caret = Math.min(textarea.selectionStart, text.length);
      if (shown === this) {
        // Undoable: goes through the editor's history like a normal edit.
        const scrollTop = this.editor.container.scrollTop;
        insertText(this.editor, text, 0, this.editor.value.length, caret, caret);
        this.editor.container.scrollTop = scrollTop;
      } else {
        this.suppressChange = true;
        this.editor.setOptions({ value: text });
        this.suppressChange = false;
        textarea.setSelectionRange(caret, caret);
      }
    }

    setLanguage(languageId: string): void {
      const language = languageFor(languageId);
      if (this.editor.options.language !== language) this.editor.setOptions({ language });
    }

    applySettings(s: EditorSettings): void {
      this.editor.setOptions({ tabSize: s.tabSize, wordWrap: s.wordWrap });
    }

    dispose(): void {
      if (shown === this) engine.show(null);
      sessions.delete(this);
      this.editor.remove();
    }
  }

  const engine: EditorEngine = {
    createSession(content, languageId, onChange) {
      const s = new PrismSession(content, languageId, onChange);
      sessions.add(s);
      return s;
    },
    show(session) {
      if (shown) shown.editor.container.hidden = true;
      shown = session as PrismSession | null;
      if (shown) shown.editor.container.hidden = false;
      onCursorActivity();
    },
    focus: () => shown?.editor.textarea.focus({ preventScroll: true }),
    runAction(id) {
      const action = ACTIONS[id];
      if (!shown || !action) return false;
      if (id !== 'find' && id !== 'replace') shown.editor.textarea.focus({ preventScroll: true });
      action(shown.editor);
      return true;
    },
    refreshFonts: () => {}, // plain CSS text: the browser re-lays it out by itself
    cursorPosition() {
      if (!shown) return null;
      const { value, textarea } = shown.editor;
      const head = textarea.selectionDirection === 'backward' ? textarea.selectionStart : textarea.selectionEnd;
      const lineStart = value.lastIndexOf('\n', head - 1) + 1;
      let line = 1;
      for (let i = value.indexOf('\n'); i !== -1 && i < head; i = value.indexOf('\n', i + 1)) line++;
      return { line, column: head - lineStart + 1 };
    },
    nativeMinimap: false,
    scrollMetrics() {
      const el = shown?.editor.container;
      return el ? { top: el.scrollTop, height: el.scrollHeight, viewport: el.clientHeight } : null;
    },
    scrollTo: (top) => shown?.editor.container.scrollTo({ top }),
    onScroll(listener) {
      // Every document has its own scroll container; listen on all (capture catches them).
      root.addEventListener('scroll', listener, { capture: true, passive: true });
      return () => root.removeEventListener('scroll', listener, { capture: true });
    },
    updateSettings(s) {
      const editorChanged = s.tabSize !== settings.tabSize || s.wordWrap !== settings.wordWrap;
      settings = s;
      applyTheme(s);
      if (editorChanged) for (const session of sessions) session.applySettings(s);
    },
    dispose() {
      themeStyle.remove();
      root.remove();
    },
  };
  return engine;
};
