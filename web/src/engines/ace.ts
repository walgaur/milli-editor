// Ace engine: one editor; each document is an Ace EditSession (text, undo, cursor, scroll).
// Only the modes, themes and search box milli needs are bundled; no autocompletion extension.
import * as ace from 'ace-builds';
import 'ace-builds/src-noconflict/mode-c_cpp';
import 'ace-builds/src-noconflict/mode-python';
import 'ace-builds/src-noconflict/theme-one_dark';
import 'ace-builds/src-noconflict/theme-chrome';
import 'ace-builds/src-noconflict/theme-tomorrow_night_bright';
import 'ace-builds/src-noconflict/theme-textmate';
import 'ace-builds/src-noconflict/ext-searchbox';
import type { EditorSettings } from '../api/types';
import type { EditorActionId } from '../state/keybindings';
import { EDITOR_FONT_FAMILY, type EditorEngine, type EditorSession, type EngineFactory } from './engine';

function modeFor(languageId: string): string {
  if (languageId === 'c' || languageId === 'cpp') return 'ace/mode/c_cpp';
  if (languageId === 'python') return 'ace/mode/python';
  return 'ace/mode/text';
}

function themeFor(s: EditorSettings): string {
  if (s.colorTheme === 'high-contrast') return s.theme === 'dark' ? 'ace/theme/tomorrow_night_bright' : 'ace/theme/textmate';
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

export const createAceEngine: EngineFactory = ({ host, settings: initial }) => {
  let settings = initial;
  let configStamp = 0;
  const el = document.createElement('div');
  el.className = 'ace-host';
  host.append(el);

  const editor = ace.edit(el, {
    fontSize: settings.fontSize,
    fontFamily: EDITOR_FONT_FAMILY,
    theme: themeFor(settings),
    showPrintMargin: false,
    highlightActiveLine: true,
    useWorker: false,
    highlightSelectedWord: false, // lean: no occurrence highlighting while typing
    scrollPastEnd: 0,
  });
  editor.renderer.setScrollMargin(8, 0, 0, 0);
  function applySmoothCaret(s: EditorSettings): void {
    editor.setOption('cursorStyle', s.smoothCaret ? 'smooth' : 'ace');
    el.classList.toggle('smooth-caret', s.smoothCaret);
  }
  applySmoothCaret(settings);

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
      editor.setOptions({ fontSize: s.fontSize, theme: themeFor(s) });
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
