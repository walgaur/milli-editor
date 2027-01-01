// The drawing board. Excalidraw loads the first time it shows (board/view.ts). The board is kept
// in the open folder, so with the temporary files it offers to open one.
import type { BoardView } from '../board/view';
import { showToast, store } from '../state/appState';
import { setBoardSaver } from '../state/board';
import { hideTab } from '../state/dock';
import { withShortcut } from '../state/keybindings';
import { partFailed } from '../state/pageVersion';
import { h } from '../util/dom';
import { icon } from '../util/icons';
import type { PartView } from './part';

export function createBoard(): PartView {
  const canvas = h('div', { class: 'board-canvas' });
  const hide = h('button', { class: 'icon-btn', attrs: { type: 'button' }, on: { click: () => hideTab(':board') } }, [icon('close')]);
  const openFolder = h(
    'button',
    { class: 'btn board-open-folder', attrs: { type: 'button' }, on: { click: () => store.set({ modal: 'openFolder' }) } },
    [icon('folder'), h('span', { text: 'Open a folder' })],
  );
  const empty = h('div', { class: 'board-empty' }, [h('div', { class: 'board-empty-icon' }, [icon('board', 30)]), openFolder]);
  // The file changed outside Milli under a drawing that isn't saved: which one stays. Over the
  // board, so the drawing doesn't move (under a pen, say) when it comes.
  const pick = (label: string, choose: (v: BoardView) => Promise<void>, primary = false): HTMLButtonElement =>
    h('button', {
      class: `btn btn-small${primary ? ' btn-primary' : ''}`,
      text: label,
      attrs: { type: 'button' },
      on: { click: () => view && void choose(view).then(focus) },
    });
  const notice = h('div', { class: 'notice-bar board-notice', attrs: { role: 'status' } }, [
    icon('warning'),
    h('span', {
      class: 'notice-text',
      text: "The board changed on disk (a git pull, or an edit outside Milli). Your drawing isn't saved yet.",
    }),
    h('div', { class: 'notice-actions' }, [pick('Keep Mine', (v) => v.keepMine(), true), pick('Load from Disk', (v) => v.loadFromDisk())]),
  ]);
  notice.hidden = true;
  const board = h('section', { class: 'board', attrs: { 'aria-label': 'Board' } }, [canvas, empty, notice]);
  store.select(
    (s) => s.settings.keybindings,
    () => {
      const label = withShortcut('Hide the board', 'toggleBoard');
      hide.title = label;
      hide.setAttribute('aria-label', label);
    },
  );

  // ---------------------------------------------------------------- the view

  let view: BoardView | null = null;
  let visible = false;
  let conflict = false;
  let loading: Promise<BoardView | null> | null = null;

  function loadView(): Promise<BoardView | null> {
    loading ??= import('../board/view')
      .then((m) => {
        view = m.createBoardView(canvas, {
          defaultTheme: () => (store.get().settings.editor.theme === 'dark' ? 'dark' : 'light'),
          onConflict: (on) => {
            conflict = on;
            place();
            if (on && !visible)
              showToast("The board's last change isn't saved: its file changed on disk. Open the board to pick which one stays.");
          },
        });
        setBoardSaver(view);
        return view;
      })
      .catch((err: unknown) => {
        loading = null;
        void partFailed('the board', err, () => {
          if (visible) focus();
        }).then((why) => why && showToast(why));
        return null;
      });
    return loading;
  }

  function hasFolder(): boolean {
    const ws = store.get().workspace;
    return !!ws && !ws.temporary;
  }

  /** Reads the folder's board into the view (loading Excalidraw the first time). */
  async function show(): Promise<void> {
    if (!hasFolder()) return;
    const v = await loadView();
    await v?.load();
  }

  function focus(): void {
    if (!visible) return;
    if (!hasFolder()) {
      openFolder.focus();
      return;
    }
    void show().then(() => requestAnimationFrame(() => view?.focus()));
  }

  /** The drawing, or the offer to open a folder for one. */
  function place(): void {
    const folder = hasFolder();
    canvas.hidden = !folder;
    empty.hidden = folder;
    notice.hidden = !conflict || !folder;
  }
  place();
  // Another folder (or the temporary files): its board, or the offer to open one.
  store.select(
    (s) => (s.workspace ? `${s.workspace.temporary}:${s.workspace.root}` : ''),
    (_ws, was) => {
      place();
      if (was !== undefined && visible) void show();
    },
  );

  return {
    el: board,
    buttons: h('div', { class: 'part-buttons' }, [hide]),
    focus,
    shown(on) {
      visible = on;
      if (on) void show();
      else void view?.flush();
    },
    moved: () => view?.remeasure(), // Excalidraw measures where its canvas is
  };
}
