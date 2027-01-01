// The editor-engine abstraction. milli can render documents with Monaco, CodeMirror or Ace;
// each lives in its own module and is only downloaded when selected in Settings (load.ts).
import type { EditorSettings } from '../api/types';
import type { CursorPosition } from '../state/cursor';
import type { EditorActionId } from '../state/keybindings';
import type { Indentation } from '../util/indentation';

/** An open file inside an engine: its text and its undo history, whatever shows it. */
export interface EditorSession {
  /** The text, with "\n" line endings only (as it was given: see documents.ts). */
  getValue(): string;
  /** Replaces the whole text as one undoable edit. Every place keeps its cursor and scroll where it can. */
  replaceAll(text: string): void;
  /** Sets the highlighting language (a language's id, e.g. "cpp", or "plaintext"; its colours are in languages.ts). */
  setLanguage(languageId: string): void;
  /** What Tab and a new line insert, and how wide a tab shows (documents.ts decides; engines don't guess). */
  setIndentation(indentation: Indentation): void;
  /** Makes a place in the file: at its start, or the same as `from` (a second view opens where the first one is). */
  place(from?: EditorPlace): EditorPlace;
  /** Its places go with it (a view that shows one is empty then). */
  dispose(): void;
}

/**
 * Where someone is in a file: cursors, selections, scroll and folded lines. One for each tab that
 * shows the file, kept while the tab is in the back. Only its engine looks inside.
 */
export interface EditorPlace {
  dispose(): void;
}

/** An editor on the page. It shows one place at a time, and a place is in one view at a time. */
export interface EditorView {
  /** Shows a place as it was left (null = nothing). */
  show(place: EditorPlace | null): void;
  focus(): void;
  /** Moves the cursor to a line and column (1-based) and scrolls to it. */
  goTo(line: number, column: number): void;
  /** The cursor (1-based), or null when nothing is shown. */
  cursorPosition(): CursorPosition | null;
  /** Runs an editor action; returns false if the engine can't. */
  runAction(id: EditorActionId): boolean;
  /** Scroll state in pixels (null when nothing is shown). */
  scrollMetrics(): ScrollMetrics | null;
  scrollTo(top: number): void;
  /** Subscribes to scrolling; returns an unsubscribe function. */
  onScroll(listener: () => void): () => void;
  dispose(): void;
}

/** One per page: what the files and the views have in common. */
export interface EditorEngine {
  /** Opens a file's text; onChange fires after every change, once, whichever view it was made in. */
  createSession(content: string, languageId: string, indentation: Indentation, onChange: () => void): EditorSession;
  /**
   * Makes a view that fills `host`. onCursorActivity is called when its cursor or selection may
   * have moved: keep it cheap.
   */
  createView(host: HTMLElement, onCursorActivity: () => void): EditorView;
  updateSettings(settings: EditorSettings): void;
  /** Re-measures character sizes (after a font finished loading). */
  refreshFonts(): void;
  /**
   * True if the engine draws its own minimap (driven by `settings.minimap`). Otherwise milli
   * draws a shared one using the views' scroll methods.
   */
  readonly nativeMinimap: boolean;
  /**
   * Background and default text colour of the colour theme (CSS colours), or null while they
   * can't be told: before the chosen theme is applied (`onThemeApplied`), or without a view.
   */
  editorColors(): EditorColors | null;
  /** Sessions and views must be disposed by their owners first. */
  dispose(): void;
}

export interface EditorColors {
  background: string;
  foreground: string;
}

export interface ScrollMetrics {
  top: number;
  /** Total scrollable content height. */
  height: number;
  /** Visible height. */
  viewport: number;
}

/** Everything an engine needs to start. Shortcuts are dispatched by milli. */
export interface EngineContext {
  settings: EditorSettings;
  /** Called after a color theme finished loading and is shown (themes may load async). */
  onThemeApplied(): void;
}

export type EngineFactory = (ctx: EngineContext) => EditorEngine;

/** The system monospace stack: the editor's and the terminal's default, and the fallback after a chosen font. */
const SYSTEM_MONOSPACE = "ui-monospace, 'SF Mono', 'Cascadia Code', 'JetBrains Mono', Menlo, Consolas, 'Liberation Mono', monospace";

/** CSS font-family for the editor: the chosen installed font, then the system stack. */
export function editorFontFamily(s: EditorSettings): string {
  return monospaceFontFamily(s.fontFamily);
}

/** A font family name safe inside CSS quotes (the server validates names too). */
export function cleanFamily(name: string): string {
  return name.replace(/["\\]/g, '');
}

/** CSS font-family for a chosen installed font ("" = none), then the system stack. */
export function monospaceFontFamily(name: string): string {
  const family = cleanFamily(name);
  return family ? `"${family}", ${SYSTEM_MONOSPACE}` : SYSTEM_MONOSPACE;
}
