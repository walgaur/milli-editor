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
import { gotoLine, openSearchPanel, search, searchKeymap, selectNextOccurrence, selectSelectionMatches } from '@codemirror/search';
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
import { type Tag, styleTags, tags as t } from '@lezer/highlight';
import type { EditorSettings } from '../api/types';
import type { EditorActionId } from '../state/keybindings';
import { type EditorEngine, type EditorSession, type EngineFactory, editorFontFamily } from './engine';
import { type EditorPalette, type SyntaxStyle, paletteFor } from './palettes';

/**
 * C/C++ tagged closer to VS Code's grammar: `using` is colored like control flow
 * (keyword.other.using), and the name in `using namespace std;` is a namespace.
 */
const cppForThemes = cppLanguage.configure({
  props: [styleTags({ using: t.controlKeyword, 'UsingDeclaration/Identifier': t.namespace })],
});

function languageExtension(id: string): Extension {
  if (id === 'c' || id === 'cpp') return cppForThemes;
  if (id === 'python') return pythonLanguage;
  return [];
}

const paletteThemes = new Map<string, Extension>();

/** Chrome + highlight style for a shared palette (built once per palette). */
function paletteExtension(p: EditorPalette): Extension {
  const cached = paletteThemes.get(p.id);
  if (cached) return cached;
  const chrome = EditorView.theme(
    {
      '&': { height: '100%', backgroundColor: p.background, color: p.foreground },
      '.cm-scroller': { lineHeight: '1.5' },
      '.cm-content': { caretColor: p.cursor, paddingTop: '8px' },
      '.cm-cursor, .cm-dropCursor': { borderLeftColor: p.cursor },
      '.cm-gutters': { backgroundColor: p.background, color: p.lineNumber, border: 'none' },
      '.cm-activeLineGutter': { backgroundColor: 'transparent', color: p.lineNumberActive },
      '.cm-activeLine': p.lineHighlightBorder
        ? { backgroundColor: 'transparent', boxShadow: `inset 0 0 0 2px ${p.lineHighlight}` }
        : { backgroundColor: p.lineHighlight },
      '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
        backgroundColor: p.selection,
      },
      '&.cm-focused': { outline: 'none' },
    },
    { dark: p.dark },
  );
  const x = p.syntax;
  const spec = (tag: Tag | Tag[], style: SyntaxStyle) => ({ tag, color: style.color, ...(style.italic ? { fontStyle: 'italic' } : {}) });
  const style = HighlightStyle.define([
    spec([t.comment, t.lineComment, t.blockComment, t.docComment], x.comment),
    spec([t.string, t.special(t.string), t.docString], x.string),
    spec(t.escape, x.escape),
    spec(t.character, x.char),
    spec([t.number, t.integer, t.float], x.number),
    spec([t.bool, t.null, t.atom, t.constant(t.variableName)], x.constant),
    spec([t.keyword, t.definitionKeyword], x.declKeyword),
    spec(t.operatorKeyword, x.operatorKeyword),
    spec([t.controlKeyword, t.moduleKeyword], x.keyword),
    spec(t.standard(t.typeName), x.typeKeyword),
    spec(t.modifier, x.modifier),
    spec([t.typeName, t.className, t.namespace], x.type),
    spec([t.function(t.definition(t.variableName)), t.definition(t.className), t.function(t.definition(t.propertyName))], x.functionDef),
    spec([t.function(t.variableName), t.function(t.propertyName)], x.functionCall),
    spec(t.standard(t.variableName), x.builtin),
    spec([t.variableName, t.propertyName, t.definition(t.variableName)], x.variable),
    spec(t.local(t.variableName), x.parameter),
    spec(t.self, x.self),
    spec([t.operator, t.arithmeticOperator, t.compareOperator, t.logicOperator, t.bitwiseOperator, t.updateOperator, t.definitionOperator, t.derefOperator], x.operator),
    spec([t.punctuation, t.separator, t.bracket, t.paren, t.squareBracket, t.brace, t.angleBracket], x.punctuation),
    spec([t.processingInstruction, t.macroName], x.preprocessor),
    spec(t.meta, x.decorator),
  ]);
  const ext = [chrome, syntaxHighlighting(style)];
  paletteThemes.set(p.id, ext);
  return ext;
}

/** Editor chrome + syntax colors for the current theme settings. */
function themeExtension(s: EditorSettings): Extension {
  const palette = paletteFor(s);
  if (palette) return paletteExtension(palette);
  const dark = s.theme === 'dark';
  const bg = 'var(--bg-editor)';
  const fg = 'var(--text)';
  const chrome = EditorView.theme(
    {
      '&': { height: '100%', backgroundColor: bg, color: fg },
      '.cm-scroller': { lineHeight: '1.5' },
      '.cm-content': { caretColor: fg, paddingTop: '8px' },
      '.cm-cursor, .cm-dropCursor': { borderLeftColor: fg },
      '.cm-gutters': { backgroundColor: bg, color: dark ? '#555b64' : '#a3a9b1', border: 'none' },
      '.cm-activeLineGutter': { backgroundColor: 'transparent', color: dark ? '#b4bac3' : '#3b424b' },
      '.cm-activeLine': { backgroundColor: dark ? '#25272c' : '#f3f5f8' },
      '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
        backgroundColor: dark ? '#264f78' : '#add6ff',
      },
      '&.cm-focused': { outline: 'none' },
    },
    { dark },
  );
  const style = dark ? oneDarkHighlightStyle : defaultHighlightStyle;
  return [chrome, syntaxHighlighting(style)];
}

/** Smooth caret: the cursor glides to its new position and fades instead of blinking hard. */
const smoothCaret = EditorView.theme({
  '.cm-cursor': { transition: 'left 80ms ease-out, top 80ms ease-out' },
  '.cm-cursorLayer': { animationTimingFunction: 'ease-in-out' },
});

function optionsExtension(s: EditorSettings): Extension {
  return [
    EditorView.theme({ '&': { fontSize: `${s.fontSize}px` }, '.cm-scroller': { fontFamily: editorFontFamily(s) } }),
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

export const createCodeMirrorEngine: EngineFactory = ({ host, settings: initial, onCursorActivity }) => {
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
      if (u.docChanged || u.selectionSet) onCursorActivity();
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
