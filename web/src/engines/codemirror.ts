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
import { cppLanguage } from '@codemirror/lang-cpp';
import { pythonLanguage } from '@codemirror/lang-python';
import {
  HighlightStyle,
  bracketMatching,
  defaultHighlightStyle,
  foldGutter,
  foldKeymap,
  indentOnInput,
  indentUnit,
  syntaxHighlighting,
} from '@codemirror/language';
import { openSearchPanel, search, searchKeymap, selectNextOccurrence, selectSelectionMatches } from '@codemirror/search';
import { Compartment, EditorSelection, EditorState, type Extension, type StateEffect } from '@codemirror/state';
import { oneDarkHighlightStyle } from '@codemirror/theme-one-dark';
import {
  EditorView,
  drawSelection,
  dropCursor,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
} from '@codemirror/view';
import { tags as t } from '@lezer/highlight';
import type { EditorSettings } from '../api/types';
import type { EditorActionId } from '../state/keybindings';
import { EDITOR_FONT_FAMILY, type EditorEngine, type EditorSession, type EngineFactory } from './engine';

function languageExtension(id: string): Extension {
  if (id === 'c' || id === 'cpp') return cppLanguage;
  if (id === 'python') return pythonLanguage;
  return [];
}

const highContrastDark = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.modifier], color: '#569cd6', fontWeight: 'bold' },
  { tag: [t.string, t.special(t.string)], color: '#ce9178' },
  { tag: [t.number, t.bool, t.null], color: '#b5cea8' },
  { tag: [t.comment, t.lineComment, t.blockComment], color: '#7ca668' },
  { tag: [t.typeName, t.className, t.standard(t.typeName)], color: '#4ec9b0' },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: '#dcdcaa' },
  { tag: [t.processingInstruction, t.meta], color: '#c586c0' },
  { tag: t.operator, color: '#ffffff' },
]);

const highContrastLight = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.modifier], color: '#0000ff', fontWeight: 'bold' },
  { tag: [t.string, t.special(t.string)], color: '#a31515' },
  { tag: [t.number, t.bool, t.null], color: '#098658' },
  { tag: [t.comment, t.lineComment, t.blockComment], color: '#008000' },
  { tag: [t.typeName, t.className, t.standard(t.typeName)], color: '#267f99' },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: '#795e26' },
  { tag: [t.processingInstruction, t.meta], color: '#af00db' },
  { tag: t.operator, color: '#000000' },
]);

/** Editor chrome + syntax colors for the current theme settings. */
function themeExtension(s: EditorSettings): Extension {
  const dark = s.theme === 'dark';
  const hc = s.colorTheme === 'high-contrast';
  const bg = hc ? (dark ? '#000000' : '#ffffff') : 'var(--bg-editor)';
  const fg = hc ? (dark ? '#ffffff' : '#000000') : 'var(--text)';
  const chrome = EditorView.theme(
    {
      '&': { height: '100%', backgroundColor: bg, color: fg },
      '.cm-scroller': { fontFamily: EDITOR_FONT_FAMILY, lineHeight: '1.5' },
      '.cm-content': { caretColor: fg, paddingTop: '8px' },
      '.cm-cursor, .cm-dropCursor': { borderLeftColor: fg },
      '.cm-gutters': { backgroundColor: bg, color: dark ? '#555b64' : '#a3a9b1', border: 'none' },
      '.cm-activeLineGutter': { backgroundColor: 'transparent', color: dark ? '#b4bac3' : '#3b424b' },
      '.cm-activeLine': { backgroundColor: hc ? 'transparent' : dark ? '#25272c' : '#f3f5f8' },
      '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
        backgroundColor: dark ? '#264f78' : '#add6ff',
      },
      '&.cm-focused': { outline: 'none' },
    },
    { dark },
  );
  const style = hc ? (dark ? highContrastDark : highContrastLight) : dark ? oneDarkHighlightStyle : defaultHighlightStyle;
  return [chrome, syntaxHighlighting(style)];
}

/** Smooth caret: the cursor glides to its new position and fades instead of blinking hard. */
const smoothCaret = EditorView.theme({
  '.cm-cursor': { transition: 'left 80ms ease-out, top 80ms ease-out' },
  '.cm-cursorLayer': { animationTimingFunction: 'ease-in-out' },
});

function optionsExtension(s: EditorSettings): Extension {
  return [
    EditorView.theme({ '&': { fontSize: `${s.fontSize}px` } }),
    s.smoothCaret ? smoothCaret : [],
    s.wordWrap ? EditorView.lineWrapping : [],
    EditorState.tabSize.of(s.tabSize),
    indentUnit.of(' '.repeat(s.tabSize)),
  ];
}

/** milli actions → CodeMirror commands (the search panel includes replace). */
const ACTIONS: Record<EditorActionId, (view: EditorView) => boolean> = {
  find: openSearchPanel,
  replace: openSearchPanel,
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

export const createCodeMirrorEngine: EngineFactory = ({ host, settings: initial }) => {
  let settings = initial;
  let configStamp = 0;
  const languageSlot = new Compartment();
  const themeSlot = new Compartment();
  const optionsSlot = new Compartment();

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
    search({ top: true }),
    keymap.of([...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, indentWithTab]),
    EditorView.updateListener.of((u) => {
      if (u.docChanged) shown?.onChange();
    }),
  ];

  const configEffects = (): StateEffect<unknown>[] => [
    themeSlot.reconfigure(themeExtension(settings)),
    optionsSlot.reconfigure(optionsExtension(settings)),
  ];

  const view = new EditorView({ parent: host, state: EditorState.create() });

  class CodeMirrorSession implements EditorSession {
    state: EditorState;
    stamp = configStamp;
    scroll: StateEffect<unknown> | null = null;
    private languageId: string;

    constructor(
      content: string,
      languageId: string,
      readonly onChange: () => void,
    ) {
      this.languageId = languageId;
      this.state = EditorState.create({
        doc: content,
        extensions: [
          base,
          languageSlot.of(languageExtension(languageId)),
          themeSlot.of(themeExtension(settings)),
          optionsSlot.of(optionsExtension(settings)),
        ],
      });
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
      const effects = languageSlot.reconfigure(languageExtension(languageId));
      if (shown === this) view.dispatch({ effects });
      else this.state = this.state.update({ effects }).state;
    }

    dispose(): void {
      if (shown === this) engine.show(null);
    }
  }

  const engine: EditorEngine = {
    createSession: (content, languageId, onChange) => new CodeMirrorSession(content, languageId, onChange),
    show(session) {
      if (shown) {
        shown.state = view.state;
        shown.scroll = view.scrollSnapshot();
      }
      const next = session as CodeMirrorSession | null;
      shown = next;
      if (!next) {
        view.setState(EditorState.create());
        return;
      }
      view.setState(next.state);
      if (next.stamp !== configStamp) {
        view.dispatch({ effects: configEffects() });
        next.stamp = configStamp;
      }
      if (next.scroll) view.dispatch({ effects: next.scroll });
    },
    focus: () => view.focus(),
    runAction(id) {
      if (!shown) return false;
      view.focus();
      ACTIONS[id](view);
      return true;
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
      configStamp++;
      if (shown) {
        view.dispatch({ effects: configEffects() });
        shown.stamp = configStamp;
      }
    },
    dispose: () => view.destroy(),
  };
  return engine;
};
