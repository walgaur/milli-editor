// Cursor position of the shown document, for the status bar. Kept out of the app store on
// purpose: it changes on every keystroke and only the status bar cares.
import { createEmitter } from '../util/emitter';

export interface CursorPosition {
  line: number;
  column: number;
}

const changes = createEmitter<CursorPosition | null>();
let current: CursorPosition | null = null;

export function publishCursor(pos: CursorPosition | null): void {
  if (pos?.line === current?.line && pos?.column === current?.column) return;
  current = pos;
  changes.emit(pos);
}

/** Calls `listener` now and on every change; returns an unsubscribe function. */
export function onCursor(listener: (pos: CursorPosition | null) => void): () => void {
  const off = changes.on(listener);
  listener(current);
  return off;
}
