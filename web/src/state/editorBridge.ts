// The mounted editor, for the rest of the page: move its cursor, give it focus, run one of
// its actions, and tell whether an element is inside it. components/codeEditor.ts connects it
// once; until then (and while an engine loads) these do nothing.
import type { EditorActionId } from './keybindings';

export interface EditorHandle {
  /** Whether an element is inside the editor (keys pressed in it are editor keys). */
  contains(node: Node): boolean;
  goTo(line: number, column: number): void;
  focus(): void;
  runAction(id: EditorActionId): void;
}

let editor: EditorHandle | null = null;

export function connectEditor(handle: EditorHandle): void {
  editor = handle;
}

/** Moves the editor's cursor to a line and column (1-based) of the shown file. */
export function goTo(line: number, column: number): void {
  editor?.goTo(line, column);
}

/** Puts focus back in the editor. */
export function focusEditor(): void {
  editor?.focus();
}

/** Runs an editor action (a shortcut, or the status bar's Go to line) in the shown file. */
export function runEditorAction(id: EditorActionId): void {
  editor?.runAction(id);
}

/** Whether `target` is inside the editor. */
export function isInEditor(target: EventTarget | null): boolean {
  return !!editor && target instanceof Node && editor.contains(target);
}
