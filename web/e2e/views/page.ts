// A page with nothing but an engine: one file shown in two views, side by side. views.spec.ts
// builds it and drives it; it's no part of Milli.
import type { EditorEngineId } from '../../src/api/types';
import type { EditorEngine, EditorPlace, EditorSession, EditorView } from '../../src/engines/engine';
import { loadEngine } from '../../src/engines/load';
import { DEFAULT_SETTINGS } from '../../src/state/settingsRules.gen';

const settings = { ...DEFAULT_SETTINGS.editor, theme: 'dark' as const, minimap: false };

export interface TwoViews {
  engine: EditorEngine;
  session: EditorSession;
  a: EditorView;
  b: EditorView;
  /** The tabs' places: `a` and `b` in their views, `back` in neither. */
  places: Record<'a' | 'b' | 'back', EditorPlace>;
  /** How often the file said that it changed. */
  changes: number;
  cursors: number;
}

declare global {
  interface Window {
    two: TwoViews;
    start(id: EditorEngineId, text: string): Promise<void>;
    fontSize(size: number): void;
  }
}

window.start = async (id, text) => {
  const factory = await loadEngine(id);
  await new Promise<void>((themed) => {
    const engine = factory({ settings, onThemeApplied: themed });
    const session = engine.createSession(text, 'plaintext', { tabs: false, size: 2 }, () => window.two.changes++);
    const view = (host: 'a' | 'b'): EditorView =>
      engine.createView(document.getElementById(host)!, () => window.two && window.two.cursors++);
    const two: TwoViews = {
      engine,
      session,
      a: view('a'),
      b: view('b'),
      places: { a: session.place(), b: session.place(), back: session.place() },
      changes: 0,
      cursors: 0,
    };
    window.two = two;
    two.a.show(two.places.a);
    two.b.show(two.places.b);
  });
};

window.fontSize = (size) => window.two.engine.updateSettings({ ...settings, fontSize: size });
