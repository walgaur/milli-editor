// Monaco engine (VS Code's editor): a file is a text model, which views share as they are; a
// place is what Monaco calls a view state.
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
import type { CursorPosition } from '../state/cursor';
import type { EditorActionId } from '../state/keybindings';
import type { Indentation } from '../util/indentation';
import { type EditorPlace, type EditorSession, type EditorView, type EngineFactory, editorFontFamily, type ScrollMetrics } from './engine';
import { resolvedColorTheme } from './themes';
import { applyVSCodeTheme, type LoadedTheme, registerTextMateLanguages } from './vscode/textmate';

let environmentReady = false;

function setupEnvironment(): void {
  if (environmentReady) return;
  environmentReady = true;
  self.MonacoEnvironment = { getWorker: () => new EditorWorker() };
  // Syntax coloring: VS Code's TextMate grammars for every language Milli runs. Plaintext is built in.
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

class MonacoSession implements EditorSession {
  readonly model: monaco.editor.ITextModel;
  readonly places = new Set<MonacoPlace>();
  private readonly subscriptions: monaco.IDisposable[];

  constructor(
    content: string,
    languageId: string,
    private indentation: Indentation,
    onChange: () => void,
  ) {
    // Opaque unique URIs: renames never collide with existing models.
    const uri = monaco.Uri.from({ scheme: 'milli', path: `/${++uriSeq}` });
    this.model = monaco.editor.createModel(content, languageId, uri);
    this.model.setEOL(monaco.editor.EndOfLineSequence.LF); // a single line would get the browser's system's
    this.applyOptions();
    // Monaco gives every model its defaults again when one of its settings changes (a new view
    // can do that), and Tab would put in four spaces whatever the file has.
    this.subscriptions = [this.model.onDidChangeContent(onChange), this.model.onDidChangeOptions(() => this.applyOptions())];
  }

  getValue(): string {
    return this.model.getValue();
  }

  replaceAll(text: string): void {
    const shown = [...this.places].flatMap((p) => (p.view ? [[p.view.editor, p.view.editor.saveViewState()] as const] : []));
    this.model.pushStackElement();
    this.model.pushEditOperations([], [{ range: this.model.getFullModelRange(), text }], () => null);
    this.model.pushStackElement();
    for (const [editor, state] of shown) editor.restoreViewState(state);
  }

  setLanguage(languageId: string): void {
    if (this.model.getLanguageId() === languageId) return;
    monaco.editor.setModelLanguage(this.model, languageId);
  }

  setIndentation(indentation: Indentation): void {
    this.indentation = indentation;
    this.applyOptions();
  }

  /** (Bracket colours are an option of the model too: on, as in VS Code.) */
  private applyOptions(): void {
    const { tabs, size } = this.indentation;
    this.model.updateOptions({
      insertSpaces: !tabs,
      tabSize: size,
      indentSize: size,
      bracketColorizationOptions: { enabled: true, independentColorPoolPerBracketType: false },
    });
  }

  place(from?: EditorPlace): EditorPlace {
    return new MonacoPlace(this, from as MonacoPlace | undefined);
  }

  dispose(): void {
    for (const place of this.places) place.dispose();
    for (const s of this.subscriptions) s.dispose();
    this.model.dispose();
  }
}

class MonacoPlace implements EditorPlace {
  /** The view it's in, and how it was left in the last one. */
  view: MonacoView | null = null;
  state: monaco.editor.ICodeEditorViewState | null = null;

  constructor(
    readonly session: MonacoSession,
    from?: MonacoPlace,
  ) {
    session.places.add(this);
    if (from) this.state = from.view?.editor.saveViewState() ?? from.state;
  }

  dispose(): void {
    this.view?.show(null);
    this.session.places.delete(this);
  }
}

class MonacoView implements EditorView {
  readonly editor: monaco.editor.IStandaloneCodeEditor;
  private shown: MonacoPlace | null = null;

  constructor(
    host: HTMLElement,
    settings: EditorSettings,
    onCursorActivity: () => void,
    private readonly views: Set<MonacoView>,
  ) {
    views.add(this);
    this.editor = monaco.editor.create(host, {
      model: null,
      ...options(settings),
      detectIndentation: false, // documents.ts does, the same way for every engine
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

    this.editor.onDidChangeCursorPosition(onCursorActivity);
    this.editor.onDidChangeModel(onCursorActivity);
  }

  show(place: EditorPlace | null): void {
    const next = place as MonacoPlace | null;
    if (next === this.shown) return;
    next?.view?.show(null);
    if (this.shown) {
      this.shown.state = this.editor.saveViewState();
      this.shown.view = null;
    }
    this.shown = next;
    this.editor.setModel(next?.session.model ?? null);
    if (!next) return;
    next.view = this;
    if (next.state) this.editor.restoreViewState(next.state);
  }

  focus(): void {
    this.editor.focus();
  }

  goTo(line: number, column: number): void {
    if (!this.shown) return;
    const position = { lineNumber: line, column: Math.max(column, 1) };
    this.editor.setPosition(position);
    this.editor.revealPositionInCenterIfOutsideViewport(position);
    this.editor.focus();
  }

  cursorPosition(): CursorPosition | null {
    const p = this.shown ? this.editor.getPosition() : null;
    return p ? { line: p.lineNumber, column: p.column } : null;
  }

  runAction(id: EditorActionId): boolean {
    const action = this.editor.getAction(ACTION_IDS[id]);
    if (!action || !this.shown) return false;
    this.editor.focus();
    void action.run();
    return true;
  }

  scrollMetrics(): ScrollMetrics | null {
    if (!this.shown) return null;
    return { top: this.editor.getScrollTop(), height: this.editor.getScrollHeight(), viewport: this.editor.getLayoutInfo().height };
  }

  scrollTo(top: number): void {
    this.editor.setScrollTop(top);
  }

  onScroll(listener: () => void): () => void {
    const sub = this.editor.onDidScrollChange(listener);
    return () => sub.dispose();
  }

  dispose(): void {
    this.show(null);
    this.editor.dispose();
    this.views.delete(this);
  }
}

export const createMonacoEngine: EngineFactory = ({ settings: initial, onThemeApplied }) => {
  setupEnvironment();
  let settings = initial;
  const views = new Set<MonacoView>();
  let theme: LoadedTheme | null = null;
  let themeId = '';
  let disposed = false;

  // One theme for the whole page. Until VS Code's has loaded (a moment), Monaco's built-in one of the same kind.
  monaco.editor.setTheme(initial.theme === 'dark' ? 'vs-dark' : 'vs');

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
  applyTheme(initial);

  return {
    createSession: (...of) => new MonacoSession(...of),
    createView: (host, onCursorActivity) => new MonacoView(host, settings, onCursorActivity, views),
    updateSettings(s) {
      settings = s;
      for (const { editor } of views) editor.updateOptions(options(s));
      applyTheme(s);
    },
    refreshFonts: () => monaco.editor.remeasureFonts(),
    nativeMinimap: true,
    editorColors: () => theme && { background: theme.background, foreground: theme.foreground },
    dispose() {
      disposed = true;
    },
  };
};
