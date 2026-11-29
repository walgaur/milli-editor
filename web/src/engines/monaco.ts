// Monaco engine: one editor instance, one text model per document (VS Code's editor).
import * as monaco from 'monaco-editor/editor/editor.api';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
// Only the editor features milli needs (no suggest, hover, parameter hints, code actions, ...).
import 'monaco-editor/features/bracketMatching/register';
import 'monaco-editor/features/caretOperations/register';
import 'monaco-editor/features/clipboard/register';
import 'monaco-editor/features/comment/register';
import 'monaco-editor/features/contextmenu/register';
import 'monaco-editor/features/cursorUndo/register';
import 'monaco-editor/features/find/register';
import 'monaco-editor/features/folding/register';
import 'monaco-editor/features/gotoLine/register';
import 'monaco-editor/features/indentation/register';
import 'monaco-editor/features/linesOperations/register';
import 'monaco-editor/features/multicursor/register';
import 'monaco-editor/features/smartSelect/register';
import 'monaco-editor/features/wordOperations/register';
// Syntax highlighting: C and C++ (one contribution), Python. Plaintext is built in.
import 'monaco-editor/languages/definitions/cpp/register';
import 'monaco-editor/languages/definitions/python/register';

import type { EditorSettings } from '../api/types';
import type { EditorActionId } from '../state/keybindings';
import { EDITOR_FONT_FAMILY, type EditorEngine, type EditorSession, type EngineFactory } from './engine';

let environmentReady = false;

function setupEnvironment(): void {
  if (environmentReady) return;
  environmentReady = true;
  self.MonacoEnvironment = { getWorker: () => new EditorWorker() };
  monaco.editor.defineTheme('milli-dark', {
    base: 'vs-dark',
    inherit: true,
    rules: [],
    colors: {
      'editor.background': '#1e1f23',
      'editorGutter.background': '#1e1f23',
      'editor.lineHighlightBackground': '#25272c',
      'editorLineNumber.foreground': '#555b64',
      'editorLineNumber.activeForeground': '#b4bac3',
    },
  });
  monaco.editor.defineTheme('milli-light', {
    base: 'vs',
    inherit: true,
    rules: [],
    colors: {
      'editor.background': '#ffffff',
      'editor.lineHighlightBackground': '#f3f5f8',
      'editorLineNumber.foreground': '#a3a9b1',
      'editorLineNumber.activeForeground': '#3b424b',
    },
  });
}

function themeName(s: EditorSettings): string {
  if (s.colorTheme === 'high-contrast') return s.theme === 'dark' ? 'hc-black' : 'hc-light';
  return s.theme === 'dark' ? 'milli-dark' : 'milli-light';
}

function options(s: EditorSettings): monaco.editor.IEditorOptions & monaco.editor.IGlobalEditorOptions {
  return {
    fontSize: s.fontSize,
    wordWrap: s.wordWrap ? 'on' : 'off',
    tabSize: s.tabSize,
    // VS Code's "smooth caret": the cursor glides between positions and fades as it blinks.
    cursorSmoothCaretAnimation: s.smoothCaret ? 'on' : 'off',
    cursorBlinking: s.smoothCaret ? 'smooth' : 'blink',
    minimap: { enabled: s.minimap },
  };
}

/** milli actions → Monaco's built-in editor actions. */
const ACTION_IDS: Record<EditorActionId, string> = {
  find: 'actions.find',
  replace: 'editor.action.startFindReplaceAction',
  moveLineUp: 'editor.action.moveLinesUpAction',
  moveLineDown: 'editor.action.moveLinesDownAction',
  copyLineUp: 'editor.action.copyLinesUpAction',
  copyLineDown: 'editor.action.copyLinesDownAction',
  deleteLine: 'editor.action.deleteLines',
  toggleComment: 'editor.action.commentLine',
  addCursorAbove: 'editor.action.insertCursorAbove',
  addCursorBelow: 'editor.action.insertCursorBelow',
  selectNextOccurrence: 'editor.action.addSelectionToNextFindMatch',
  selectAllOccurrences: 'editor.action.selectHighlights',
};

let uriSeq = 0;

export const createMonacoEngine: EngineFactory = ({ host, settings }) => {
  setupEnvironment();
  const editor = monaco.editor.create(host, {
    model: null,
    theme: themeName(settings),
    ...options(settings),
    // Highlighting only: no completion, hints, hovers or lightbulbs.
    quickSuggestions: false,
    suggestOnTriggerCharacters: false,
    wordBasedSuggestions: 'off',
    parameterHints: { enabled: false },
    hover: { enabled: 'off' },
    lightbulb: { enabled: monaco.editor.ShowLightbulbIconMode.Off },
    inlineSuggest: { enabled: false },
    codeLens: false,
    links: false,
    multiCursorModifier: 'ctrlCmd', // Ctrl/Cmd+click adds a cursor, as in the other engines
    mouseWheelZoom: false, // Ctrl+wheel is handled by milli for every engine
    // Lean: skip per-keystroke decorations that add typing latency.
    occurrencesHighlight: 'off',
    selectionHighlight: false,
    bracketPairColorization: { enabled: false },
    guides: { bracketPairs: false, highlightActiveIndentation: false },
    renderWhitespace: 'none',
    stickyScroll: { enabled: false },
    unicodeHighlight: { ambiguousCharacters: false, invisibleCharacters: false, nonBasicASCII: false },
    automaticLayout: true,
    fontFamily: EDITOR_FONT_FAMILY,
    scrollBeyondLastLine: false,
    renderLineHighlight: 'all',
    smoothScrolling: false,
    fixedOverflowWidgets: true,
    padding: { top: 8 },
  });

  let shown: MonacoSession | null = null;

  class MonacoSession implements EditorSession {
    readonly model: monaco.editor.ITextModel;
    viewState: monaco.editor.ICodeEditorViewState | null = null;
    private readonly subscription: monaco.IDisposable;

    constructor(content: string, languageId: string, onChange: () => void) {
      // Opaque unique URIs: renames never collide with existing models.
      const uri = monaco.Uri.from({ scheme: 'milli', path: `/${++uriSeq}` });
      this.model = monaco.editor.createModel(content, languageId, uri);
      this.subscription = this.model.onDidChangeContent(onChange);
    }

    getValue(): string {
      return this.model.getValue();
    }

    replaceAll(text: string): void {
      const viewState = shown === this ? editor.saveViewState() : null;
      this.model.pushStackElement();
      this.model.pushEditOperations([], [{ range: this.model.getFullModelRange(), text }], () => null);
      this.model.pushStackElement();
      if (viewState) editor.restoreViewState(viewState);
    }

    setLanguage(languageId: string): void {
      if (this.model.getLanguageId() !== languageId) monaco.editor.setModelLanguage(this.model, languageId);
    }

    dispose(): void {
      if (shown === this) engine.show(null);
      this.subscription.dispose();
      this.model.dispose();
    }
  }

  const engine: EditorEngine = {
    createSession: (content, languageId, onChange) => new MonacoSession(content, languageId, onChange),
    show(session) {
      if (shown) shown.viewState = editor.saveViewState();
      const next = session as MonacoSession | null;
      editor.setModel(next?.model ?? null);
      if (next?.viewState) editor.restoreViewState(next.viewState);
      shown = next;
    },
    focus: () => editor.focus(),
    runAction(id) {
      const action = editor.getAction(ACTION_IDS[id]);
      if (!action || !shown) return false;
      editor.focus();
      void action.run();
      return true;
    },
    nativeMinimap: true,
    scrollMetrics: () =>
      shown ? { top: editor.getScrollTop(), height: editor.getScrollHeight(), viewport: editor.getLayoutInfo().height } : null,
    scrollTo: (top) => editor.setScrollTop(top),
    onScroll(listener) {
      const sub = editor.onDidScrollChange(listener);
      return () => sub.dispose();
    },
    updateSettings(s) {
      editor.updateOptions(options(s));
      monaco.editor.setTheme(themeName(s));
    },
    dispose: () => editor.dispose(),
  };
  return engine;
};
