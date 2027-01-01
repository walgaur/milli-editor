// The code on the page: the selected editor engine (loaded on demand) with its colours, fonts
// and settings, which every pane of code shares. A pane itself is in codePane.ts; engine-specific
// code lives in src/engines/.
import type { EditorEngineId } from '../api/types';
import { cleanFamily, type EditorEngine, editorFontFamily } from '../engines/engine';
import { loadEngine } from '../engines/load';
import { showToast, store } from '../state/appState';
import { publishCursor } from '../state/cursor';
import { focusFront, showCurrent } from '../state/dock';
import { attachEngine, setDocumentLanguage, tabSizeChanged } from '../state/documents';
import { connectEditor } from '../state/editorBridge';
import { setEditorColors } from '../state/editorColors';
import { highlightLanguageId } from '../state/languages';
import { partFailed } from '../state/pageVersion';
import { settingsSynced } from '../state/settings';
import { engineName } from '../state/settingsDefaults';
import { isDark } from '../util/color';
import { type CodePane, createCodePane } from './codePane';

export interface CodeEditor {
  /** One more pane (until its dispose). */
  createPane(): CodePane;
  /** The pane used last: shortcuts run in it, and the status bar says where its cursor is. */
  setCurrent(pane: CodePane | null): void;
}

export function createCodeEditor(): CodeEditor {
  let engine: EditorEngine | null = null;
  const panes = new Set<CodePane>();
  let current: CodePane | null = null;
  /** What the panes say in place of the code while there's no engine. */
  let status: string | null = null;
  const setStatus = (next: string | null): void => {
    status = next;
    for (const p of panes) p.setStatus(next);
  };
  // Cursor position for the status bar, at most once per frame.
  let cursorFrame = 0;
  function cursorActivity(): void {
    if (cursorFrame) return;
    cursorFrame = requestAnimationFrame(() => {
      cursorFrame = 0;
      publishCursor(current?.view()?.cursorPosition() ?? null);
    });
  }

  let loadSeq = 0;

  async function switchEngine(id: EditorEngineId): Promise<void> {
    const seq = ++loadSeq;
    setStatus(`Loading the ${engineName(id)} editor…`);
    try {
      const factory = await loadEngine(id);
      if (seq !== loadSeq) return; // a newer switch won
      const next = factory({
        settings: store.get().settings.editor,
        onThemeApplied: () => {
          if (engine === next) applyEditorColors();
        },
      });
      // Every view goes before the old engine does.
      for (const p of panes) p.setEngine(null);
      attachEngine(next); // moves open documents over and disposes the previous engine
      engine = next;
      status = null;
      for (const p of panes) p.setEngine(next);
      applyEditorColors();
      void document.fonts.ready.then(() => next.refreshFonts());
    } catch (err) {
      if (seq !== loadSeq) return;
      // The editor in use stays (it still has every file): typing goes on.
      if (engine) setStatus(null);
      const why = await partFailed(`the ${engineName(id)} editor`, err, () => {
        if (seq === loadSeq) void switchEngine(id);
      });
      if (seq !== loadSeq || !why) return;
      if (engine) showToast(`${why} Still using the one you had.`);
      else setStatus(why);
    }
  }

  // Engine selection (Settings → Editor engine).
  // The first engine loads once the settings from the server are in (a moment): the
  // browser's copy may name another engine, and a first visit would download Monaco for
  // nothing. Changes after that switch at once.
  let engineStarted = false;
  void settingsSynced.then(() => {
    engineStarted = true;
    void switchEngine(store.get().settings.editor.engine);
  });
  store.select(
    (s) => s.settings.editor.engine,
    (id) => {
      if (engineStarted) void switchEngine(id);
    },
  );

  store.select((s) => s.settings.editor.tabSize, tabSizeChanged);

  // Settings → editor options and theme.
  store.select(
    (s) => s.settings.editor,
    (s) => {
      engine?.updateSettings(s);
      for (const p of panes) p.settingsChanged();
    },
  );

  /**
   * Publishes the engine's current colours: to the shared minimap, and app-wide (the editor's
   * card and the terminal's "Match editor" theme). While they can't be told, the card keeps
   * the ones it has.
   */
  function applyEditorColors(): void {
    const colors = engine?.editorColors();
    if (!colors) return;
    // The editor's card takes the code's colours, so the tabs and the code are one surface,
    // and the palette of the theme's kind, whatever Light/Dark is (theme.css).
    const root = document.documentElement;
    root.style.setProperty('--editor-bg', colors.background);
    root.style.setProperty('--editor-fg', colors.foreground);
    root.dataset.editorTheme = isDark(colors.background) ? 'dark' : 'light';
    setEditorColors(colors);
    requestAnimationFrame(() => {
      for (const p of panes) p.colorsChanged();
    });
  }

  // Editor font: also used by STDIN and the output. Engines measure character widths, so
  // they re-measure once the browser has actually loaded the chosen font.
  store.select(
    (s) => s.settings.editor.fontFamily,
    (family) => {
      const stack = editorFontFamily(store.get().settings.editor);
      document.documentElement.style.setProperty('--font-code', stack);
      if (!family) {
        engine?.refreshFonts();
        return;
      }
      const load = (style: string): Promise<unknown> => document.fonts.load(`${style} 14px "${cleanFamily(family)}"`);
      void Promise.allSettled([load('normal'), load('bold'), load('italic')]).then(() => {
        if (store.get().settings.editor.fontFamily === family) engine?.refreshFonts();
      });
    },
  );

  // The rest of the page reaches the editor through the bridge (shortcuts run in the active
  // engine; nothing happens while one loads).
  connectEditor({
    contains: (node) => [...panes].some((p) => p.contains(node)),
    goTo: (line, column) => {
      showCurrent();
      current?.view()?.goTo(line, column);
    },
    focus: focusFront,
    runAction: (id) => {
      showCurrent();
      current?.view()?.runAction(id);
    },
  });

  // Languages or overrides changed → refresh each open document's highlighting.
  store.select(
    (s) => [s.languages, s.overrides, s.workspace] as const,
    () => {
      for (const file of store.get().files) {
        if (file.status === 'ready') setDocumentLanguage(file.path, highlightLanguageId(file.path));
      }
    },
    (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2],
  );

  return {
    createPane() {
      let made: CodePane | null = null; // (it draws at once, before there's a pane to compare)
      const pane = createCodePane(() => {
        if (made && made === current) cursorActivity();
      });
      made = pane;
      panes.add(pane);
      if (engine && status === null) pane.setEngine(engine);
      else pane.setStatus(status);
      const { dispose } = pane;
      pane.dispose = () => {
        panes.delete(pane);
        if (current === pane) current = null;
        dispose();
      };
      return pane;
    },
    setCurrent(pane) {
      if (pane === current) return;
      current = pane;
      cursorActivity();
    },
  };
}
