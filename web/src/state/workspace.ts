// Workspace actions: open folder, lazy file tree, and file/folder operations.
import * as api from '../api/client';
import { ErrorCode, type TreeEntry, type Workspace } from '../api/types';
import { confirmDialog } from '../components/confirmDialog';
import { basename, dirname, displayPath, isWithin, joinPath, replacePrefix } from '../util/paths';
import { showToast, store, type TreeState } from './appState';
import { getContent } from './documents';
import { copyLanguageOverrides, moveLanguageOverrides, moveRootOverrides } from './overrides';
import { closeAllTabs, discardTabsWithin, isUnsaved, openFile, renameTabs, saveFile } from './tabs';
import { flushCaseSaves, forgetCases, renameCases, resetCases } from './testcases';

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

/** Bumped when the folder changes: a listing asked for in the old folder is dropped. */
let treeGeneration = 0;
let treeAsks = 0;
/** The latest ask for each directory: an older answer that arrives last is dropped. */
const latestAsk = new Map<string, number>();

/** Makes `ws` the current workspace and loads its root listing. */
export async function setWorkspace(ws: Workspace): Promise<void> {
  if (store.get().workspace?.root !== ws.root) resetCases(); // reloaded from the new root
  treeGeneration++;
  latestAsk.clear();
  store.set({ workspace: ws, tree: { children: {}, expanded: { '': true } } });
  await loadDir('');
}

/** Fetches one directory level into the tree cache. */
export async function loadDir(dir: string): Promise<void> {
  const generation = treeGeneration;
  const ask = ++treeAsks;
  latestAsk.set(dir, ask);
  const current = (): boolean => generation === treeGeneration && latestAsk.get(dir) === ask;
  let result: Awaited<ReturnType<typeof api.getTree>>;
  try {
    result = await api.getTree(dir);
  } catch (err) {
    if (current()) throw err;
    return; // a newer ask (or another folder) decides
  }
  if (!current()) return;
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

/** Creating files without answering the startup question means "use temporary files". */
function answeredPrompt(): void {
  const ws = store.get().workspace;
  if (ws?.prompt) store.set({ workspace: { ...ws, prompt: false, missing: '' } });
}

/** Creates a file in `dir` (empty, or with `content`) and opens it. Throws ApiError (e.g. already_exists). */
export async function createFile(dir: string, name: string, content = ''): Promise<void> {
  const path = joinPath(dir, name);
  const created = await api.createFile(path);
  if (content) await api.saveFile({ path, content, baseVersion: created.version });
  answeredPrompt();
  await revealDir(dir);
  await openFile(path);
}

/** Creates a folder in `dir`. Throws ApiError (e.g. already_exists). */
export async function createFolder(dir: string, name: string): Promise<void> {
  await api.createDir(joinPath(dir, name));
  answeredPrompt();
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
  await flushCaseSaves(path);
  await api.renameEntry(path, to);
  renameCases(path, to);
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

/**
 * Duplicates a file or folder next to itself ("bfs.cpp" → "bfs_copy.cpp"; files inside a
 * folder keep their names) with its test cases and language choices. Open files with
 * unsaved edits are copied as shown in the editor. Returns the copy's path.
 */
export async function duplicateEntry(path: string): Promise<string> {
  await flushCaseSaves(path); // the server copies the test cases
  const copy = await api.duplicateEntry(path);
  copyLanguageOverrides(path, copy);
  const unsaved = store.get().tabs.filter((t) => isWithin(t.path, path) && t.status === 'ready' && isUnsaved(t));
  for (const tab of unsaved) {
    try {
      await api.saveFile({ path: replacePrefix(tab.path, path, copy), content: getContent(tab.path) ?? '', baseVersion: '' });
    } catch (err) {
      showToast(`Copied ${basename(tab.path)} as last saved (unsaved edits not copied): ${api.errorMessage(err)}`);
    }
  }
  await refreshDir(dirname(path));
  return copy;
}

/** Deletes a file or folder from disk (caller confirms first) and closes affected tabs. */
export async function deleteEntry(path: string): Promise<void> {
  forgetCases(path); // the server deletes the test cases with the files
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
  await flushCaseSaves();
  const ws = await api.openWorkspace(absPath);
  await setWorkspace(ws);
  return true;
}

/**
 * Switches to temporary files (deleted when milli stops). From a folder this closes all
 * tabs first (prompting for unsaved ones); returns false if the user cancelled.
 */
export async function useTemporaryFiles(): Promise<boolean> {
  const current = store.get().workspace;
  if (current?.temporary) {
    // Already there (answering the startup question): keep tabs and tree.
    const ws = await api.useTemporaryWorkspace();
    store.set({ workspace: ws });
    return true;
  }
  if (!(await closeAllTabs())) return false;
  await flushCaseSaves();
  await setWorkspace(await api.useTemporaryWorkspace());
  return true;
}

/**
 * Moves the temporary files into a folder and opens it, keeping open tabs. Unsaved tabs
 * are saved first; files that exist in the folder are only replaced after asking.
 * Returns false if cancelled or a save failed.
 */
export async function saveTemporaryTo(folder: string): Promise<boolean> {
  const before = store.get().workspace;
  if (!before?.temporary) return false;
  for (const tab of store.get().tabs) {
    if (tab.status === 'ready' && isUnsaved(tab) && !(await saveFile(tab.path))) return false;
  }
  await flushCaseSaves(); // the server moves the test cases along with the files
  let ws: Awaited<ReturnType<typeof api.moveTemporaryFiles>>;
  try {
    ws = await api.moveTemporaryFiles(folder);
  } catch (err) {
    if (!api.isApiError(err, ErrorCode.Exists) || err.paths.length === 0) throw err;
    const shown = err.paths.slice(0, 8).join('\n');
    const more = err.paths.length > 8 ? `\n…and ${err.paths.length - 8} more` : '';
    const choice = await confirmDialog<'replace' | 'cancel'>({
      title: `Replace ${err.paths.length === 1 ? 'a file' : `${err.paths.length} files`} in this folder?`,
      message: `These already exist in the folder:\n${shown}${more}\n\nReplacing them overwrites them with your temporary files.`,
      buttons: [
        { label: 'Replace', value: 'replace', kind: 'danger' },
        { label: 'Cancel', value: 'cancel' },
      ],
      cancelValue: 'cancel',
    });
    if (choice !== 'replace') return false;
    ws = await api.moveTemporaryFiles(folder, true);
  }
  moveRootOverrides(before, ws);
  // Same relative paths and content (versions are content hashes): open tabs stay as they are.
  await setWorkspace(ws);
  showToast(`Your files are now saved in ${ws.name}.`, 'info');
  return true;
}

/** A folder path for display, with the home folder as "~". */
export function shortPath(abs: string, ws: Workspace | null = store.get().workspace): string {
  return ws ? displayPath(abs, ws.home, ws.sep) : abs;
}

/** Where a workspace file is on disk, for display ("~/code/dsa/graphs/bfs.cpp"). */
export function fileLocation(rel: string): string {
  return shortPath(absoluteFilePath(rel));
}

/** Copies text to the clipboard and confirms with a toast. */
export async function copyText(text: string, what: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    showToast(`${what} copied`, 'info');
  } catch {
    showToast(`Couldn't copy the ${what.toLowerCase()}`);
  }
}

/** Shows a workspace path ("" = the folder) in the OS file manager. */
export async function revealInFileManager(rel: string): Promise<void> {
  try {
    await api.reveal(rel);
  } catch (err) {
    showToast(`Couldn't open the file manager: ${api.errorMessage(err)}`);
  }
}

/** Absolute path of a workspace file in OS form. */
export function absoluteFilePath(rel: string): string {
  const ws = store.get().workspace;
  if (!ws) return rel;
  const root = ws.root.endsWith(ws.sep) ? ws.root.slice(0, -ws.sep.length) : ws.root;
  return rel === '' ? root : root + ws.sep + rel.split('/').join(ws.sep);
}
