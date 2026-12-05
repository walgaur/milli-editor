// Cursor position of the shown document, for the status bar. Kept out of the app store on
// purpose: it changes on every keystroke and only the status bar cares.

export interface CursorPosition {
  line: number;
  column: number;
}

const listeners = new Set<(pos: CursorPosition | null) => void>();
let current: CursorPosition | null = null;

export function publishCursor(pos: CursorPosition | null): void {
  if (pos?.line === current?.line && pos?.column === current?.column) return;
  current = pos;
  for (const listener of listeners) listener(pos);
}

/** Calls `listener` now and on every change; returns an unsubscribe function. */
export function onCursor(listener: (pos: CursorPosition | null) => void): () => void {
  listeners.add(listener);
  listener(current);
  return () => listeners.delete(listener);
}

let goToHandler: ((line: number, column: number) => void) | null = null;

/** The editor registers how to move its cursor. */
export function setGoTo(fn: (line: number, column: number) => void): void {
  goToHandler = fn;
}

/** Moves the editor's cursor to a line and column (1-based) of the shown file. */
export function goTo(line: number, column: number): void {
  goToHandler?.(line, column);
}

let focusHandler: (() => void) | null = null;

/** The editor registers how to take focus. */
export function setEditorFocus(fn: () => void): void {
  focusHandler = fn;
}

/** Puts focus back in the editor. */
export function focusEditor(): void {
  focusHandler?.();
}
