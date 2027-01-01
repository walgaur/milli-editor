// CodeMirror 6 engine. CodeMirror has no document that views can share, so a file keeps a state
// of its own, without a view: its text and the undo history. A place is a state without history.
// A change made in a view goes to the file, and from there to the file's other places; undo is
// asked of the file. (CodeMirror's split view example, turned round so that no view is the main
// one.) No autocompletion or linting extensions are loaded.
import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import {
  addCursorAbove,
  addCursorBelow,
  copyLineDown,
  copyLineUp,
  defaultKeymap,
  deleteLine,
  history,
  historyKeymap,
  indentLess,
  indentMore,
  isolateHistory,
  moveLineDown,
  moveLineUp,
  redo,
  toggleComment,
  undo,
} from '@codemirror/commands';
import {
  bracketMatching,
  defaultHighlightStyle,
  foldGutter,
  foldKeymap,
  indentOnInput,
  indentUnit,
  syntaxHighlighting,
} from '@codemirror/language';
import { gotoLine, openSearchPanel, search, searchKeymap, selectNextOccurrence, selectSelectionMatches } from '@codemirror/search';
import {
  Annotation,
  type ChangeSet,
  Compartment,
  countColumn,
  EditorSelection,
  EditorState,
  type Extension,
  type SelectionRange,
  type StateCommand,
  type StateEffect,
  Transaction,
  type TransactionSpec,
} from '@codemirror/state';
import { oneDark, oneDarkHighlightStyle } from '@codemirror/theme-one-dark';
import {
  EditorView as CodeMirror,
  drawSelection,
  dropCursor,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
} from '@codemirror/view';
import type { EditorSettings } from '../api/types';
import { pageLanguage } from '../languages';
import type { CursorPosition } from '../state/cursor';
import type { EditorActionId } from '../state/keybindings';
import type { Indentation } from '../util/indentation';
import { type EditorPlace, type EditorSession, type EditorView, type EngineFactory, editorFontFamily, type ScrollMetrics } from './engine';
import { CODEMIRROR_EXPORTS, colorThemeId, DEFAULT_COLOR_THEME } from './themes';

/** The languages loaded so far (languages.ts): a file in one of them is coloured at once. */
const loadedLanguages = new Map<string, Extension>();

/** Loads a language's colours (none for plain text). */
async function loadLanguage(id: string): Promise<Extension> {
  const extension = (await pageLanguage(id)?.codemirror?.()) ?? [];
  loadedLanguages.set(id, extension);
  return extension;
}

/** Layout shared by every color theme. */
const layout = CodeMirror.theme({
  '&': { height: '100%' },
  '.cm-scroller': { lineHeight: '1.5' },
  '.cm-content': { paddingTop: '8px' },
  '&.cm-focused': { outline: 'none' },
});

/**
 * Each CodeMirror.theme() adds CSS rules to the page for good (style-mod never removes them),
 * so a theme is made once per look and reused, not on every settings change or new file.
 */
const madeThemes = new Map<string, Extension>();
function once(key: string, make: () => Extension): Extension {
  let ext = madeThemes.get(key);
  if (!ext) {
    ext = make();
    madeThemes.set(key, ext);
  }
  return ext;
}

/** milli's default look: the app's own code colors with One Dark / CodeMirror's default highlighting. */
function defaultTheme(dark: boolean): Extension {
  return once(`default:${dark}`, () => makeDefaultTheme(dark));
}

function makeDefaultTheme(dark: boolean): Extension {
  // Milli's --surface and --text (theme.css), written out: inside the editor card those names
  // take the editor's own colours, which come from here.
  const bg = dark ? '#1e1f24' : '#ffffff';
  const fg = dark ? '#e7e8eb' : '#1b1c1f';
  const chrome = CodeMirror.theme(
    {
      '&': { backgroundColor: bg, color: fg },
      '.cm-content': { caretColor: fg },
      '.cm-cursor, .cm-dropCursor': { borderLeftColor: fg },
      '.cm-gutters': { backgroundColor: bg, color: dark ? '#555b64' : '#a3a9b1', border: 'none' },
      '.cm-activeLineGutter': { backgroundColor: 'transparent', color: dark ? '#b4bac3' : '#3b424b' },
      '.cm-activeLine': { backgroundColor: dark ? '#2a2b31' : '#f0f0f0' },
      '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
        backgroundColor: dark ? '#264f78' : '#add6ff',
      },
    },
    { dark },
  );
  return [chrome, syntaxHighlighting(dark ? oneDarkHighlightStyle : defaultHighlightStyle)];
}

/** The @uiw theme pack, loaded the first time one of its themes is picked. */
let themePack: Promise<Record<string, unknown>> | null = null;

/** Loads a color theme's extension (CodeMirror themes are extensions). */
async function loadTheme(id: string, dark: boolean): Promise<Extension> {
  if (id === DEFAULT_COLOR_THEME) return defaultTheme(dark);
  if (id === 'one-dark') return oneDark;
  themePack ??= import('@uiw/codemirror-themes-all') as Promise<Record<string, unknown>>;
  const pack = await themePack.catch((err: unknown) => {
    themePack = null; // asked for again the next time
    throw err;
  });
  const ext = pack[CODEMIRROR_EXPORTS[id]];
  if (!ext) throw new Error(`unknown CodeMirror theme ${id}`);
  return ext as Extension;
}

/** Smooth caret: the cursor glides to its new position and fades instead of blinking hard. */
const smoothCaret = CodeMirror.theme({
  '.cm-cursor': { transition: 'left 80ms ease-out, top 80ms ease-out' },
  '.cm-cursorLayer': { animationTimingFunction: 'ease-in-out' },
});

function fontTheme(size: number, family: string): Extension {
  return once(`font:${size}:${family}`, () => CodeMirror.theme({ '&': { fontSize: `${size}px` }, '.cm-scroller': { fontFamily: family } }));
}

function optionsExtension(s: EditorSettings): Extension {
  return [fontTheme(s.fontSize, editorFontFamily(s)), s.smoothCaret ? smoothCaret : [], s.wordWrap ? CodeMirror.lineWrapping : []];
}

function indentationExtension({ tabs, size }: Indentation): Extension {
  return [EditorState.tabSize.of(size), indentUnit.of(tabs ? '\t' : ' '.repeat(size))];
}

/** milli actions → CodeMirror commands (the search panel includes replace). */
const ACTIONS: Record<EditorActionId, (view: CodeMirror) => boolean> = {
  find: openSearchPanel,
  replace: openSearchPanel,
  gotoLine,
  moveLineUp,
  moveLineDown,
  copyLineUp,
  copyLineDown,
  deleteLine,
  toggleComment,
  addCursorAbove,
  addCursorBelow,
  selectNextOccurrence,
  selectAllOccurrences: selectSelectionMatches,
};

/** Tab: the lines selected move in; with nothing selected, spaces (or a tab) up to the next tab stop. */
const tab: StateCommand = ({ state, dispatch }) => {
  if (state.selection.ranges.some((r) => !r.empty)) return indentMore({ state, dispatch });
  const tabs = state.facet(indentUnit) === '\t';
  const change = state.changeByRange(({ head }) => {
    const line = state.doc.lineAt(head);
    const column = countColumn(line.text, state.tabSize, head - line.from);
    const insert = tabs ? '\t' : ' '.repeat(state.tabSize - (column % state.tabSize));
    return { changes: { from: head, insert }, range: EditorSelection.cursor(head + insert.length) };
  });
  dispatch(state.update(change, { scrollIntoView: true, userEvent: 'input' }));
  return true;
};

const languageSlot = new Compartment();
const indentationSlot = new Compartment();
const themeSlot = new Compartment();
const optionsSlot = new Compartment();

/** What every view looks like: the settings, and the colour theme that's loaded. */
class Look {
  /** Goes up with each change: a place shown with an older one is brought up to date first. */
  stamp = 0;

  constructor(
    public settings: EditorSettings,
    public theme: Extension,
  ) {}

  extension(): Extension {
    return [themeSlot.of(this.theme), optionsSlot.of(optionsExtension(this.settings))];
  }

  effects(): StateEffect<unknown>[] {
    return [themeSlot.reconfigure(this.theme), optionsSlot.reconfigure(optionsExtension(this.settings))];
  }
}

/** Marks what a view is told by its file, and so doesn't tell it back. */
const fromFile = Annotation.define<boolean>();

class CodeMirrorSession implements EditorSession {
  readonly places = new Set<CodeMirrorPlace>();
  /** The file's text and history. Its selection is the one of the last view used: undo puts it back. */
  private state: EditorState;
  private languageId = '';
  private language: Extension = [];
  private disposed = false;

  constructor(
    content: string,
    languageId: string,
    private indentation: Indentation,
    private readonly onChange: () => void,
    readonly look: Look,
    private readonly base: Extension,
  ) {
    this.state = EditorState.create({ doc: content, extensions: [history(), EditorState.allowMultipleSelections.of(true)] });
    this.setLanguage(languageId);
  }

  /** The state of a new place, at the start of the file. */
  newState(): EditorState {
    return EditorState.create({
      doc: this.state.doc,
      extensions: [
        this.base,
        languageSlot.of(this.language),
        indentationSlot.of(indentationExtension(this.indentation)),
        this.look.extension(),
      ],
    });
  }

  /** Something was typed or selected in `from`: the file and its other places follow. */
  take(tr: Transaction, from: CodeMirrorPlace): void {
    if ((!tr.docChanged && !tr.selection) || tr.annotation(fromFile)) return;
    // Another view was used last: undo after this change must come back to where this one is.
    if (!this.state.selection.eq(tr.startState.selection)) this.state = this.state.update({ selection: tr.startState.selection }).state;
    const annotations: Annotation<unknown>[] = [];
    // What the history goes by: pieces of typing that belong together, and steps of their own.
    for (const type of [Transaction.userEvent, Transaction.time, Transaction.addToHistory, isolateHistory]) {
      const value = tr.annotation<unknown>(type);
      if (value !== undefined) annotations.push(type.of(value as never));
    }
    this.state = this.state.update({ changes: tr.changes, selection: tr.selection, annotations }).state;
    if (tr.docChanged) this.tell(tr.changes, from);
  }

  /** The places take a change of the text, except the one it was made in. */
  private tell(changes: ChangeSet, except: CodeMirrorPlace | null): void {
    for (const place of this.places) if (place !== except) place.update({ changes });
    this.onChange();
  }

  /** Undo or redo (also of selections), asked for in the view that shows `place`: the cursor goes there. */
  step(command: StateCommand, place: CodeMirrorPlace): boolean {
    return command({
      state: this.state,
      dispatch: (tr) => {
        this.state = tr.state;
        place.update({ changes: tr.changes, selection: tr.newSelection, scrollIntoView: true });
        if (tr.docChanged) this.tell(tr.changes, place);
      },
    });
  }

  getValue(): string {
    return this.state.doc.toString();
  }

  replaceAll(text: string): void {
    const cursor = (state: EditorState) => EditorSelection.cursor(Math.min(state.selection.main.head, text.length));
    const all = { from: 0, to: this.state.doc.length, insert: text };
    const tr = this.state.update({ changes: all, selection: cursor(this.state), annotations: isolateHistory.of('full') });
    this.state = tr.state;
    for (const place of this.places) place.replaceAll(tr.changes, cursor(place.now));
    this.onChange();
  }

  setLanguage(languageId: string): void {
    if (languageId === this.languageId) return;
    this.languageId = languageId;
    const loaded = loadedLanguages.get(languageId);
    this.colour(loaded ?? []); // plain text while its own colours load
    if (loaded) return;
    loadLanguage(languageId).then(
      (extension) => {
        if (!this.disposed && this.languageId === languageId) this.colour(extension);
      },
      (err: unknown) => console.error(`milli: ${languageId} colours`, err),
    );
  }

  private colour(extension: Extension): void {
    this.language = extension;
    for (const place of this.places) place.update({ effects: languageSlot.reconfigure(extension) });
  }

  setIndentation(indentation: Indentation): void {
    this.indentation = indentation;
    for (const place of this.places) place.update({ effects: indentationSlot.reconfigure(indentationExtension(indentation)) });
  }

  place(from?: EditorPlace): EditorPlace {
    return new CodeMirrorPlace(this, from as CodeMirrorPlace | undefined);
  }

  dispose(): void {
    this.disposed = true;
    for (const place of this.places) place.dispose();
  }
}

class CodeMirrorPlace implements EditorPlace {
  view: CodeMirrorView | null = null;
  /** As it was left: `now` is what's true while it's in a view. */
  private state: EditorState;
  private stamp: number;
  private scroll: StateEffect<unknown> | null = null;

  constructor(
    readonly session: CodeMirrorSession,
    from?: CodeMirrorPlace,
  ) {
    session.places.add(this);
    this.state = from?.now ?? session.newState();
    this.stamp = from?.stamp ?? session.look.stamp;
    this.scroll = from?.view?.editor.scrollSnapshot() ?? from?.scroll ?? null;
  }

  get now(): EditorState {
    return this.view?.editor.state ?? this.state;
  }

  /** Changes it, in its view or in the back. */
  update(change: Omit<TransactionSpec, 'annotations'>): void {
    const spec = { ...change, annotations: fromFile.of(true) };
    if (this.view) {
      this.view.editor.dispatch(spec);
      return;
    }
    const tr = this.state.update(spec);
    this.state = tr.state;
    this.scroll = this.scroll?.map(tr.changes) ?? null;
  }

  /** The whole text is another: the cursor and the scroll stay where they can. */
  replaceAll(changes: ChangeSet, selection: SelectionRange): void {
    const scroll = this.view?.editor.scrollSnapshot() ?? this.scroll;
    this.update({ changes, selection });
    if (this.view && scroll) this.view.editor.dispatch({ effects: scroll });
    else this.scroll = scroll;
  }

  enter(view: CodeMirrorView): void {
    this.view = view;
    view.editor.setState(this.state);
    this.refresh();
    if (this.scroll) view.editor.dispatch({ effects: this.scroll });
  }

  leave(): void {
    if (!this.view) return;
    this.state = this.view.editor.state;
    this.scroll = this.view.editor.scrollSnapshot();
    this.view = null;
  }

  /** In its view: gives it the look of now. */
  refresh(): void {
    const { look } = this.session;
    if (!this.view || this.stamp === look.stamp) return;
    this.view.editor.dispatch({ effects: look.effects() });
    this.stamp = look.stamp;
  }

  dispose(): void {
    this.view?.show(null);
    this.session.places.delete(this);
  }
}

class CodeMirrorView implements EditorView {
  readonly editor: CodeMirror;
  shown: CodeMirrorPlace | null = null;

  constructor(
    host: HTMLElement,
    private readonly look: Look,
    private readonly onCursorActivity: () => void,
    private readonly views: Set<CodeMirrorView>,
  ) {
    this.editor = new CodeMirror({
      parent: host,
      state: this.emptyState(),
      dispatchTransactions: (trs, editor) => {
        editor.update(trs);
        if (!this.shown) return;
        for (const tr of trs) this.shown.session.take(tr, this.shown);
        if (trs.some((tr) => tr.docChanged || tr.selection)) onCursorActivity();
      },
    });
    views.add(this);
  }

  /** What the view holds with no file shown: nothing, in the theme (so it has its colours). */
  private emptyState(): EditorState {
    return EditorState.create({ extensions: themeSlot.of(this.look.theme) });
  }

  show(place: EditorPlace | null): void {
    const next = place as CodeMirrorPlace | null;
    if (next === this.shown) return;
    next?.view?.show(null);
    this.shown?.leave();
    this.shown = next;
    if (!next) {
      this.editor.setState(this.emptyState());
      return;
    }
    next.enter(this);
    this.onCursorActivity();
  }

  /** The look changed: what's shown takes it now, the places in the back when they're shown. */
  refresh(): void {
    if (this.shown) this.shown.refresh();
    else this.editor.setState(this.emptyState());
  }

  focus(): void {
    this.editor.focus();
  }

  goTo(line: number, column: number): void {
    if (!this.shown) return;
    const doc = this.editor.state.doc;
    const l = doc.line(Math.min(Math.max(line, 1), doc.lines));
    const pos = Math.min(l.from + Math.max(column, 1) - 1, l.to);
    this.editor.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
    this.editor.focus();
  }

  cursorPosition(): CursorPosition | null {
    if (!this.shown) return null;
    const head = this.editor.state.selection.main.head;
    const line = this.editor.state.doc.lineAt(head);
    return { line: line.number, column: head - line.from + 1 };
  }

  runAction(id: EditorActionId): boolean {
    if (!this.shown) return false;
    this.editor.focus();
    ACTIONS[id](this.editor);
    return true;
  }

  scrollMetrics(): ScrollMetrics | null {
    if (!this.shown) return null;
    this.editor.lineBlockAtHeight(0); // it measures first if it has to: a file just shown has guessed heights
    const { scrollTop, scrollHeight, clientHeight } = this.editor.scrollDOM;
    return { top: scrollTop, height: scrollHeight, viewport: clientHeight };
  }

  scrollTo(top: number): void {
    this.editor.scrollDOM.scrollTo({ top });
  }

  onScroll(listener: () => void): () => void {
    this.editor.scrollDOM.addEventListener('scroll', listener, { passive: true });
    return () => this.editor.scrollDOM.removeEventListener('scroll', listener);
  }

  dispose(): void {
    this.show(null);
    this.editor.destroy();
    this.views.delete(this);
  }
}

export const createCodeMirrorEngine: EngineFactory = ({ settings: initial, onThemeApplied }) => {
  const look = new Look(initial, defaultTheme(initial.theme === 'dark'));
  const views = new Set<CodeMirrorView>();
  // The color theme in use; others load on demand (applyTheme).
  let themeKey = `${DEFAULT_COLOR_THEME}:${initial.theme}`;
  let themeSeq = 0;
  /** The chosen theme is on screen (not just the default, until another has loaded). */
  let themed = false;
  let disposed = false;

  /** Undo and redo are the file's. */
  const ofFile =
    (command: unknown) =>
    (editor: CodeMirror): boolean => {
      const shown = [...views].find((v) => v.editor === editor)?.shown;
      return !!shown && shown.session.step(command as StateCommand, shown);
    };

  // CodeMirror's basicSetup minus autocompletion and linting, and minus the extras that
  // run on every keystroke or selection change (selection-match highlighting, rectangular
  // selection), to keep typing as light as possible.
  const base: Extension = [
    lineNumbers(),
    highlightActiveLineGutter(),
    highlightSpecialChars(),
    foldGutter(),
    drawSelection(),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    indentOnInput(),
    bracketMatching(),
    closeBrackets(),
    highlightActiveLine(),
    layout,
    search({ top: true }),
    keymap.of([
      ...closeBracketsKeymap,
      ...defaultKeymap,
      ...searchKeymap,
      ...historyKeymap.map((binding) => ({ ...binding, run: ofFile(binding.run) })),
      ...foldKeymap,
      { key: 'Tab', run: tab, shift: indentLess },
    ]),
    // The browser's own Undo and Redo (its Edit menu, a touch keyboard).
    CodeMirror.domEventHandlers({
      beforeinput(e, editor) {
        const command = e.inputType === 'historyUndo' ? undo : e.inputType === 'historyRedo' ? redo : null;
        if (!command) return false;
        e.preventDefault();
        return ofFile(command)(editor);
      },
    }),
  ];

  function lookChanged(): void {
    look.stamp++;
    for (const view of views) view.refresh();
  }

  function applyTheme(s: EditorSettings): void {
    const id = colorThemeId(s, 'codemirror');
    // Default follows Light/Dark; the others don't.
    const key = id === DEFAULT_COLOR_THEME ? `${id}:${s.theme}` : id;
    if (key === themeKey) return;
    themeKey = key;
    const seq = ++themeSeq;
    loadTheme(id, s.theme === 'dark').then(
      (ext) => {
        if (seq !== themeSeq || disposed) return;
        look.theme = ext;
        themed = true;
        lookChanged();
        onThemeApplied();
      },
      (err: unknown) => {
        console.error(`milli: couldn't load the ${id} theme`, err);
        if (themeKey === key) themeKey = ''; // picking it again tries again
      },
    );
  }
  applyTheme(initial);
  // Default is built in, so it's in place already: say so (once the engine is returned).
  if (themeSeq === 0) {
    queueMicrotask(() => {
      if (disposed || themeSeq !== 0) return;
      themed = true;
      onThemeApplied();
    });
  }

  return {
    createSession: (...of) => new CodeMirrorSession(...of, look, base),
    createView: (host, onCursorActivity) => new CodeMirrorView(host, look, onCursorActivity, views),
    updateSettings(s) {
      look.settings = s;
      lookChanged();
      applyTheme(s);
    },
    refreshFonts() {
      for (const { editor } of views) editor.requestMeasure();
    },
    nativeMinimap: false,
    editorColors() {
      const [view] = views;
      if (!view || !themed) return null;
      const { dom, contentDOM } = view.editor;
      return { background: getComputedStyle(dom).backgroundColor, foreground: getComputedStyle(contentDOM).color };
    },
    dispose() {
      disposed = true;
    },
  };
};
