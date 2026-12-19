// Loading an engine: each is its own bundle chunk, downloaded when it's picked in Settings.
// Apart from engine.ts, which the engines import, so the two don't import each other.
import type { EditorEngineId } from '../api/types';
import type { EngineFactory } from './engine';

/** Loads an engine module on demand (each one is a separate bundle chunk). */
export async function loadEngine(id: EditorEngineId): Promise<EngineFactory> {
  switch (id) {
    case 'codemirror':
      return (await import('./codemirror')).createCodeMirrorEngine;
    case 'ace':
      return (await import('./ace')).createAceEngine;
    case 'monaco':
      return (await import('./monaco')).createMonacoEngine;
  }
}
