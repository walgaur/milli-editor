// The drawing board's drop-down (Alt+Shift+B): it slides down from under the top bar and
// covers everything below it. Excalidraw loads the first time it shows (board/view.ts). The
// board is kept in the open folder, so with the temporary files it offers to open one.
import type { BoardView } from '../board/view';
import { showToast, store } from '../state/appState';
import { boardStore, hideBoard, hideBoardForTerminal, setBoardRoot, setBoardSaver } from '../state/board';
import { focusEditor } from '../state/editorBridge';
import { withShortcut } from '../state/keybindings';
import { partFailed } from '../state/pageVersion';
import { h } from '../util/dom';
import { icon } from '../util/icons';

export function mountBoard(app: HTMLElement): void {
  const canvas = h('div', { class: 'board-canvas' });
  const hideBtn = h('button', { class: 'icon-btn board-empty-hide', attrs: { type: 'button' }, on: { click: () => hide() } }, [
    icon('chevronUp', 16),
  ]);
  const openFolder = h(
    'button',
    { class: 'btn board-open-folder', attrs: { type: 'button' }, on: { click: () => store.set({ modal: 'openFolder' }) } },
    [icon('folder', 16), h('span', { text: 'Open a folder' })],
  );
  const empty = h('div', { class: 'board-empty' }, [hideBtn, h('div', { class: 'board-empty-icon' }, [icon('board', 24)]), openFolder]);
  const board = h('section', { class: 'board', attrs: { 'aria-label': 'Board' } }, [canvas, empty]);
  const layer = h('div', { class: 'board-layer' }, [board]);
  app.append(layer);
  setBoardRoot(board);
  hideBoardForTerminal();

  // It starts below the top bar, however tall that is.
  const topbar = app.querySelector<HTMLElement>('.topbar');
  if (topbar) {
    new ResizeObserver(() => layer.style.setProperty('--board-top', `${topbar.offsetHeight}px`)).observe(topbar);
  }
  store.select(
    (s) => s.settings.keybindings,
    () => {
      const label = withShortcut('Hide the board', 'toggleBoard');
      hideBtn.title = label;
      hideBtn.setAttribute('aria-label', label);
    },
  );

  // ---------------------------------------------------------------- the view

  let view: BoardView | null = null;
  let loading: Promise<BoardView | null> | null = null;

  function loadView(): Promise<BoardView | null> {
    loading ??= import('../board/view')
      .then((m) => {
        view = m.createBoardView(canvas, {
          defaultTheme: () => (store.get().settings.editor.theme === 'dark' ? 'dark' : 'light'),
          hide,
        });
        setBoardSaver(view);
        return view;
      })
      .catch((err: unknown) => {
        loading = null;
        void partFailed('the board', err, () => {
          if (boardStore.get().layout.open) focus();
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
    if (!boardStore.get().layout.open) return;
    if (!hasFolder()) {
      openFolder.focus();
      return;
    }
    void show().then(() => requestAnimationFrame(() => view?.focus()));
  }

  function hide(): void {
    hideBoard();
  }

  // ---------------------------------------------------------------- placement

  function place(): void {
    const folder = hasFolder();
    layer.classList.toggle('open', boardStore.get().layout.open);
    canvas.hidden = !folder;
    empty.hidden = folder;
  }

  boardStore.select(
    (s) => s.layout.open,
    (open, was) => {
      place();
      if (open) void show();
      if (was && !open) {
        void view?.flush();
        if (board.contains(document.activeElement)) focusEditor();
      }
    },
  );
  boardStore.select(
    (s) => s.focusRequest,
    (n) => {
      if (n > 0) focus();
    },
  );
  // Another folder (or the temporary files): its board, or the offer to open one.
  store.select(
    (s) => (s.workspace ? `${s.workspace.temporary}:${s.workspace.root}` : ''),
    (_ws, was) => {
      place();
      if (was !== undefined && boardStore.get().layout.open) void show();
    },
  );
  // Excalidraw measures where its canvas is: again once the board has slid in.
  board.addEventListener('transitionend', (e) => {
    if (e.target === board) view?.remeasure();
  });
}
