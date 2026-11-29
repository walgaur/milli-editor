// Ace engine: one editor; each document is an Ace EditSession (text, undo, cursor, scroll).
// Only the modes, themes and search box milli needs are bundled; no autocompletion extension.
import * as ace from 'ace-builds';
import 'ace-builds/src-noconflict/mode-c_cpp';
import 'ace-builds/src-noconflict/mode-python';
import 'ace-builds/src-noconflict/theme-one_dark';
import 'ace-builds/src-noconflict/theme-chrome';
import 'ace-builds/src-noconflict/ext-searchbox';
import type { EditorSettings } from '../api/types';
import type { EditorActionId } from '../state/keybindings';
import { type EditorPalette, type SyntaxStyle, paletteFor } from './palettes';
import { type EditorEngine, type EditorSession, type EngineFactory, editorFontFamily } from './engine';

function modeFor(languageId: string): string {
  if (languageId === 'c' || languageId === 'cpp') return 'ace/mode/c_cpp';
  if (languageId === 'python') return 'ace/mode/python';
  return 'ace/mode/text';
}

const paletteThemes = new Map<string, ace.Ace.Theme>();

/** An Ace theme (CSS class + CSS) generated from a shared palette, built once per palette. */
function paletteTheme(p: EditorPalette): ace.Ace.Theme {
  const cached = paletteThemes.get(p.id);
  if (cached) return cached;
  const c = `.ace-milli-${p.id}`;
  const css = (style: SyntaxStyle): string => `color: ${style.color};${style.italic ? ' font-style: italic;' : ''}`;
  const x = p.syntax;
  // Later rules are more specific (Ace tokens become class lists like "ace_storage ace_type").
  const rules: [string, string][] = [
    ['', `background-color: ${p.background}; color: ${p.foreground};`],
    [' .ace_gutter', `background: ${p.background}; color: ${p.lineNumber};`],
    [' .ace_gutter-active-line', `background-color: transparent; color: ${p.lineNumberActive};`],
    [' .ace_print-margin', 'width: 1px; background: transparent;'],
    [' .ace_cursor', `color: ${p.cursor};`],
    [' .ace_marker-layer .ace_selection', `background: ${p.selection};`],
    [
      ' .ace_marker-layer .ace_active-line',
      p.lineHighlightBorder
        ? `background: transparent; border: 2px solid ${p.lineHighlight}; box-sizing: border-box;`
        : `background: ${p.lineHighlight};`,
    ],
    [' .ace_marker-layer .ace_bracket', `margin: -1px 0 0 -1px; border: 1px solid ${p.lineNumber};`],
    [' .ace_identifier', css(x.variable)],
    [' .ace_paren, .ace_punctuation', css(x.punctuation)],
    [' .ace_comment', css(x.comment)],
    [' .ace_string', css(x.string)],
    [' .ace_keyword', css(x.declKeyword)],
    [' .ace_keyword.ace_control', css(x.keyword)],
    [' .ace_keyword.ace_operator', css(x.operator)],
    [' .ace_constant.ace_numeric', css(x.number)],
    [' .ace_constant.ace_language', css(x.constant)],
    [' .ace_constant.ace_language.ace_escape', css(x.escape)],
    [' .ace_constant.ace_other', css(x.includePath)],
    [' .ace_storage', css(x.modifier)],
    [' .ace_storage.ace_type', css(x.typeKeyword)],
    [' .ace_support.ace_function', css(x.builtin)],
    [' .ace_support.ace_type, .ace_support.ace_class', css(x.type)],
    [' .ace_entity.ace_name.ace_function', css(x.functionDef)],
    [' .ace_variable.ace_language', css(x.self)],
    [' .ace_variable.ace_parameter', css(x.parameter)],
  ];
  const cssText = rules
    .map(([sel, body]) => `${sel.split(',').map((part) => `${c}${part.startsWith(' ') ? '' : ' '}${part}`).join(',')} { ${body} }`)
    .join('\n');
  const theme: ace.Ace.Theme = { cssClass: c.slice(1), cssText, isDark: p.dark };
  paletteThemes.set(p.id, theme);
  return theme;
}

/** A built-in Ace theme path, or a theme generated from the palette. */
function themeFor(s: EditorSettings): string | ace.Ace.Theme {
  const palette = paletteFor(s);
  if (palette) return paletteTheme(palette);
  return builtinTheme(s);
}

function builtinTheme(s: EditorSettings): string {
  return s.theme === 'dark' ? 'ace/theme/one_dark' : 'ace/theme/chrome';
}

/** Options stored per session in Ace (re-applied when a session is shown). */
function sessionOptions(s: EditorSettings): Partial<ace.Ace.EditSessionOptions> {
  return { tabSize: s.tabSize, useSoftTabs: true, wrap: s.wordWrap };
}

/** milli actions → Ace's built-in command names. */
const ACTIONS: Record<EditorActionId, string> = {
  find: 'find',
  replace: 'replace',
  gotoLine: 'gotoline',
  moveLineUp: 'movelinesup',
  moveLineDown: 'movelinesdown',
  copyLineUp: 'copylinesup',
  copyLineDown: 'copylinesdown',
  deleteLine: 'removeline',
  toggleComment: 'togglecomment',
  addCursorAbove: 'addCursorAbove',
  addCursorBelow: 'addCursorBelow',
  selectNextOccurrence: 'selectMoreAfter',
  selectAllOccurrences: 'findAll',
};

export const createAceEngine: EngineFactory = ({ host, settings: initial, onCursorActivity }) => {
  let settings = initial;
  let configStamp = 0;
  const el = document.createElement('div');
  el.className = 'ace-host';
  host.append(el);

  const editor = ace.edit(el, {
    fontSize: settings.fontSize,
    fontFamily: editorFontFamily(settings),
    showPrintMargin: false,
    highlightActiveLine: true,
    useWorker: false,
    highlightSelectedWord: false, // lean: no occurrence highlighting while typing
    scrollPastEnd: 0,
  });
  editor.renderer.setTheme(themeFor(settings));
  editor.renderer.setScrollMargin(8, 0, 0, 0);
  function applySmoothCaret(s: EditorSettings): void {
    editor.setOption('cursorStyle', s.smoothCaret ? 'smooth' : 'ace');
    el.classList.toggle('smooth-caret', s.smoothCaret);
  }
  applySmoothCaret(settings);

  editor.on('changeSelection', onCursorActivity);
  editor.on('changeSession', onCursorActivity);

  // Ace measures its container explicitly.
  const resizeObserver = new ResizeObserver(() => editor.resize());
  resizeObserver.observe(host);

  const emptySession = ace.createEditSession('');
  editor.setSession(emptySession);
  let shown: AceSession | null = null;

  class AceSession implements EditorSession {
    readonly session: ace.Ace.EditSession;
    stamp = -1;

    constructor(content: string, languageId: string, onChange: () => void) {
      this.session = ace.createEditSession(content, modeFor(languageId) as unknown as ace.Ace.SyntaxMode);
      this.session.setUndoManager(new ace.UndoManager());
      this.session.on('change', onChange);
    }

    getValue(): string {
      return this.session.getValue();
    }

    replaceAll(text: string): void {
      const s = this.session;
      const cursor = s.selection.getCursor();
      const scrollTop = s.getScrollTop();
      const lastRow = s.getLength() - 1;
      s.replace(new ace.Range(0, 0, lastRow, s.getLine(lastRow).length), text);
      s.selection.moveCursorTo(Math.min(cursor.row, s.getLength() - 1), cursor.column);
      s.selection.clearSelection();
      s.setScrollTop(scrollTop);
    }

    setLanguage(languageId: string): void {
      this.session.setMode(modeFor(languageId));
    }

    dispose(): void {
      if (shown === this) engine.show(null);
      this.session.destroy();
    }
  }

  const engine: EditorEngine = {
    createSession: (content, languageId, onChange) => new AceSession(content, languageId, onChange),
    show(session) {
      const next = session as AceSession | null;
      shown = next;
      if (!next) {
        editor.setSession(emptySession);
        return;
      }
      if (next.stamp !== configStamp) {
        next.session.setOptions(sessionOptions(settings));
        next.stamp = configStamp;
      }
      editor.setSession(next.session);
      editor.resize();
    },
    focus: () => editor.focus(),
    runAction(id) {
      if (!shown) return false;
      editor.focus();
      return editor.execCommand(ACTIONS[id]) !== false;
    },
    refreshFonts: () => editor.renderer.updateFontSize(),
    cursorPosition() {
      if (!shown) return null;
      const p = editor.getCursorPosition();
      return { line: p.row + 1, column: p.column + 1 };
    },
    nativeMinimap: false,
    scrollMetrics() {
      if (!shown) return null;
      const s = shown.session;
      const lineHeight = editor.renderer.lineHeight || 1;
      return { top: s.getScrollTop(), height: s.getScreenLength() * lineHeight, viewport: editor.renderer.scroller.clientHeight };
    },
    scrollTo: (top) => shown?.session.setScrollTop(top),
    onScroll(listener) {
      // Ace scrolls virtually: follow the shown session's scroll events.
      const onChange = (): void => listener();
      let current: ace.Ace.EditSession | null = null;
      const follow = (): void => {
        current?.off('changeScrollTop', onChange);
        current = shown?.session ?? null;
        current?.on('changeScrollTop', onChange);
      };
      follow();
      editor.on('changeSession', follow);
      return () => {
        current?.off('changeScrollTop', onChange);
        editor.off('changeSession', follow);
      };
    },
    updateSettings(s) {
      settings = s;
      configStamp++;
      editor.setOptions({ fontSize: s.fontSize, fontFamily: editorFontFamily(s) });
      editor.renderer.setTheme(themeFor(s));
      applySmoothCaret(s);
      if (shown) {
        shown.session.setOptions(sessionOptions(s));
        shown.stamp = configStamp;
      }
    },
    dispose() {
      resizeObserver.disconnect();
      editor.destroy();
      emptySession.destroy();
      el.remove();
    },
  };
  return engine;
};
