// One pane of code: an editor view showing a file, or what's shown in its place (the Start
// screen, a file that loads or can't be opened), the notice bar above it and the minimap.
// What exists once for all panes (the engine, its colours and settings) is in codeEditor.ts;
// which tab is in front is the dock's business (dock/view.ts).
import type { TabKey } from '../dock/layout';
import { fileOf } from '../dock/moves';
import type { EditorEngine, EditorView } from '../engines/engine';
import { type CodeFile, fileById, store } from '../state/appState';
import { keepMine, overwriteDisk, reloadFromDisk, saveFile } from '../state/codeFiles';
import type { CursorPosition } from '../state/cursor';
import { getContent, getPlace, onDocumentEdit } from '../state/documents';
import { changeFontSize } from '../state/fontSize';
import { clearChildren, h } from '../util/dom';
import { icon } from '../util/icons';
import { basename } from '../util/paths';
import { onWheelZoom } from '../util/wheelZoom';
import { createMinimap, MINIMAP_WIDTH } from './minimap';
import { renderStart } from './start';
import { renderWelcome } from './welcome';

export interface CodePane {
  el: HTMLElement;
  /** Shows a file's tab (null = the Start screen). */
  show(tab: TabKey | null): void;
  /** Shows nothing for now: another pane is about to show what's here (a place is in one view at a time). */
  letGo(): void;
  /** Puts the keyboard in the code, or in what's in its place. */
  focus(): void;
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
  dispose(): void;
}

/** `onCursorActivity`: the cursor may have moved, or there's none now. Cheap. */
export function createCodePane(onCursorActivity: () => void): CodePane {
  const notice = h('div', { class: 'notice-bar' });
  notice.hidden = true;
  const host = h('div', { class: 'editor-host' });
  const placeholder = h('div', { class: 'editor-placeholder', attrs: { tabindex: '-1' } });
  const body = h('div', { class: 'editor-body' }, [host, placeholder]);
  const el = h('div', { class: 'code-pane' }, [notice, body]);

  let tab: TabKey | null = null;
  const file = (): CodeFile | undefined => (tab ? fileById(fileOf(tab)) : undefined);

  let engine: EditorEngine | null = null;
  let view: EditorView | null = null;
  let mount: HTMLElement | null = null;
  let status: string | null = null;
  /**
   * Where the file shown was in the engine before: the next one starts it at the top. The scroll
   * is a part of the whole height, since each engine's lines are a little taller or shorter.
   */
  let left: { tab: TabKey; cursor: CursorPosition; scrolled: number } | null = null;

  // Shared minimap for engines without a built-in one.
  const minimap = createMinimap(() => {
    const shown = file();
    return shown?.status === 'ready' ? (getContent(shown.path) ?? null) : null;
  });
  host.append(minimap.element);
  const ends: (() => void)[] = [
    onDocumentEdit((path) => {
      if (path === file()?.path) minimap.textChanged();
    }),
  ];

  const focus = (): void => {
    if (view && !host.hidden) view.focus();
    else placeholder.focus({ preventScroll: true });
  };

  /** Shows the file in front, or what's in its place. The keyboard stays here if it was. */
  function show(): void {
    const shown = file();
    const had = body.contains(document.activeElement);
    const place = tab && view && status === null && shown?.status === 'ready' ? getPlace(shown.path, tab) : null;
    host.hidden = !place;
    placeholder.hidden = !!place;
    view?.show(place);
    if (!view || !place) {
      onCursorActivity();
      renderPlaceholder(placeholder, shown, status);
      if (had) focus();
      return;
    }
    if (had) focus();
    minimap.textChanged(true);
  }

  /** Shows the shared minimap when enabled and the engine has no built-in one. */
  function applyMinimap(): void {
    const shared = !!engine && !engine.nativeMinimap && store.get().settings.editor.minimap;
    minimap.element.hidden = !shared;
    if (mount) mount.style.right = shared ? `${MINIMAP_WIDTH}px` : '';
    minimap.setView(shared ? view : null);
  }

  ends.push(
    // The Start screen lists the languages, which arrive after the page, and a few shortcuts.
    store.select(
      (s) => [s.languages, s.settings.keybindings] as const,
      () => {
        if (!file() && !placeholder.hidden) renderPlaceholder(placeholder, undefined, status);
      },
      (a, b) => a.every((v, i) => v === b[i]),
    ),
    // The file's name or its readiness changed; and the placeholder is refreshed (startup
    // question, temporary-files note) when the workspace changes.
    store.select(
      (s) => {
        const shown = file();
        const ws = s.workspace;
        return `${shown?.path ?? ''}\u0000${shown?.status ?? ''}\u0000${ws ? `${ws.root}|${ws.temporary}|${ws.prompt}` : ''}`;
      },
      () => show(),
    ),
    store.select(
      (s) => file()?.indentation.size ?? s.settings.editor.tabSize,
      (size) => minimap.setTabSize(size),
    ),
    // Notice bar for conflicts / external changes / deletion of the file.
    store.select(
      () => {
        const shown = file();
        return shown ? `${shown.path}|${shown.notice ?? ''}|${shown.deletedOnDisk}|${shown.dirty}` : '';
      },
      () => renderNotice(notice, file()),
    ),
  );

  // Ctrl+wheel (and trackpad pinch) changes the editor's font size; the terminal has its own.
  onWheelZoom(body, changeFontSize);

  return {
    el,
    show(next) {
      if (next === tab) return;
      tab = next;
      show();
      renderNotice(notice, file());
      minimap.setTabSize(file()?.indentation.size ?? store.get().settings.editor.tabSize);
    },
    letGo: () => view?.show(null),
    focus,
    view: () => (status === null ? view : null),
    contains: (node) => body.contains(node),
    setStatus(next) {
      if (view && status === null && next !== null) {
        const cursor = view.cursorPosition();
        const scroll = view.scrollMetrics();
        left = cursor && scroll && tab ? { tab, cursor, scrolled: scroll.top / scroll.height } : null;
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
      if (left && left.tab === tab && !host.hidden) {
        view.goTo(left.cursor.line, left.cursor.column);
        view.scrollTo(left.scrolled * (view.scrollMetrics()?.height ?? 0));
      }
      left = null;
    },
    settingsChanged: applyMinimap,
    colorsChanged: () => minimap.themeChanged(),
    dispose() {
      for (const end of ends) end();
      minimap.setView(null);
      view?.dispose();
      view = null;
      el.remove();
    },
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
