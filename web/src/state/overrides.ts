// Per-file language overrides, keyed by absolute path in server state.
import * as api from '../api/client';
import { replacePrefix } from '../util/paths';
import { showToast, store } from './appState';
import { setDocumentLanguage } from './documents';
import { absolutePath, detectLanguage, highlightLanguageId } from './languages';

function persist(patch: Record<string, string>): void {
  api.patchState({ languageOverrides: patch }).catch((err: unknown) => {
    showToast(`Couldn't save the language choice: ${api.errorMessage(err)}`);
  });
}

/**
 * Sets the language for one file. `null` (or the detected language) resets it to auto.
 */
export function setLanguageOverride(relPath: string, languageId: string | null): void {
  const key = absolutePath(relPath);
  if (!key) return;
  const detected = detectLanguage(relPath);
  const value = languageId && languageId !== detected?.id ? languageId : '';
  store.update((s) => {
    const overrides = { ...s.overrides };
    if (value) overrides[key] = value;
    else delete overrides[key];
    return { overrides, run: { ...s.run, needsLanguage: false } };
  });
  setDocumentLanguage(relPath, highlightLanguageId(relPath));
  persist({ [key]: value });
}

/** Carries overrides along when a file or folder is renamed. */
export function moveLanguageOverrides(fromRel: string, toRel: string): void {
  const from = absolutePath(fromRel);
  const to = absolutePath(toRel);
  const ws = store.get().workspace;
  if (!from || !to || !ws) return;
  const overrides = { ...store.get().overrides };
  const patch: Record<string, string> = {};
  for (const [key, lang] of Object.entries(store.get().overrides)) {
    const within = key === from || key.startsWith(from + ws.sep);
    if (!within) continue;
    const moved = replacePrefix(key, from, to);
    delete overrides[key];
    overrides[moved] = lang;
    patch[key] = '';
    patch[moved] = lang;
  }
  if (Object.keys(patch).length === 0) return;
  store.set({ overrides });
  persist(patch);
}

