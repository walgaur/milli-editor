// The editor's current background and text colour, for parts of the UI that match it
// (the editor's card, the terminal's "Match editor" theme).
import type { EditorColors } from '../engines/engine';
import { createEmitter } from '../util/emitter';

let current: EditorColors | null = null;
const changes = createEmitter<EditorColors>();

export function setEditorColors(c: EditorColors): void {
  if (current && current.background === c.background && current.foreground === c.foreground) return;
  current = c;
  changes.emit(c);
}

/** The editor's colours, or null before its theme first applied. */
export function editorColors(): EditorColors | null {
  return current;
}

/** Calls `listener` on every change (read editorColors() for the current ones). */
export function onEditorColors(listener: (c: EditorColors) => void): () => void {
  return changes.on(listener);
}
