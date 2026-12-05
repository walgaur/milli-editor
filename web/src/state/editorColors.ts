// The editor's current background and text colour, for parts of the UI that match it
// (the terminal's "Match editor" theme).
import type { EditorColors } from '../engines/engine';

let current: EditorColors | null = null;
const listeners = new Set<(c: EditorColors) => void>();

export function setEditorColors(c: EditorColors): void {
  if (current && current.background === c.background && current.foreground === c.foreground) return;
  current = c;
  for (const l of [...listeners]) l(c);
}

/** The editor's colours, or null before its theme first applied. */
export function editorColors(): EditorColors | null {
  return current;
}

export function onEditorColors(listener: (c: EditorColors) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
