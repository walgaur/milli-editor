// Lightweight engine: prism-code-editor. Typing goes into a native <textarea> (the browser's
// own input path, so keystrokes are as fast as a plain text box) with Prism highlighting
// drawn underneath. Each document is its own small editor, so undo and scroll stay per tab.
import { createEditor, type PrismEditor } from 'prism-code-editor';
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
// Grammars and language behavior (comment toggling, auto-indent) for C, C++, Python, JavaScript and Java.
import 'prism-code-editor/prism/languages/c';
import 'prism-code-editor/prism/languages/cpp';
import 'prism-code-editor/prism/languages/python';
import 'prism-code-editor/prism/languages/javascript';
import 'prism-code-editor/prism/languages/java';
import 'prism-code-editor/languages/clike';
import 'prism-code-editor/languages/python';
import 'prism-code-editor/layout.css';
import 'prism-code-editor/scrollbar.css';
import 'prism-code-editor/search.css';
import type { EditorSettings } from '../api/types';
import type { EditorActionId } from '../state/keybindings';
import { type EditorEngine, type EditorSession, type EngineFactory, highlightId } from './engine';
import { colorThemeId, DEFAULT_COLOR_THEME } from './themes';
import './prism.css';

/** Prism's grammars go by the same names. */
function languageFor(id: string): string {
  return highlightId(id) ?? 'text';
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

export const createPrismEngine: EngineFactory = ({ host, settings: initial, onCursorActivity, onThemeApplied }) => {
  let settings = initial;
  const root = document.createElement('div');
  root.className = 'pce-root';
  host.append(root);

  // Themes are plain CSS strings; one shared <style> is swapped when the theme changes.
  const themeStyle = document.createElement('style');
  document.head.append(themeStyle);
  let themeKey = '';
  let disposed = false;
  /** The look: font size, and the colour theme (loaded once per theme). */
  function applyTheme(s: EditorSettings): void {
    root.style.fontSize = `${s.fontSize}px`;
    const id = colorThemeId(s, 'prism');
    const isDefault = id === DEFAULT_COLOR_THEME;
    // Default: VS Code Dark / Light on milli's editor background.
    const name = isDefault ? (s.theme === 'dark' ? 'vs-code-dark' : 'vs-code-light') : id;
    const key = `${name}|${isDefault}`;
    if (key === themeKey) return;
    themeKey = key;
    loadTheme(name).then(
      (css) => {
        if (themeKey !== key || disposed) return;
        themeStyle.textContent = css ?? '';
        root.classList.toggle('pce-default', isDefault);
        onThemeApplied();
      },
      (err: unknown) => {
        console.error(`milli: couldn't load the ${name} theme`, err);
        if (themeKey === key) themeKey = ''; // picking it again tries again
      },
    );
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
    goTo(line, column) {
      if (!shown) return;
      const { value, textarea } = shown.editor;
      let start = 0;
      for (let n = 1; n < line; n++) {
        const next = value.indexOf('\n', start);
        if (next < 0) break;
        start = next + 1;
      }
      const end = value.indexOf('\n', start);
      const pos = Math.min(start + Math.max(column, 1) - 1, end < 0 ? value.length : end);
      textarea.focus({ preventScroll: true });
      textarea.setSelectionRange(pos, pos);
      shown.editor.extensions.cursor?.scrollIntoView();
    },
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
    editorColors() {
      const el = shown?.editor.container ?? root.querySelector('.prism-code-editor') ?? root;
      const style = getComputedStyle(el);
      return { background: style.backgroundColor, foreground: style.color };
    },
    dispose() {
      disposed = true;
      themeStyle.remove();
      root.remove();
    },
  };
  return engine;
};
