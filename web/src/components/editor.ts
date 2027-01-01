// The editor area body: the selected editor engine (loaded on demand), notice bar, and
// placeholders. Engine-specific code lives in src/engines/.
import type { EditorEngineId } from '../api/types';
import { cleanFamily, type EditorEngine, editorFontFamily } from '../engines/engine';
import { loadEngine } from '../engines/load';
import { activeFile, type CodeFile, showToast, store } from '../state/appState';
import { keepMine, overwriteDisk, reloadFromDisk, saveActive } from '../state/codeFiles';
import { publishCursor } from '../state/cursor';
import { attachEngine, getContent, getSession, onDocumentEdit, setDocumentLanguage, tabSizeChanged } from '../state/documents';
import { connectEditor } from '../state/editorBridge';
import { setEditorColors } from '../state/editorColors';
import { changeFontSize } from '../state/keybindings';
import { highlightLanguageId } from '../state/languages';
import { partFailed } from '../state/pageVersion';
import { settingsSynced } from '../state/settings';
import { engineName } from '../state/settingsDefaults';
import { isDark } from '../util/color';
import { clearChildren, h } from '../util/dom';
import { icon } from '../util/icons';
import { basename } from '../util/paths';
import { onWheelZoom } from '../util/wheelZoom';
import { createMinimap, MINIMAP_WIDTH } from './minimap';
import { renderStart } from './start';
import { renderWelcome } from './welcome';

export function mountEditor(parent: HTMLElement): void {
  const notice = h('div', { class: 'notice-bar' });
  notice.hidden = true;
  const host = h('div', { class: 'editor-host' });
  const placeholder = h('div', { class: 'editor-placeholder' });
  const body = h('div', { class: 'editor-body' }, [host, placeholder]);
  parent.append(notice, body);

  // Shared minimap for engines without a built-in one.
  const minimap = createMinimap(() => {
    const file = activeFile();
    return file?.status === 'ready' ? (getContent(file.path) ?? null) : null;
  });
  host.append(minimap.element);
  onDocumentEdit((path) => {
    if (path === store.get().activePath) minimap.textChanged();
  });

  let engine: EditorEngine | null = null;

  // Cursor position for the status bar, at most once per frame.
  let cursorFrame = 0;
  function cursorActivity(): void {
    if (cursorFrame) return;
    cursorFrame = requestAnimationFrame(() => {
      cursorFrame = 0;
      publishCursor(engine && !engineStatus ? engine.cursorPosition() : null);
    });
  }
  let mount: HTMLElement | null = null;
  /** Shown instead of the editor while an engine loads or after it failed to load. */
  let engineStatus: string | null = null;
  let loadSeq = 0;
  /** The colours couldn't be read yet (nothing shown): read again when a file is shown. */
  let colorsPending = false;
  /** Engines whose chosen colour theme has been applied: until then their colours are their built-in theme's. */
  const themed = new WeakSet<EditorEngine>();

  async function switchEngine(id: EditorEngineId): Promise<void> {
    const seq = ++loadSeq;
    // Where the shown file is (the new engine starts it at the top otherwise).
    const shownPath = engine && !engineStatus ? store.get().activePath : null;
    const cursor = shownPath ? engine?.cursorPosition() : null;
    const top = shownPath ? engine?.scrollMetrics()?.top : undefined;
    const previous = engine;
    engineStatus = `Loading the ${engineName(id)} editor…`;
    showActive();
    try {
      const factory = await loadEngine(id);
      if (seq !== loadSeq) return; // a newer switch won
      const nextMount = h('div', { class: 'engine-mount' });
      host.append(nextMount);
      const next = factory({
        host: nextMount,
        settings: store.get().settings.editor,
        onCursorActivity: cursorActivity,
        onThemeApplied: () => {
          themed.add(next);
          if (engine === next) applyEditorColors();
        },
      });
      attachEngine(next); // moves open documents over and disposes the previous engine
      mount?.remove();
      mount = nextMount;
      engine = next;
      engineStatus = null;
      applyMinimap();
      applyEditorColors();
      void document.fonts.ready.then(() => next.refreshFonts());
    } catch (err) {
      if (seq !== loadSeq) return;
      // The editor in use stays (it still has every file): typing goes on.
      if (previous) engineStatus = null;
      const why = await partFailed(`the ${engineName(id)} editor`, err, () => {
        if (seq === loadSeq) void switchEngine(id);
      });
      if (seq !== loadSeq) return;
      if (previous && why) showToast(`${why} Still using the one you had.`);
      else if (!previous) engineStatus = why || engineStatus;
    }
    showActive();
    if (engine !== previous && cursor && shownPath === store.get().activePath && !host.hidden) {
      engine?.goTo(cursor.line, cursor.column);
      if (top !== undefined) engine?.scrollTo(top);
    }
  }

  function showActive(): void {
    const file = activeFile();
    const session = engine && !engineStatus && file?.status === 'ready' ? getSession(file.path) : null;
    if (engine && session) {
      host.hidden = false;
      placeholder.hidden = true;
      engine.show(session);
      if (colorsPending) applyEditorColors();
      // Not while the open files are looked through with the arrow keys (arrowKeys).
      if (!document.activeElement?.matches('.tab:focus-visible')) engine.focus();
      minimap.textChanged(true);
    } else {
      engine?.show(null);
      publishCursor(null);
      host.hidden = true;
      placeholder.hidden = false;
      renderPlaceholder(placeholder, file, engineStatus);
    }
  }

  // The Start screen lists the languages, which arrive after the page.
  store.select(
    (s) => s.languages,
    () => {
      if (!activeFile() && !placeholder.hidden) renderPlaceholder(placeholder, undefined, engineStatus);
    },
  );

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

  // Show the active tab's document when the tab (or its readiness) changes, and refresh
  // the placeholder (startup question, temporary-files note) when the workspace changes.
  store.select(
    (s) => {
      const file = activeFile();
      const ws = s.workspace;
      return `${s.activePath ?? ''}\u0000${file?.status ?? ''}\u0000${ws ? `${ws.root}|${ws.temporary}|${ws.prompt}` : ''}`;
    },
    () => showActive(),
  );

  store.select((s) => s.settings.editor.tabSize, tabSizeChanged);
  store.select(
    (s) => activeFile()?.indentation.size ?? s.settings.editor.tabSize,
    (size) => minimap.setTabSize(size),
  );

  // Settings → editor options and theme.
  store.select(
    (s) => s.settings.editor,
    (s) => {
      engine?.updateSettings(s);
      applyMinimap();
    },
  );

  /**
   * Publishes the engine's current colours: to the shared minimap, and app-wide (the editor's
   * card and the terminal's "Match editor" theme).
   */
  function applyEditorColors(): void {
    if (!engine) return;
    // Not before its chosen theme is applied (until then the card keeps the colours it has).
    if (!themed.has(engine)) {
      colorsPending = true;
      return;
    }
    const colors = engine.editorColors();
    // Ace has no background before its theme is applied: a transparent one would give the card
    // and the terminal the wrong colours.
    colorsPending = /^transparent$|^rgba\(.*,\s*0\)$/.test(colors.background.trim());
    if (colorsPending) return;
    // The editor's card takes the code's colours, so the tabs and the code are one surface,
    // and the palette of the theme's kind, whatever Light/Dark is (theme.css).
    const root = document.documentElement;
    root.style.setProperty('--editor-bg', colors.background);
    root.style.setProperty('--editor-fg', colors.foreground);
    root.dataset.editorTheme = isDark(colors.background) ? 'dark' : 'light';
    setEditorColors(colors);
    requestAnimationFrame(() => minimap.themeChanged());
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

  /** Shows the shared minimap when enabled and the engine has no built-in one. */
  function applyMinimap(): void {
    const settings = store.get().settings.editor;
    const shared = !!engine && !engine.nativeMinimap && settings.minimap;
    minimap.element.hidden = !shared;
    if (mount) mount.style.right = shared ? `${MINIMAP_WIDTH}px` : '';
    minimap.setEngine(shared ? engine : null);
  }

  // The rest of the page reaches the editor through the bridge (shortcuts run in the active
  // engine; nothing happens while one loads).
  const ready = (): EditorEngine | null => (engineStatus ? null : engine);
  connectEditor({
    root: body,
    goTo: (line, column) => ready()?.goTo(line, column),
    focus: () => ready()?.focus(),
    runAction: (id) => void ready()?.runAction(id),
  });

  // Ctrl+wheel (and trackpad pinch) changes the editor's font size; the terminal has its own.
  onWheelZoom(body, changeFontSize);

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

  // Notice bar for conflicts / external changes / deletion of the active file.
  store.select(
    () => {
      const file = activeFile();
      return file ? `${file.path}|${file.notice ?? ''}|${file.deletedOnDisk}|${file.dirty}` : '';
    },
    () => renderNotice(notice, activeFile()),
  );
}

function renderNotice(el: HTMLElement, file: CodeFile | undefined): void {
  clearChildren(el);
  if (file?.status !== 'ready') {
    el.hidden = true;
    return;
  }
  const button = (label: string, action: () => void, primary = false): HTMLButtonElement =>
    h('button', { class: `btn btn-small${primary ? ' btn-primary' : ''}`, text: label, on: { click: action } });

  let message: string;
  let actions: HTMLButtonElement[];
  if (file.notice === 'conflict') {
    message = 'File changed on disk since it was opened. Saving would overwrite those changes.';
    actions = [button('Overwrite', () => overwriteDisk(file.path), true), button('Load from disk', () => void reloadFromDisk(file.path))];
  } else if (file.notice === 'external') {
    message = 'File changed on disk, and you have unsaved changes.';
    actions = [button('Keep mine', () => void keepMine(file.path), true), button('Load from disk', () => void reloadFromDisk(file.path))];
  } else if (file.notice === 'readonly' && file.dirty) {
    message = "This file is read-only, so your changes aren't saved.";
    actions = [];
  } else if (file.deletedOnDisk) {
    message = 'File was deleted on disk. Save to recreate it.';
    actions = [button('Save', saveActive, true)];
  } else {
    el.hidden = true;
    return;
  }
  el.dataset.kind = file.notice ?? 'deleted'; // what it's about, apart from its wording
  el.append(icon('warning'), h('span', { class: 'notice-text', text: message }), h('div', { class: 'notice-actions' }, actions));
  el.hidden = false;
}

function renderPlaceholder(el: HTMLElement, file: CodeFile | undefined, engineStatus: string | null): void {
  clearChildren(el);
  const ws = store.get().workspace;
  if (!file && ws?.prompt) {
    renderWelcome(el, ws);
    return;
  }
  if (!file) {
    renderStart(el);
    return;
  }
  if (file.status === 'loading') {
    el.append(h('div', { class: 'placeholder-message muted', text: `Loading ${basename(file.path)}…` }));
    return;
  }
  if (file.status === 'ready') {
    el.append(h('div', { class: 'placeholder-message muted', text: engineStatus ?? '' }));
    return;
  }
  el.append(h('div', { class: 'placeholder-message' }, [h('strong', { text: basename(file.path) }), h('p', { text: file.message })]));
}
