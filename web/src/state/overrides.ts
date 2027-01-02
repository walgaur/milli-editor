// Per-file language overrides, keyed by absolute path in server state.
import * as api from '../api/client';
import type { Workspace } from '../api/types';
import { absPath, relPath, replacePrefix } from '../util/paths';
import { absolutePath, showToast, store } from './appState';
import { setDocumentLanguage } from './documents';
import { onFileDeleted, onFileMoved } from './files';
import { detectLanguage, highlightLanguageId } from './languages';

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
    // This file has a language now: its "which language?" ends. Other files' don't.
    const run = s.runs[relPath];
    return run?.needsLanguage ? { overrides, runs: { ...s.runs, [relPath]: { ...run, needsLanguage: false } } } : { overrides };
  });
  setDocumentLanguage(relPath, highlightLanguageId(relPath));
  persist({ [key]: value });
}

/** Carries overrides along when a file or folder is renamed. */
function moveLanguageOverrides(fromRel: string, toRel: string): void {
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

/** A deleted file's language choice (or those of a deleted folder's files) goes with it. */
function forgetLanguageOverrides(rel: string): void {
  const gone = absolutePath(rel);
  const ws = store.get().workspace;
  if (!gone || !ws) return;
  const overrides = { ...store.get().overrides };
  const patch: Record<string, string> = {};
  for (const key of Object.keys(overrides)) {
    if (key !== gone && !key.startsWith(gone + ws.sep)) continue;
    delete overrides[key];
    patch[key] = '';
  }
  if (Object.keys(patch).length === 0) return;
  store.set({ overrides });
  persist(patch);
}

/** Gives a duplicated file (or the files of a duplicated folder) the overrides of the original. */
export function copyLanguageOverrides(fromRel: string, toRel: string): void {
  const from = absolutePath(fromRel);
  const to = absolutePath(toRel);
  const ws = store.get().workspace;
  if (!from || !to || !ws) return;
  const overrides = { ...store.get().overrides };
  const patch: Record<string, string> = {};
  for (const [key, lang] of Object.entries(store.get().overrides)) {
    if (key !== from && !key.startsWith(from + ws.sep)) continue;
    const copied = replacePrefix(key, from, to);
    overrides[copied] = lang;
    patch[copied] = lang;
  }
  if (Object.keys(patch).length === 0) return;
  store.set({ overrides });
  persist(patch);
}

/** Carries overrides along when the whole folder moved (temporary files saved to a folder). */
export function moveRootOverrides(from: Workspace, to: Workspace): void {
  const overrides = { ...store.get().overrides };
  const patch: Record<string, string> = {};
  for (const [key, lang] of Object.entries(store.get().overrides)) {
    const rel = relPath(from, key);
    if (!rel) continue;
    const moved = absPath(to, rel);
    delete overrides[key];
    overrides[moved] = lang;
    patch[key] = '';
    patch[moved] = lang;
  }
  if (Object.keys(patch).length === 0) return;
  store.set({ overrides });
  persist(patch);
}

onFileMoved(moveLanguageOverrides);
onFileDeleted(forgetLanguageOverrides);
