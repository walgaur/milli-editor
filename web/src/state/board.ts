// The drawing board: a panel of the dock. Its drawing is the open folder's
// .milli/board.excalidraw, saved by the board itself (board/view.ts).

/** Whether a key comes from the board (Excalidraw has keys of its own: Ctrl+K, Ctrl+=…). */
export function isInBoard(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('.board') !== null;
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
