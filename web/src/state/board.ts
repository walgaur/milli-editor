// The drawing board: an Excalidraw drop-down below the top bar (Alt+Shift+B). Its drawing
// is the open folder's .milli/board.excalidraw (saved by the board itself, board/view.ts);
// this keeps whether it shows, saved to state.toml like the terminal's layout.
// One drop-down at a time: the board and the terminal's drop-down replace each other (a
// terminal docked below the editor stays).
import * as api from '../api/client';
import type { BoardLayout } from '../api/types';
import { debounce } from '../util/debounce';
import { store } from './appState';
import { Store } from './store';
import { hideTerminal, terminalStore } from './terminal';

interface BoardState {
  layout: BoardLayout;
  /** Bumped to ask the board to take focus. */
  focusRequest: number;
}

const DEFAULT_BOARD: BoardLayout = { open: false };

export const boardStore = new Store<BoardState>({ layout: DEFAULT_BOARD, focusRequest: 0 });

const persist = debounce(() => {
  api.patchState({ board: boardStore.get().layout }).catch(() => {
    // Layout is cosmetic; a failed save is not worth interrupting the user.
  });
}, 400);

/** Sends a pending layout save now (the page is going away). */
export function flushBoardLayout(): void {
  persist.flush();
}

function update(patch: Partial<BoardLayout>): void {
  boardStore.set({ layout: { ...boardStore.get().layout, ...patch } });
  persist();
}

/** Applies the layout from server state (on load). */
export function applyBoardLayout(l: BoardLayout | undefined): void {
  boardStore.set({ layout: { ...DEFAULT_BOARD, ...(l ?? {}) } });
}

function terminalDropdownShown(): boolean {
  return store.get().settings.terminal.mode === 'dropdown' && terminalStore.get().layout.open;
}

/** Shows the board and gives it focus; the terminal's drop-down goes away. */
function showBoard(): void {
  if (terminalDropdownShown()) hideTerminal();
  update({ open: true });
  boardStore.set({ focusRequest: boardStore.get().focusRequest + 1 });
}

export function hideBoard(): void {
  update({ open: false });
}

/** The shortcut, the top bar's button and the command bar. */
export function toggleBoard(): void {
  if (boardStore.get().layout.open) hideBoard();
  else showBoard();
}

/** The terminal's drop-down opening hides the board (one drop-down at a time). */
export function hideBoardForTerminal(): void {
  terminalStore.select(
    (s) => s.layout.open,
    (open, was) => {
      if (open && !was && terminalDropdownShown() && boardStore.get().layout.open) hideBoard();
    },
  );
}

let boardRoot: HTMLElement | null = null;

/** The board registers its element (keys typed in it go to Excalidraw). */
export function setBoardRoot(el: HTMLElement): void {
  boardRoot = el;
}

/** Whether a key comes from the board (Excalidraw has keys of its own: Ctrl+K, Ctrl+=…). */
export function isInBoard(target: EventTarget | null): boolean {
  return !!boardRoot && target instanceof Node && boardRoot.contains(target);
}

interface BoardSaver {
  /** Saves what isn't saved yet. */
  flush(): Promise<void>;
  /** Whether the last save failed, and the drawing isn't saved since. */
  heldUp(): boolean;
}

let saver: BoardSaver | null = null;

/** The board's view registers itself once it's loaded. */
export function setBoardSaver(view: BoardSaver): void {
  saver = view;
}

/** Saves the drawing now if it isn't saved yet (the page is going away or handing over, or Milli answers again). */
export function flushBoardSave(): Promise<void> {
  return saver ? saver.flush() : Promise.resolve();
}

export function boardHeldUp(): boolean {
  return saver?.heldUp() ?? false;
}
