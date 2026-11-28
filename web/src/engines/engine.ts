// The editor-engine abstraction. milli can render documents with Monaco, CodeMirror, Ace or
// CodeJar; each lives in its own module and is only downloaded when selected in Settings.
import type { EditorEngineId, EditorSettings } from '../api/types';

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
  /** Disposes the view (sessions must be disposed by their owner first). */
  dispose(): void;
}

/** Everything an engine needs to mount itself. */
export interface EngineContext {
  host: HTMLElement;
  settings: EditorSettings;
  /** Editor-level shortcuts: Ctrl/Cmd+S and Ctrl/Cmd+Enter. */
  commands: { save(): void; run(): void };
}

export type EngineFactory = (ctx: EngineContext) => EditorEngine;

/** Font stack shared by every engine so switching keeps the same look. */
export const EDITOR_FONT_FAMILY =
  "ui-monospace, 'SF Mono', 'Cascadia Code', 'JetBrains Mono', Menlo, Consolas, 'Liberation Mono', monospace";

/** Loads an engine module on demand (each one is a separate bundle chunk). */
export async function loadEngine(id: EditorEngineId): Promise<EngineFactory> {
  switch (id) {
    case 'codemirror':
      return (await import('./codemirror')).createCodeMirrorEngine;
    case 'ace':
      return (await import('./ace')).createAceEngine;
    case 'codejar':
      return (await import('./codejar')).createCodeJarEngine;
    case 'monaco':
      return (await import('./monaco')).createMonacoEngine;
  }
}
