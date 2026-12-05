// The editor area body: the selected editor engine (loaded on demand), notice bar, and
// placeholders. Engine-specific code lives in src/engines/.
import type { EditorEngineId } from '../api/types';
import { type EditorEngine, editorFontFamily, loadEngine } from '../engines/engine';
import { type Tab, activeTab, store } from '../state/appState';
import { publishCursor } from '../state/cursor';
import { attachEngine, getContent, getSession, onDocumentEdit, setDocumentLanguage } from '../state/documents';
import { changeFontSize, setEditorActionHandler, setEditorRoot } from '../state/keybindings';
import { highlightLanguageId } from '../state/languages';
import { EDITOR_ENGINES } from '../state/settingsDefaults';
import { keepMine, overwriteDisk, reloadFromDisk, saveActive } from '../state/tabs';
import { clearChildren, h, isMac } from '../util/dom';
import { logo } from '../util/logo';
import { icon } from '../util/icons';
import { basename } from '../util/paths';
import { MINIMAP_WIDTH, createMinimap } from './minimap';
import { renderWelcome } from './welcome';
import { setEditorColors } from '../state/editorColors';
import { setEditorFocus, setGoTo } from '../state/cursor';

/** Wheel distance (px) per font-size step for Ctrl+wheel / pinch zoom. */
const WHEEL_ZOOM_STEP = 60;

function engineName(id: EditorEngineId): string {
  return EDITOR_ENGINES.find((e) => e.id === id)?.name ?? id;
}

export function mountEditor(parent: HTMLElement): void {
  const notice = h('div', { class: 'notice-bar' });
  notice.hidden = true;
  const host = h('div', { class: 'editor-host' });
  const placeholder = h('div', { class: 'editor-placeholder' });
  const body = h('div', { class: 'editor-body' }, [host, placeholder]);
  parent.append(notice, body);
  setEditorRoot(body);

  // Shared minimap for engines without a built-in one.
  const minimap = createMinimap(() => {
    const tab = activeTab();
    return tab?.status === 'ready' ? (getContent(tab.path) ?? null) : null;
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

  async function switchEngine(id: EditorEngineId): Promise<void> {
    const seq = ++loadSeq;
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
      engineStatus = `Couldn't load the ${engineName(id)} editor: ${err instanceof Error ? err.message : String(err)}`;
    }
    showActive();
  }

  function showActive(): void {
    const tab = activeTab();
    const session = engine && !engineStatus && tab?.status === 'ready' ? getSession(tab.path) : null;
    if (engine && session) {
      host.hidden = false;
      placeholder.hidden = true;
      engine.show(session);
      engine.focus();
      minimap.textChanged(true);
    } else {
      engine?.show(null);
      publishCursor(null);
      host.hidden = true;
      placeholder.hidden = false;
      renderPlaceholder(placeholder, tab, engineStatus);
    }
  }

  // Engine selection (Settings → Editor engine).
  store.select(
    (s) => s.settings.editor.engine,
    (id) => void switchEngine(id),
  );

  // Show the active tab's document when the tab (or its readiness) changes, and refresh
  // the placeholder (startup question, temporary-files note) when the workspace changes.
  store.select(
    (s) => {
      const tab = activeTab();
      const ws = s.workspace;
      return `${s.activePath ?? ''}\u0000${tab?.status ?? ''}\u0000${ws ? `${ws.root}|${ws.temporary}|${ws.prompt}` : ''}`;
    },
    () => showActive(),
  );

  // Settings → editor options and theme.
  store.select(
    (s) => s.settings.editor,
    (s) => {
      engine?.updateSettings(s);
      applyMinimap();
    },
  );

  /** The shared minimap takes the colors of the engine's current color theme. */
  function applyEditorColors(): void {
    if (!engine) return;
    const colors = engine.editorColors();
    host.style.setProperty('--editor-bg', colors.background);
    host.style.setProperty('--editor-fg', colors.foreground);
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
      const load = (style: string): Promise<unknown> => document.fonts.load(`${style} 14px "${family.replace(/["\\]/g, '')}"`);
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
    minimap.setTabSize(settings.tabSize);
    minimap.setEngine(shared ? engine : null);
  }

  // Editor shortcuts from the keybinding dispatcher run in the active engine.
  setEditorActionHandler((id) => {
    if (engine && !engineStatus) engine.runAction(id);
  });
  setGoTo((line, column) => {
    if (engine && !engineStatus) engine.goTo(line, column);
  });
  setEditorFocus(() => {
    if (engine && !engineStatus) engine.focus();
  });

  // Ctrl+wheel (and trackpad pinch, which arrives as Ctrl+wheel) changes the font size.
  let wheelAccum = 0;
  let wheelReset: ReturnType<typeof setTimeout> | undefined;
  body.addEventListener(
    'wheel',
    (e) => {
      if (!e.ctrlKey && !(isMac() && e.metaKey)) return;
      e.preventDefault(); // no page zoom
      e.stopPropagation(); // no engine scrolling
      wheelAccum += e.deltaMode === WheelEvent.DOM_DELTA_LINE ? e.deltaY * 33 : e.deltaY;
      clearTimeout(wheelReset);
      wheelReset = setTimeout(() => (wheelAccum = 0), 300);
      while (Math.abs(wheelAccum) >= WHEEL_ZOOM_STEP) {
        const up = wheelAccum < 0;
        changeFontSize(up ? 1 : -1);
        wheelAccum += up ? WHEEL_ZOOM_STEP : -WHEEL_ZOOM_STEP;
      }
    },
    { passive: false, capture: true },
  );

  // Languages or overrides changed → refresh each open document's highlighting.
  store.select(
    (s) => [s.languages, s.overrides, s.workspace] as const,
    () => {
      for (const tab of store.get().tabs) {
        if (tab.status === 'ready') setDocumentLanguage(tab.path, highlightLanguageId(tab.path));
      }
    },
    (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2],
  );

  // Notice bar for conflicts / external changes / deletion of the active file.
  store.select(
    (s) => {
      const tab = activeTab();
      return tab ? `${tab.path}|${tab.notice ?? ''}|${tab.deletedOnDisk}|${s.activePath}` : '';
    },
    () => renderNotice(notice, activeTab()),
  );
}

function renderNotice(el: HTMLElement, tab: Tab | undefined): void {
  clearChildren(el);
  if (!tab || tab.status !== 'ready') {
    el.hidden = true;
    return;
  }
  const button = (label: string, action: () => void, primary = false): HTMLButtonElement =>
    h('button', { class: `btn btn-small${primary ? ' btn-primary' : ''}`, text: label, on: { click: action } });

  let message: string;
  let actions: HTMLButtonElement[];
  if (tab.notice === 'conflict') {
    message = 'File changed on disk since it was opened. Saving would overwrite those changes.';
    actions = [button('Overwrite', () => overwriteDisk(tab.path), true), button('Load from disk', () => void reloadFromDisk(tab.path))];
  } else if (tab.notice === 'external') {
    message = 'File changed on disk, and you have unsaved changes.';
    actions = [button('Keep mine', () => void keepMine(tab.path), true), button('Load from disk', () => void reloadFromDisk(tab.path))];
  } else if (tab.deletedOnDisk) {
    message = 'File was deleted on disk. Save to recreate it.';
    actions = [button('Save', saveActive, true)];
  } else {
    el.hidden = true;
    return;
  }
  el.append(icon('warning', 14), h('span', { class: 'notice-text', text: message }), h('div', { class: 'notice-actions' }, actions));
  el.hidden = false;
}

function renderPlaceholder(el: HTMLElement, tab: Tab | undefined, engineStatus: string | null): void {
  clearChildren(el);
  const ws = store.get().workspace;
  if (!tab && ws?.prompt) {
    renderWelcome(el, ws);
    return;
  }
  if (!tab) {
    const mod = isMac() ? '⌘' : 'Ctrl';
    el.append(
      h('div', { class: 'empty-state' }, [
        logo('hero'),
        h('p', { text: 'Open a file from the Explorer, or press + to create one.' }),
        ws?.temporary
          ? h('p', { class: 'empty-temporary' }, [
              icon('warning', 14),
              h('span', { text: 'Temporary files are deleted when milli stops. ' }),
              h('button', { class: 'link-btn', text: 'Save to a folder…', on: { click: () => store.set({ modal: 'saveTemporary' }) } }),
            ])
          : null,
        h('dl', { class: 'shortcuts' }, [
          h('dt', { text: 'Run' }),
          h('dd', {}, [h('kbd', { text: `${mod}+Enter` })]),
          h('dt', { text: 'Save' }),
          h('dd', {}, [h('kbd', { text: `${mod}+S` })]),
          h('dt', { text: 'Find' }),
          h('dd', {}, [h('kbd', { text: `${mod}+F` })]),
        ]),
      ]),
    );
    return;
  }
  if (tab.status === 'loading') {
    el.append(h('div', { class: 'placeholder-message muted', text: `Loading ${basename(tab.path)}…` }));
    return;
  }
  if (tab.status === 'ready') {
    el.append(h('div', { class: 'placeholder-message muted', text: engineStatus ?? '' }));
    return;
  }
  el.append(
    h('div', { class: 'placeholder-message' }, [
      h('strong', { text: basename(tab.path) }),
      h('p', { text: tab.message }),
    ]),
  );
}
