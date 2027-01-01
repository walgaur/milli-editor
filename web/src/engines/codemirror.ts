// CodeMirror 6 engine: one EditorView; each document keeps its own EditorState (text,
// selection, undo history). No autocompletion or linting extensions are loaded.
import {
  addCursorAbove,
  addCursorBelow,
  copyLineDown,
  copyLineUp,
  defaultKeymap,
  deleteLine,
  history,
  historyKeymap,
  indentWithTab,
  isolateHistory,
  moveLineDown,
  moveLineUp,
  toggleComment,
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
import { Compartment, EditorSelection, EditorState, type Extension, type StateEffect } from '@codemirror/state';
import { oneDark, oneDarkHighlightStyle } from '@codemirror/theme-one-dark';
import {
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
} from '@codemirror/view';
import type { EditorSettings } from '../api/types';
import { pageLanguage } from '../languages';
import type { EditorActionId } from '../state/keybindings';
import type { Indentation } from '../util/indentation';
import { type EditorEngine, type EditorSession, type EngineFactory, editorFontFamily } from './engine';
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
const layout = EditorView.theme({
  '&': { height: '100%' },
  '.cm-scroller': { lineHeight: '1.5' },
  '.cm-content': { paddingTop: '8px' },
  '&.cm-focused': { outline: 'none' },
});

/**
 * Each EditorView.theme() adds CSS rules to the page for good (style-mod never removes them),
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
  const chrome = EditorView.theme(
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
const smoothCaret = EditorView.theme({
  '.cm-cursor': { transition: 'left 80ms ease-out, top 80ms ease-out' },
  '.cm-cursorLayer': { animationTimingFunction: 'ease-in-out' },
});

function fontTheme(size: number, family: string): Extension {
  return once(`font:${size}:${family}`, () => EditorView.theme({ '&': { fontSize: `${size}px` }, '.cm-scroller': { fontFamily: family } }));
}

function optionsExtension(s: EditorSettings): Extension {
  return [fontTheme(s.fontSize, editorFontFamily(s)), s.smoothCaret ? smoothCaret : [], s.wordWrap ? EditorView.lineWrapping : []];
}

function indentationExtension({ tabs, size }: Indentation): Extension {
  return [EditorState.tabSize.of(size), indentUnit.of(tabs ? '\t' : ' '.repeat(size))];
}

/** milli actions → CodeMirror commands (the search panel includes replace). */
const ACTIONS: Record<EditorActionId, (view: EditorView) => boolean> = {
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

export const createCodeMirrorEngine: EngineFactory = ({ host, settings: initial, onCursorActivity, onThemeApplied }) => {
  let settings = initial;
  let configStamp = 0;
  // The color theme in use; others load on demand (applyTheme).
  let themeKey = `${DEFAULT_COLOR_THEME}:${initial.theme}`;
  let theme: Extension = defaultTheme(initial.theme === 'dark');
  let themeSeq = 0;
  let disposed = false;
  const languageSlot = new Compartment();
  const themeSlot = new Compartment();
  const optionsSlot = new Compartment();
  const indentationSlot = new Compartment();

  let shown: CodeMirrorSession | null = null;

  // CodeMirror's basicSetup minus autocompletion and linting, and minus the extras that
  // run on every keystroke or selection change (selection-match highlighting, rectangular
  // selection), to keep typing as light as possible.
  const base: Extension = [
    lineNumbers(),
    highlightActiveLineGutter(),
    highlightSpecialChars(),
    history(),
    foldGutter(),
    drawSelection(),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    indentOnInput(),
    bracketMatching(),
    highlightActiveLine(),
    layout,
    search({ top: true }),
    keymap.of([...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, indentWithTab]),
    EditorView.updateListener.of((u) => {
      if (u.docChanged) shown?.onChange();
      if (u.docChanged || u.selectionSet) onCursorActivity();
    }),
  ];

  const configEffects = (): StateEffect<unknown>[] => [themeSlot.reconfigure(theme), optionsSlot.reconfigure(optionsExtension(settings))];

  /** What the view holds with no file shown: nothing, in the theme (so it has its colours). */
  const emptyState = (): EditorState => EditorState.create({ extensions: themeSlot.of(theme) });

  const view = new EditorView({ parent: host, state: emptyState() });

  /** Reconfigures every document (the shown one now, the others when shown). */
  function reconfigure(): void {
    configStamp++;
    if (shown) {
      view.dispatch({ effects: configEffects() });
      shown.stamp = configStamp;
    } else {
      view.setState(emptyState());
    }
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
        theme = ext;
        reconfigure();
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
      if (!disposed && themeSeq === 0) onThemeApplied();
    });
  }

  class CodeMirrorSession implements EditorSession {
    state: EditorState;
    stamp = configStamp;
    scroll: StateEffect<unknown> | null = null;
    private languageId = '';

    constructor(
      content: string,
      languageId: string,
      indentation: Indentation,
      readonly onChange: () => void,
    ) {
      this.state = EditorState.create({
        doc: content,
        extensions: [
          base,
          languageSlot.of([]),
          indentationSlot.of(indentationExtension(indentation)),
          themeSlot.of(theme),
          optionsSlot.of(optionsExtension(settings)),
        ],
      });
      this.setLanguage(languageId);
    }

    getValue(): string {
      return (shown === this ? view.state : this.state).doc.toString();
    }

    replaceAll(text: string): void {
      const current = shown === this ? view.state : this.state;
      const head = Math.min(current.selection.main.head, text.length);
      const spec = {
        changes: { from: 0, to: current.doc.length, insert: text },
        selection: EditorSelection.cursor(head),
        annotations: isolateHistory.of('full' as const),
      };
      if (shown === this) {
        const scroll = view.scrollSnapshot();
        view.dispatch(spec);
        view.dispatch({ effects: scroll });
      } else {
        this.state = this.state.update(spec).state;
        this.onChange();
      }
    }

    setLanguage(languageId: string): void {
      if (languageId === this.languageId) return;
      this.languageId = languageId;
      const loaded = loadedLanguages.get(languageId);
      this.colour(loaded ?? []); // plain text while its own colours load
      if (loaded) return;
      loadLanguage(languageId).then(
        (extension) => {
          if (this.languageId === languageId) this.colour(extension);
        },
        (err: unknown) => console.error(`milli: ${languageId} colours`, err),
      );
    }

    private colour(extension: Extension): void {
      this.apply(languageSlot.reconfigure(extension));
    }

    setIndentation(indentation: Indentation): void {
      this.apply(indentationSlot.reconfigure(indentationExtension(indentation)));
    }

    private apply(effects: StateEffect<unknown>): void {
      if (shown === this) view.dispatch({ effects });
      else this.state = this.state.update({ effects }).state;
    }

    dispose(): void {
      if (shown === this) engine.show(null);
    }
  }

  const engine: EditorEngine = {
    createSession: (...of) => new CodeMirrorSession(...of),
    show(session) {
      if (shown) {
        shown.state = view.state;
        shown.scroll = view.scrollSnapshot();
      }
      const next = session as CodeMirrorSession | null;
      shown = next;
      if (!next) {
        view.setState(emptyState());
        return;
      }
      view.setState(next.state);
      if (next.stamp !== configStamp) {
        view.dispatch({ effects: configEffects() });
        next.stamp = configStamp;
      }
      if (next.scroll) view.dispatch({ effects: next.scroll });
      onCursorActivity();
    },
    focus: () => view.focus(),
    runAction(id) {
      if (!shown) return false;
      view.focus();
      ACTIONS[id](view);
      return true;
    },
    refreshFonts: () => view.requestMeasure(),
    goTo(line, column) {
      if (!shown) return;
      const doc = view.state.doc;
      const l = doc.line(Math.min(Math.max(line, 1), doc.lines));
      const pos = Math.min(l.from + Math.max(column, 1) - 1, l.to);
      view.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
      view.focus();
    },
    cursorPosition() {
      if (!shown) return null;
      const head = view.state.selection.main.head;
      const line = view.state.doc.lineAt(head);
      return { line: line.number, column: head - line.from + 1 };
    },
    nativeMinimap: false,
    scrollMetrics: () =>
      shown ? { top: view.scrollDOM.scrollTop, height: view.scrollDOM.scrollHeight, viewport: view.scrollDOM.clientHeight } : null,
    scrollTo: (top) => view.scrollDOM.scrollTo({ top }),
    onScroll(listener) {
      view.scrollDOM.addEventListener('scroll', listener, { passive: true });
      return () => view.scrollDOM.removeEventListener('scroll', listener);
    },
    updateSettings(s) {
      settings = s;
      reconfigure();
      applyTheme(s);
    },
    editorColors() {
      const content = view.contentDOM;
      return { background: getComputedStyle(view.dom).backgroundColor, foreground: getComputedStyle(content).color };
    },
    dispose() {
      disposed = true;
      view.destroy();
    },
  };
  return engine;
};
