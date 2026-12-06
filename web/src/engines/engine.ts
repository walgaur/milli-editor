// The editor-engine abstraction. milli can render documents with Monaco, CodeMirror, Ace or
// prism-code-editor; each lives in its own module and is only downloaded when selected in Settings.
import type { EditorEngineId, EditorSettings } from '../api/types';
import type { CursorPosition } from '../state/cursor';
import type { EditorActionId } from '../state/keybindings';

/**
 * The languages every engine highlights (by monacoId; anything else shows as plain text).
 * Each engine's table is keyed by these, so a language added here and missing in an engine
 * is a type error there.
 */
export const HIGHLIGHT_LANGUAGES = ['c', 'cpp', 'python', 'javascript', 'java'] as const;
export type HighlightId = (typeof HIGHLIGHT_LANGUAGES)[number];

/** The highlighted language for a monacoId, or null for plain text. */
export function highlightId(id: string): HighlightId | null {
  return (HIGHLIGHT_LANGUAGES as readonly string[]).includes(id) ? (id as HighlightId) : null;
}

/** One open document inside an engine, with its own undo history, cursor and scroll. */
export interface EditorSession {
  getValue(): string;
  /** Replaces the whole text as one undoable edit, keeping cursor and scroll where possible. */
  replaceAll(text: string): void;
  /** Sets the highlighting language (a language's `monacoId`, e.g. "cpp", or "plaintext"). */
  setLanguage(languageId: string): void;
  dispose(): void;
}

/** A mounted editor view that can show one session at a time. */
export interface EditorEngine {
  /** Creates a session; onChange fires after every content change. */
  createSession(content: string, languageId: string, onChange: () => void): EditorSession;
  /** Shows a session (null = none), restoring its cursor and scroll. */
  show(session: EditorSession | null): void;
  focus(): void;
  updateSettings(settings: EditorSettings): void;
  /** Re-measures character sizes (after a font finished loading). */
  refreshFonts(): void;
  /** Moves the cursor to a line and column (1-based) of the shown document and scrolls to it. */
  goTo(line: number, column: number): void;
  /** Cursor of the shown document (1-based), or null when nothing is shown. */
  cursorPosition(): CursorPosition | null;
  /** Runs an editor action on the shown session; returns false if the engine can't. */
  runAction(id: EditorActionId): boolean;
  /**
   * True if the engine draws its own minimap (driven by `settings.minimap`). Otherwise milli
   * draws a shared one using the scroll methods below.
   */
  readonly nativeMinimap: boolean;
  /** Scroll state of the shown document in pixels (null when nothing is shown). */
  scrollMetrics(): ScrollMetrics | null;
  scrollTo(top: number): void;
  /** Subscribes to scrolling of the shown document; returns an unsubscribe function. */
  onScroll(listener: () => void): () => void;
  /**
   * Background and default text color of the current color theme (CSS colors), for the
   * shared minimap. Valid once `onThemeApplied` fired.
   */
  editorColors(): EditorColors;
  /** Disposes the view (sessions must be disposed by their owner first). */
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

/** Everything an engine needs to mount itself. Shortcuts are dispatched by milli. */
export interface EngineContext {
  host: HTMLElement;
  settings: EditorSettings;
  /** Called when the cursor or selection of the shown document may have moved. Cheap. */
  onCursorActivity(): void;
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

/** Loads an engine module on demand (each one is a separate bundle chunk). */
export async function loadEngine(id: EditorEngineId): Promise<EngineFactory> {
  switch (id) {
    case 'codemirror':
      return (await import('./codemirror')).createCodeMirrorEngine;
    case 'ace':
      return (await import('./ace')).createAceEngine;
    case 'prism':
      return (await import('./prism')).createPrismEngine;
    case 'monaco':
      return (await import('./monaco')).createMonacoEngine;
  }
}
