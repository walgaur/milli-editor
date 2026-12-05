// The editor's current background and text colour, for parts of the UI that match it
// (the editor's card, the terminal's "Match editor" theme).
import type { EditorColors } from '../engines/engine';

let current: EditorColors | null = null;
const listeners = new Set<(c: EditorColors) => void>();

export function setEditorColors(c: EditorColors): void {
  if (current && current.background === c.background && current.foreground === c.foreground) return;
  current = c;
  // The editor's card takes the code's background, so the tabs and the code are one surface.
  document.documentElement.style.setProperty('--editor-bg', c.background);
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
