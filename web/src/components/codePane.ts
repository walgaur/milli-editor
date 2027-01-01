// One pane of code: an editor view showing a file, or what's shown in its place (the Start
// screen, a file that loads or can't be opened), the notice bar above it and the minimap.
// What exists once for all panes (the engine, its colours and settings) is in codeEditor.ts.
import type { EditorEngine, EditorView } from '../engines/engine';
import { type CodeFile, store } from '../state/appState';
import { keepMine, overwriteDisk, reloadFromDisk, saveFile } from '../state/codeFiles';
import type { CursorPosition } from '../state/cursor';
import { getContent, getPlace, onDocumentEdit } from '../state/documents';
import { changeFontSize } from '../state/keybindings';
import { clearChildren, h } from '../util/dom';
import { icon } from '../util/icons';
import { basename } from '../util/paths';
import { onWheelZoom } from '../util/wheelZoom';
import { createMinimap, MINIMAP_WIDTH } from './minimap';
import { renderStart } from './start';
import { renderWelcome } from './welcome';

export interface CodePane {
  /** The view, while it can be used (null while an engine loads). */
  view(): EditorView | null;
  contains(node: Node): boolean;
  /** An engine is loading, or couldn't be loaded: says so in place of the code (null = the code again). */
  setStatus(status: string | null): void;
  /** Makes the pane's view in this engine. The one before is let go first (null), before its engine is. */
  setEngine(engine: EditorEngine | null): void;
  /** The editor's settings changed. */
  settingsChanged(): void;
  colorsChanged(): void;
}

interface CodePaneOptions {
  parent: HTMLElement;
  /** The file in front in this pane. */
  file(): CodeFile | undefined;
  /** The cursor may have moved, or there's none now. Cheap. */
  onCursorActivity(): void;
}

export function createCodePane({ parent, file, onCursorActivity }: CodePaneOptions): CodePane {
  const notice = h('div', { class: 'notice-bar' });
  notice.hidden = true;
  const host = h('div', { class: 'editor-host' });
  const placeholder = h('div', { class: 'editor-placeholder' });
  const body = h('div', { class: 'editor-body' }, [host, placeholder]);
  parent.append(notice, body);

  let engine: EditorEngine | null = null;
  let view: EditorView | null = null;
  let mount: HTMLElement | null = null;
  let status: string | null = null;
  /**
   * Where the file shown was in the engine before: the next one starts it at the top. The scroll
   * is a part of the whole height, since each engine's lines are a little taller or shorter.
   */
  let left: { id: string; cursor: CursorPosition; scrolled: number } | null = null;

  // Shared minimap for engines without a built-in one.
  const minimap = createMinimap(() => {
    const shown = file();
    return shown?.status === 'ready' ? (getContent(shown.path) ?? null) : null;
  });
  host.append(minimap.element);
  onDocumentEdit((path) => {
    if (path === file()?.path) minimap.textChanged();
  });

  /** Shows the file in front, or what's in its place. */
  function show(): void {
    const shown = file();
    // A file's tab is the file's id, as long as it has one tab.
    const place = view && status === null && shown?.status === 'ready' ? getPlace(shown.path, shown.id) : null;
    host.hidden = !place;
    placeholder.hidden = !!place;
    view?.show(place);
    if (!view || !place) {
      onCursorActivity();
      renderPlaceholder(placeholder, shown, status);
      return;
    }
    // Not while the open files are looked through with the arrow keys (arrowKeys).
    if (!document.activeElement?.matches('.tab:focus-visible')) view.focus();
    minimap.textChanged(true);
  }

  /** Shows the shared minimap when enabled and the engine has no built-in one. */
  function applyMinimap(): void {
    const shared = !!engine && !engine.nativeMinimap && store.get().settings.editor.minimap;
    minimap.element.hidden = !shared;
    if (mount) mount.style.right = shared ? `${MINIMAP_WIDTH}px` : '';
    minimap.setView(shared ? view : null);
  }

  // The Start screen lists the languages, which arrive after the page.
  store.select(
    (s) => s.languages,
    () => {
      if (!file() && !placeholder.hidden) renderPlaceholder(placeholder, undefined, status);
    },
  );

  // The file in front, or its readiness, changed; and the placeholder is refreshed (startup
  // question, temporary-files note) when the workspace changes.
  store.select(
    (s) => {
      const shown = file();
      const ws = s.workspace;
      return `${shown?.path ?? ''}\u0000${shown?.status ?? ''}\u0000${ws ? `${ws.root}|${ws.temporary}|${ws.prompt}` : ''}`;
    },
    () => show(),
  );

  store.select(
    (s) => file()?.indentation.size ?? s.settings.editor.tabSize,
    (size) => minimap.setTabSize(size),
  );

  // Ctrl+wheel (and trackpad pinch) changes the editor's font size; the terminal has its own.
  onWheelZoom(body, changeFontSize);

  // Notice bar for conflicts / external changes / deletion of the file.
  store.select(
    () => {
      const shown = file();
      return shown ? `${shown.path}|${shown.notice ?? ''}|${shown.deletedOnDisk}|${shown.dirty}` : '';
    },
    () => renderNotice(notice, file()),
  );

  return {
    view: () => (status === null ? view : null),
    contains: (node) => body.contains(node),
    setStatus(next) {
      if (view && status === null && next !== null) {
        const cursor = view.cursorPosition();
        const scroll = view.scrollMetrics();
        const id = file()?.id;
        left = cursor && scroll && id ? { id, cursor, scrolled: scroll.top / scroll.height } : null;
      }
      status = next;
      show();
    },
    setEngine(next) {
      minimap.setView(null);
      view?.dispose();
      mount?.remove();
      engine = next;
      view = mount = null;
      if (!next) return;
      mount = h('div', { class: 'engine-mount' });
      host.append(mount);
      view = next.createView(mount, onCursorActivity);
      applyMinimap();
      status = null;
      show();
      if (left && left.id === file()?.id && !host.hidden) {
        view.goTo(left.cursor.line, left.cursor.column);
        view.scrollTo(left.scrolled * (view.scrollMetrics()?.height ?? 0));
      }
      left = null;
    },
    settingsChanged: applyMinimap,
    colorsChanged: () => minimap.themeChanged(),
  };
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
    actions = [button('Save', () => void saveFile(file.path), true)];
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
