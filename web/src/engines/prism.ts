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
import './prism.css';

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

export const createPrismEngine: EngineFactory = ({ host, settings: initial }) => {
  let settings = initial;
  const root = document.createElement('div');
  root.className = 'pce-root';
  host.append(root);

  // Themes are plain CSS strings; one shared <style> is swapped when the theme changes.
  const themeStyle = document.createElement('style');
  document.head.append(themeStyle);
  let themeName = '';
  function applyTheme(s: EditorSettings): void {
    root.dataset.theme = s.theme;
    root.dataset.contrast = s.colorTheme === 'high-contrast' ? 'high' : 'normal';
    root.style.fontSize = `${s.fontSize}px`;
    const name = s.theme === 'dark' ? 'vs-code-dark' : 'vs-code-light';
    if (name === themeName) return;
    themeName = name;
    void loadTheme(name).then((css) => {
      if (themeName === name) themeStyle.textContent = css ?? '';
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
    },
    focus: () => shown?.editor.textarea.focus({ preventScroll: true }),
    runAction(id) {
      const action = ACTIONS[id];
      if (!shown || !action) return false;
      if (id !== 'find' && id !== 'replace') shown.editor.textarea.focus({ preventScroll: true });
      action(shown.editor);
      return true;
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
