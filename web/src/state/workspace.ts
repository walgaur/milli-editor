// Workspace actions: open folder, lazy file tree, and file/folder operations.
import * as api from '../api/client';
import type { TreeEntry, Workspace } from '../api/types';
import { dirname, isWithin, joinPath, replacePrefix } from '../util/paths';
import { type TreeState, store } from './appState';
import { moveLanguageOverrides } from './overrides';
import { closeAllTabs, discardTabsWithin, openFile, renameTabs } from './tabs';

function setTree(fn: (tree: TreeState) => TreeState): void {
  store.update((s) => ({ tree: fn(s.tree) }));
}

/** Removes cached children/expanded flags for every directory strictly inside `dir`, or `dir` itself too. */
function pruneTree(tree: TreeState, dir: string, includeSelf: boolean): TreeState {
  const keep = (key: string): boolean => !(isWithin(key, dir) && (includeSelf || key !== dir));
  return {
    children: Object.fromEntries(Object.entries(tree.children).filter(([k]) => keep(k))),
    expanded: Object.fromEntries(Object.entries(tree.expanded).filter(([k]) => keep(k))),
  };
}

/** Makes `ws` the current workspace and loads its root listing. */
export async function setWorkspace(ws: Workspace): Promise<void> {
  store.update((s) => ({
    workspace: ws,
    tree: { children: {}, expanded: { '': true } },
    // Output from the previous folder's files is no longer relevant.
    run: s.run.running ? s.run : { ...s.run, result: null, path: null, needsLanguage: false },
  }));
  await loadDir('');
}

/** Fetches one directory level into the tree cache. */
export async function loadDir(dir: string): Promise<void> {
  const result = await api.getTree(dir);
  setTree((tree) => {
    // Forget cached subdirectories that no longer exist.
    const dirs = new Set(result.entries.filter((e) => e.type === 'dir').map((e) => e.path));
    let next: TreeState = { ...tree, children: { ...tree.children, [dir]: result.entries } };
    for (const key of Object.keys(tree.children)) {
      if (key !== dir && dirname(key) === dir && !dirs.has(key)) next = pruneTree(next, key, true);
    }
    return next;
  });
}

/** Reloads a directory if it is currently cached; failures (e.g. it was deleted) prune it. */
export async function refreshDir(dir: string): Promise<void> {
  if (!(dir in store.get().tree.children)) return;
  try {
    await loadDir(dir);
  } catch {
    setTree((tree) => pruneTree(tree, dir, true));
  }
}

export async function toggleDir(dir: string, expand?: boolean): Promise<void> {
  const tree = store.get().tree;
  const next = expand ?? !tree.expanded[dir];
  setTree((t) => ({ ...t, expanded: { ...t.expanded, [dir]: next } }));
  if (next && !(dir in tree.children)) {
    try {
      await loadDir(dir);
    } catch (err) {
      setTree((t) => ({ ...t, expanded: { ...t.expanded, [dir]: false } }));
      throw err;
    }
  }
}

export function childrenOf(dir: string): TreeEntry[] | undefined {
  return store.get().tree.children[dir];
}

/** Creates an empty file in `dir` and opens it. Throws ApiError (e.g. already_exists). */
export async function createFile(dir: string, name: string): Promise<void> {
  const path = joinPath(dir, name);
  await api.createFile(path);
  await revealDir(dir);
  await openFile(path);
}

/** Creates a folder in `dir`. Throws ApiError (e.g. already_exists). */
export async function createFolder(dir: string, name: string): Promise<void> {
  await api.createDir(joinPath(dir, name));
  await revealDir(dir);
}

async function revealDir(dir: string): Promise<void> {
  if (dir !== '' && !store.get().tree.expanded[dir]) {
    await toggleDir(dir, true);
  }
  await loadDir(dir);
}

/** Renames a file or folder in place. Throws ApiError (e.g. already_exists). */
export async function renameEntry(path: string, newName: string): Promise<string> {
  const to = joinPath(dirname(path), newName);
  if (to === path) return path;
  await api.renameEntry(path, to);
  renameTabs(path, to);
  moveLanguageOverrides(path, to);
  setTree((tree) => {
    const moved = (key: string): string => (isWithin(key, path) ? replacePrefix(key, path, to) : key);
    return {
      children: Object.fromEntries(Object.entries(tree.children).map(([k, v]) => [moved(k), v])),
      expanded: Object.fromEntries(Object.entries(tree.expanded).map(([k, v]) => [moved(k), v])),
    };
  });
  await refreshDir(dirname(path));
  return to;
}

/** Deletes a file or folder from disk (caller confirms first) and closes affected tabs. */
export async function deleteEntry(path: string): Promise<void> {
  await api.deleteEntry(path);
  discardTabsWithin(path);
  setTree((tree) => pruneTree(tree, path, true));
  await refreshDir(dirname(path));
}

/**
 * Switches to another folder: closes all tabs (prompting for unsaved ones), then opens it.
 * Returns false if the user cancelled.
 */
export async function openFolder(absPath: string): Promise<boolean> {
  if (!(await closeAllTabs())) return false;
  const ws = await api.openWorkspace(absPath);
  await setWorkspace(ws);
  return true;
}
