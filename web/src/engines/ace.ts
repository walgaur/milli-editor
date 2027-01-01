// Ace engine: a file is an Ace Document with an UndoManager; a place is an EditSession on both
// (cursor, scroll, folded lines), as in Ace's own split view.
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
import type { CursorPosition } from '../state/cursor';
import type { EditorActionId } from '../state/keybindings';
import type { Indentation } from '../util/indentation';
import { type EditorPlace, type EditorSession, type EditorView, type EngineFactory, editorFontFamily, type ScrollMetrics } from './engine';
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

/** What every view looks like: the settings, and the colour theme that's loaded. */
interface Look {
  settings: EditorSettings;
  /** Ace's path of the theme, or null before the first one is loaded. */
  theme: string | null;
}

class AceSession implements EditorSession {
  readonly places = new Set<AcePlace>();
  private readonly document: ace.Ace.Document;
  readonly undo = new ace.UndoManager();
  /** Whether the next change belongs to the same undo step as the last: Ace keeps it by edit session. */
  private joinsLast = false;
  private languageId = '';
  private indentation: Indentation;
  /** Keeps the undo history of a file that no tab has shown yet; the first place takes it. */
  private unplaced: ace.Ace.EditSession | null;

  constructor(content: string, languageId: string, indentation: Indentation, onChange: () => void) {
    this.indentation = indentation;
    const first = ace.createEditSession(content);
    this.document = first.getDocument();
    this.document.setNewLineMode('unix'); // not what the first pasted text has
    this.unplaced = this.prepare(first);
    this.setLanguage(languageId);
    // On the document: each edit session tells about every change too.
    this.document.on('change', onChange);
  }

  /** An edit session on the file's text and history. */
  editSession(): ace.Ace.EditSession {
    const first = this.unplaced;
    this.unplaced = null;
    if (first) return first;
    const next = this.prepare(new ace.EditSession(this.document));
    next.setMode(modeNow(this.languageId));
    return next;
  }

  private prepare(edit: ace.Ace.EditSession): ace.Ace.EditSession {
    // No background syntax checker (Ace's JavaScript mode would start one): milli doesn't
    // lint, and must be off before the mode is set, or the worker starts at once.
    edit.setUseWorker(false);
    edit.setOptions({ tabSize: this.indentation.size, useSoftTabs: !this.indentation.tabs });
    edit.setUndoManager(this.undo);
    // One for the file: the edit session asked is the oldest, not the one typed in, and typing
    // in another would be undone letter by letter.
    Object.defineProperty(edit, 'mergeUndoDeltas', { get: () => this.joinsLast, set: (joins: boolean) => (this.joinsLast = joins) });
    return edit;
  }

  private get edits(): ace.Ace.EditSession[] {
    return this.unplaced ? [this.unplaced] : [...this.places].map((p) => p.edit);
  }

  getValue(): string {
    return this.document.getValue();
  }

  replaceAll(text: string): void {
    if (this.edits.length === 0) this.unplaced = this.editSession(); // for the history
    const places = this.edits.map((edit) => ({ edit, cursor: edit.selection.getCursor(), top: edit.getScrollTop() }));
    const last = this.document.getLength() - 1;
    places[0].edit.replace(new ace.Range(0, 0, last, this.document.getLine(last).length), text);
    for (const { edit, cursor, top } of places) {
      edit.selection.moveCursorTo(Math.min(cursor.row, edit.getLength() - 1), cursor.column);
      edit.selection.clearSelection();
      edit.setScrollTop(top);
    }
  }

  setLanguage(languageId: string): void {
    if (languageId === this.languageId) return;
    this.languageId = languageId;
    for (const edit of this.edits) edit.setMode(modeNow(languageId));
    if (loadedModes.has(languageId)) return;
    loadMode(languageId).then(
      (mode) => {
        if (this.languageId === languageId) for (const edit of this.edits) edit.setMode(mode);
      },
      (err: unknown) => console.error(`milli: ${languageId} colours`, err),
    );
  }

  setIndentation(indentation: Indentation): void {
    this.indentation = indentation;
    for (const edit of this.edits) edit.setOptions({ tabSize: indentation.size, useSoftTabs: !indentation.tabs });
  }

  place(from?: EditorPlace): EditorPlace {
    return new AcePlace(this, from as AcePlace | undefined);
  }

  dispose(): void {
    for (const place of this.places) place.dispose();
    this.unplaced?.destroy();
    this.unplaced = null;
  }
}

class AcePlace implements EditorPlace {
  readonly edit: ace.Ace.EditSession;
  view: AceView | null = null;

  constructor(
    readonly session: AceSession,
    from?: AcePlace,
  ) {
    this.edit = session.editSession();
    session.places.add(this);
    if (!from) return;
    this.edit.addFolds(from.edit.getAllFolds().map((fold) => fold.clone()));
    this.edit.selection.fromJSON(from.edit.selection.toJSON());
    this.edit.setScrollTop(from.edit.getScrollTop());
  }

  dispose(): void {
    this.view?.show(null);
    this.session.places.delete(this);
    this.edit.destroy();
  }
}

class AceView implements EditorView {
  readonly editor: ace.Ace.Editor;
  private readonly el = document.createElement('div');
  private readonly empty = ace.createEditSession('');
  private readonly resizeObserver: ResizeObserver;
  private readonly scrolled = new Set<() => void>();
  private shown: AcePlace | null = null;

  constructor(
    host: HTMLElement,
    private readonly look: Look,
    onCursorActivity: () => void,
    private readonly views: Set<AceView>,
  ) {
    this.el.className = 'ace-host';
    host.append(this.el);
    this.editor = ace.edit(this.el, {
      showPrintMargin: false,
      highlightActiveLine: true,
      useWorker: false,
      highlightSelectedWord: false, // lean: no occurrence highlighting while typing
      scrollPastEnd: 0,
    });
    this.applySettings();
    this.applyTheme();
    this.editor.renderer.setScrollMargin(8, 0, 0, 0);
    this.editor.on('changeSelection', onCursorActivity);
    this.editor.on('changeSession', onCursorActivity);
    // What's typed here never joins the undo step of what was typed in another view.
    this.editor.on('focus', () => this.shown?.session.undo.startNewGroup());
    // Ace measures its container explicitly.
    this.resizeObserver = new ResizeObserver(() => this.editor.resize());
    this.resizeObserver.observe(host);
    this.editor.setSession(this.empty);
    views.add(this);
  }

  applySettings(): void {
    const s = this.look.settings;
    this.editor.setOptions({ fontSize: s.fontSize, fontFamily: editorFontFamily(s), cursorStyle: s.smoothCaret ? 'smooth' : 'ace' });
    this.el.classList.toggle('smooth-caret', s.smoothCaret);
    this.applyWrap();
  }

  /** Ace keeps word wrap with the edit session: the others get it when they're shown. */
  private applyWrap(): void {
    this.shown?.edit.setOption('wrap', this.look.settings.wordWrap);
  }

  applyTheme(): void {
    if (this.look.theme) this.editor.renderer.setTheme(this.look.theme);
  }

  show(place: EditorPlace | null): void {
    const next = place as AcePlace | null;
    if (next === this.shown) return;
    next?.view?.show(null);
    if (this.shown) {
      this.shown.view = null;
      this.shown.edit.off('changeScrollTop', this.onScrolled);
    }
    this.shown = next;
    if (!next) {
      this.editor.setSession(this.empty);
      return;
    }
    next.view = this;
    this.applyWrap();
    next.edit.on('changeScrollTop', this.onScrolled);
    this.editor.setSession(next.edit);
    this.editor.resize();
  }

  focus(): void {
    this.editor.focus();
  }

  goTo(line: number, column: number): void {
    if (!this.shown) return;
    this.editor.gotoLine(line, Math.max(column, 1) - 1, false);
    this.editor.scrollToLine(line - 1, true, false, () => {});
    this.editor.focus();
  }

  cursorPosition(): CursorPosition | null {
    if (!this.shown) return null;
    const p = this.editor.getCursorPosition();
    return { line: p.row + 1, column: p.column + 1 };
  }

  runAction(id: EditorActionId): boolean {
    if (!this.shown) return false;
    this.editor.focus();
    return this.editor.execCommand(ACTIONS[id]) !== false;
  }

  scrollMetrics(): ScrollMetrics | null {
    if (!this.shown) return null;
    const { edit } = this.shown;
    const { renderer } = this.editor;
    if (!renderer.lineHeight) renderer.updateFontSize(); // just made: it measures now
    return {
      top: edit.getScrollTop(),
      height: edit.getScreenLength() * (renderer.lineHeight || 1),
      viewport: renderer.scroller.clientHeight,
    };
  }

  scrollTo(top: number): void {
    this.shown?.edit.setScrollTop(top);
  }

  private readonly onScrolled = (): void => {
    for (const listener of this.scrolled) listener();
  };

  /** Ace scrolls virtually: the edit session tells (show). */
  onScroll(listener: () => void): () => void {
    this.scrolled.add(listener);
    return () => this.scrolled.delete(listener);
  }

  dispose(): void {
    this.show(null);
    this.resizeObserver.disconnect();
    this.editor.destroy();
    this.empty.destroy();
    this.el.remove();
    this.views.delete(this);
  }
}

export const createAceEngine: EngineFactory = ({ settings, onThemeApplied }) => {
  const look: Look = { settings, theme: null };
  const views = new Set<AceView>();
  let themeKey = '';
  let themeSeq = 0;
  /** A theme is loading: until it's applied, the colours on screen aren't the chosen theme's. */
  let themeLoading = false;
  let disposed = false;

  function applyTheme(s: EditorSettings): void {
    const name = themeName(s);
    if (name === themeKey) return;
    themeKey = name;
    const seq = ++themeSeq;
    themeLoading = true;
    loadTheme(name).then(
      (path) => {
        if (seq !== themeSeq || disposed) return;
        themeLoading = false;
        look.theme = path;
        for (const view of views) view.applyTheme(); // at once: it's loaded
        onThemeApplied();
      },
      (err: unknown) => {
        console.error(`milli: couldn't load the ${name} theme`, err);
        if (themeKey === name) themeKey = ''; // picking it again tries again
        if (seq === themeSeq) themeLoading = false; // the previous theme stays
      },
    );
  }
  applyTheme(settings);

  return {
    createSession: (...of) => new AceSession(...of),
    createView: (host, onCursorActivity) => new AceView(host, look, onCursorActivity, views),
    updateSettings(s) {
      look.settings = s;
      for (const view of views) view.applySettings();
      applyTheme(s);
    },
    refreshFonts() {
      for (const { editor } of views) editor.renderer.updateFontSize();
    },
    nativeMinimap: false,
    editorColors() {
      const [view] = views;
      // Before the chosen theme is applied Ace shows its built-in one (white), and the tabs
      // above the code would take that colour.
      if (!view || themeLoading || !look.theme) return null;
      const { container, renderer } = view.editor;
      const text = renderer.content.querySelector('.ace_text-layer') ?? container;
      return { background: getComputedStyle(container).backgroundColor, foreground: getComputedStyle(text).color };
    },
    dispose() {
      disposed = true;
    },
  };
};
