// Ace engine: one editor; each document is an Ace EditSession (text, undo, cursor, scroll).
// Only the themes and search box milli needs are bundled (a language's mode loads with its
// first file: languages.ts); no autocompletion extension.
import * as ace from 'ace-builds';
import 'ace-builds/src-noconflict/theme-one_dark';
import 'ace-builds/src-noconflict/theme-chrome';
import 'ace-builds/src-noconflict/ext-searchbox';
// Go to Line opens Ace's prompt: bundled, since Ace can't load its modules by itself here.
import 'ace-builds/src-noconflict/ext-prompt';
import type { EditorSettings } from '../api/types';
import { pageLanguage } from '../languages';
import type { EditorActionId } from '../state/keybindings';
import type { Indentation } from '../util/indentation';
import { type EditorEngine, type EditorSession, type EngineFactory, editorFontFamily } from './engine';
import { resolvedColorTheme } from './themes';

/** The modes loaded so far: a file in one of them is coloured at once. */
const loadedModes = new Set<string>();

/** Loads a language's mode and returns it for setMode (plain text without one). */
async function loadMode(languageId: string): Promise<string> {
  const lang = pageLanguage(languageId)?.ace;
  if (!lang) return 'ace/mode/text';
  await lang.load();
  loadedModes.add(languageId);
  return `ace/mode/${lang.mode}`;
}

/** The mode to show now: plain text while the language's own loads. */
function modeNow(languageId: string): string {
  return loadedModes.has(languageId) ? `ace/mode/${pageLanguage(languageId)?.ace?.mode}` : 'ace/mode/text';
}

/** Ace's other themes, each its own chunk, loaded when picked (the defaults are bundled above). */
const themeModules = import.meta.glob([
  '../../node_modules/ace-builds/src-noconflict/theme-*.js',
  '!**/theme-one_dark.js',
  '!**/theme-chrome.js',
]);

/** Ace theme module name for the settings (Default: One Dark / Chrome by Light/Dark). */
function themeName(s: EditorSettings): string {
  return resolvedColorTheme(s, 'ace');
}

/** Makes sure an Ace theme module is defined; returns its path for setTheme. */
async function loadTheme(name: string): Promise<string> {
  if (name !== 'one_dark' && name !== 'chrome') {
    const load = themeModules[`../../node_modules/ace-builds/src-noconflict/theme-${name}.js`];
    if (!load) throw new Error(`unknown Ace theme ${name}`);
    await load();
  }
  return `ace/theme/${name}`;
}

/** Options stored per session in Ace (re-applied when a session is shown). */
function sessionOptions(s: EditorSettings): Partial<ace.Ace.EditSessionOptions> {
  return { wrap: s.wordWrap };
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

export const createAceEngine: EngineFactory = ({ host, settings: initial, onCursorActivity, onThemeApplied }) => {
  let settings = initial;
  let configStamp = 0;
  let themeKey = '';
  let themeSeq = 0;
  /** A theme is loading: until it's applied, the colours on screen aren't the chosen theme's. */
  let themeLoading = false;
  let disposed = false;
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
  function applyTheme(s: EditorSettings): void {
    const name = themeName(s);
    if (name === themeKey) return;
    themeKey = name;
    const seq = ++themeSeq;
    themeLoading = true;
    loadTheme(name).then(
      (path) => {
        if (seq !== themeSeq || disposed) return;
        editor.renderer.setTheme(path, () => {
          if (seq !== themeSeq || disposed) return;
          themeLoading = false;
          onThemeApplied();
        });
      },
      (err: unknown) => {
        console.error(`milli: couldn't load the ${name} theme`, err);
        if (themeKey === name) themeKey = ''; // picking it again tries again
        if (seq === themeSeq) themeLoading = false; // the previous theme stays
      },
    );
  }
  applyTheme(settings);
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
    languageId = '';
    private disposed = false;

    constructor(content: string, languageId: string, indentation: Indentation, onChange: () => void) {
      this.session = ace.createEditSession(content);
      this.session.setNewLineMode('unix'); // not what the first pasted text has
      // No background syntax checker (Ace's JavaScript mode would start one): milli doesn't
      // lint, and must be off before the mode is set, or the worker starts at once.
      this.session.setUseWorker(false);
      this.setLanguage(languageId);
      this.setIndentation(indentation);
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
      if (languageId === this.languageId) return;
      this.languageId = languageId;
      this.session.setMode(modeNow(languageId));
      if (loadedModes.has(languageId)) return;
      loadMode(languageId).then(
        (mode) => {
          if (!this.disposed && this.languageId === languageId) this.session.setMode(mode);
        },
        (err: unknown) => console.error(`milli: ${languageId} colours`, err),
      );
    }

    setIndentation({ tabs, size }: Indentation): void {
      this.session.setOptions({ tabSize: size, useSoftTabs: !tabs });
    }

    dispose(): void {
      if (shown === this) engine.show(null);
      this.disposed = true;
      this.session.destroy();
    }
  }

  const engine: EditorEngine = {
    createSession: (...of) => new AceSession(...of),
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
    goTo(line, column) {
      if (!shown) return;
      editor.gotoLine(line, Math.max(column, 1) - 1, false);
      editor.scrollToLine(line - 1, true, false, () => {});
      editor.focus();
    },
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
      applyTheme(s);
      applySmoothCaret(s);
      if (shown) {
        shown.session.setOptions(sessionOptions(s));
        shown.stamp = configStamp;
      }
    },
    editorColors() {
      // Before the chosen theme is applied Ace shows its built-in one (white): "not yet", or the
      // tabs above the code would take that colour.
      if (themeLoading) return { background: 'transparent', foreground: '' };
      const text = editor.renderer.content.querySelector('.ace_text-layer') ?? editor.container;
      return { background: getComputedStyle(editor.container).backgroundColor, foreground: getComputedStyle(text).color };
    },
    dispose() {
      disposed = true;
      resizeObserver.disconnect();
      editor.destroy();
      emptySession.destroy();
      el.remove();
    },
  };
  return engine;
};
