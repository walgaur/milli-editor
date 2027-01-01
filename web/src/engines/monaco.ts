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
import type { EditorSettings } from '../api/types';
import { pageLanguage } from '../languages';
import type { EditorActionId } from '../state/keybindings';
import { type EditorEngine, type EditorSession, type EngineFactory, editorFontFamily } from './engine';
import { resolvedColorTheme } from './themes';
import { applyVSCodeTheme, type LoadedTheme, registerTextMateLanguages } from './vscode/textmate';

let environmentReady = false;

function setupEnvironment(): void {
  if (environmentReady) return;
  environmentReady = true;
  self.MonacoEnvironment = { getWorker: () => new EditorWorker() };
  // Syntax coloring: VS Code's TextMate grammars for C, C++, Python, JavaScript and Java. Plaintext is built in.
  registerTextMateLanguages();
}

/** The VS Code theme for the settings: the engine's pick, or VS Code's default for Light/Dark. */
function vscodeThemeId(s: EditorSettings): string {
  return resolvedColorTheme(s, 'monaco');
}

function options(s: EditorSettings): monaco.editor.IEditorOptions & monaco.editor.IGlobalEditorOptions {
  return {
    fontSize: s.fontSize,
    fontFamily: editorFontFamily(s),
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
  gotoLine: 'editor.action.gotoLine',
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

/**
 * Bracket-pair colorization is on in VS Code by default; in Monaco it's a per-model option
 * (the editor option doesn't reach models).
 */
function applyBracketColors(model: monaco.editor.ITextModel): void {
  model.updateOptions({ bracketColorizationOptions: { enabled: true, independentColorPoolPerBracketType: false } });
}

/**
 * Spaces or tabs, by language. Monaco guesses it from the text (and again when an option
 * changes), which says nothing in a new file.
 */
function applyIndentation(model: monaco.editor.ITextModel): void {
  if (pageLanguage(model.getLanguageId())?.tabs) model.updateOptions({ insertSpaces: false });
}

export const createMonacoEngine: EngineFactory = ({ host, settings, onCursorActivity, onThemeApplied }) => {
  setupEnvironment();
  const editor = monaco.editor.create(host, {
    model: null,
    // Until the VS Code theme has loaded (a moment), Monaco's built-in theme of the same kind.
    theme: settings.theme === 'dark' ? 'vs-dark' : 'vs',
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
    bracketPairColorization: { enabled: true },
    guides: { bracketPairs: false, highlightActiveIndentation: false },
    renderWhitespace: 'none',
    stickyScroll: { enabled: false },
    unicodeHighlight: { ambiguousCharacters: false, invisibleCharacters: false, nonBasicASCII: false },
    automaticLayout: true,
    scrollBeyondLastLine: false,
    renderLineHighlight: 'line', // VS Code's default
    smoothScrolling: false,
    fixedOverflowWidgets: true,
    padding: { top: 8 },
  });

  editor.onDidChangeCursorPosition(onCursorActivity);
  editor.onDidChangeModel(onCursorActivity);

  let shown: MonacoSession | null = null;
  let theme: LoadedTheme | null = null;
  let themeId = '';
  let disposed = false;

  function applyTheme(s: EditorSettings): void {
    const id = vscodeThemeId(s);
    if (id === themeId) return;
    themeId = id;
    applyVSCodeTheme(id).then(
      (loaded) => {
        if (!loaded || disposed) return;
        theme = loaded;
        onThemeApplied();
      },
      (err: unknown) => {
        console.error(`milli: couldn't load the ${id} theme`, err);
        if (themeId === id) themeId = ''; // picking it again tries again
      },
    );
  }
  applyTheme(settings);

  class MonacoSession implements EditorSession {
    readonly model: monaco.editor.ITextModel;
    viewState: monaco.editor.ICodeEditorViewState | null = null;
    private readonly subscription: monaco.IDisposable;

    constructor(content: string, languageId: string, onChange: () => void) {
      // Opaque unique URIs: renames never collide with existing models.
      const uri = monaco.Uri.from({ scheme: 'milli', path: `/${++uriSeq}` });
      this.model = monaco.editor.createModel(content, languageId, uri);
      this.model.setEOL(monaco.editor.EndOfLineSequence.LF); // a single line would get the browser's system's
      applyBracketColors(this.model);
      applyIndentation(this.model);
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
      if (this.model.getLanguageId() === languageId) return;
      monaco.editor.setModelLanguage(this.model, languageId);
      applyIndentation(this.model);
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
    refreshFonts: () => monaco.editor.remeasureFonts(),
    goTo(line, column) {
      if (!shown) return;
      editor.setPosition({ lineNumber: line, column: Math.max(column, 1) });
      editor.revealPositionInCenterIfOutsideViewport({ lineNumber: line, column: Math.max(column, 1) });
      editor.focus();
    },
    cursorPosition() {
      const p = shown ? editor.getPosition() : null;
      return p ? { line: p.lineNumber, column: p.column } : null;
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
      for (const model of monaco.editor.getModels()) applyIndentation(model);
      applyTheme(s);
    },
    editorColors: () =>
      theme
        ? { background: theme.background, foreground: theme.foreground }
        : settings.theme === 'dark'
          ? { background: '#1E1E1E', foreground: '#D4D4D4' }
          : { background: '#FFFFFF', foreground: '#000000' },
    dispose() {
      disposed = true;
      editor.dispose();
    },
  };
  return engine;
};
