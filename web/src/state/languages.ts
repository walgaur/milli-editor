// Language resolution for files: extension detection and per-file overrides.
import * as api from '../api/client';
import type { Language } from '../api/types';
import { extname } from '../util/paths';
import { store } from './appState';
import { settingsSaved } from './settings';

/** Absolute path used to key per-file overrides in server state. */
export function absolutePath(relPath: string): string | null {
  const ws = store.get().workspace;
  if (!ws) return null;
  const root = ws.root.endsWith(ws.sep) ? ws.root.slice(0, -ws.sep.length) : ws.root;
  return root + ws.sep + relPath.split('/').join(ws.sep);
}

export function findLanguage(id: string | undefined): Language | undefined {
  if (!id) return undefined;
  return store.get().languages.find((l) => l.id === id);
}

/** Language detected from the file extension, if any. */
export function detectLanguage(relPath: string): Language | undefined {
  const ext = extname(relPath);
  if (!ext) return undefined;
  return store.get().languages.find((l) => l.extensions.some((e) => e.toLowerCase() === ext));
}

/** The per-file override, if one is set. */
export function overrideFor(relPath: string): Language | undefined {
  const key = absolutePath(relPath);
  return key ? findLanguage(store.get().overrides[key]) : undefined;
}

/** Override if set, otherwise the detected language. */
export function effectiveLanguage(relPath: string): Language | undefined {
  return overrideFor(relPath) ?? detectLanguage(relPath);
}

/** Highlighting language for a file (the language's `monacoId`, understood by every engine). */
export function highlightLanguageId(relPath: string): string {
  return effectiveLanguage(relPath)?.monacoId ?? 'plaintext';
}

/** Asks the server again which compilers/interpreters it finds (after a path setting changed). */
export async function refreshLanguages(): Promise<void> {
  await settingsSaved();
  try {
    store.set({ languages: await api.getLanguages() });
  } catch {
    // Keep the old list; the next change or reload tries again.
  }
}
