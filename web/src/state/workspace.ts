// Workspace actions: open folder, lazy file tree, and file/folder operations.
import * as api from '../api/client';
import { ErrorCode, type Workspace } from '../api/types';
import { basename, dirname, displayPath, isWithin, joinPath, replacePrefix } from '../util/paths';
import { absolutePath, showToast, store, type TreeState } from './appState';
import { discardFilesWithin, isUnsaved, openFile, readyToClose, renameFiles, saveFile, savesWithin } from './codeFiles';
import { getContent } from './documents';
import { fileDeleted, fileMoved } from './files';
import { flushPending, workHeldUp } from './flush';
import { holdSaves, whileFolderOpens } from './holdSaves';
import { copyLanguageOverrides, moveRootOverrides } from './overrides';
import { askLoseUnsaved, askReplaceFiles } from './prompts';
import { restoreOpenFiles, switchingFolders } from './reopen';
import { caseSavesWithin, flushCaseSaves, resetCases } from './testcases';

function setTree(fn: (tree: TreeState) => TreeState): void {
  store.update((s) => ({ tree: fn(s.tree) }));
  rememberOpenFolders();
}

// Which folders are open in Files is remembered for each folder (by the server), so a
// reload, or coming back to the folder later, shows the tree as it was.

/** The folder whose open folders were put back: only then are changes saved. */
let restoredFor: string | null = null;
let savedOpen = '';

function openFolders(tree: TreeState): string[] {
  return Object.keys(tree.expanded)
    .filter((dir) => dir !== '' && tree.expanded[dir])
    .sort();
}

function rememberOpenFolders(): void {
  const { workspace, tree, expandedFolders } = store.get();
  if (!workspace || workspace.temporary || restoredFor !== workspace.root) return;
  const open = openFolders(tree);
  const key = open.join('\n');
  if (key === savedOpen) return;
  savedOpen = key;
  store.set({ expandedFolders: { ...expandedFolders, [workspace.root]: open } });
  void api.patchState({ expandedFolders: { [workspace.root]: open } }).catch(() => {}); // a convenience only
}

/** Opens the folders that were open, parents first; ones gone since are left out. */
async function restoreOpenFolders(root: string, generation: number): Promise<void> {
  const byDepth = new Map<number, string[]>();
  for (const dir of store.get().expandedFolders[root] ?? []) {
    const depth = dir.split('/').length;
    byDepth.set(depth, [...(byDepth.get(depth) ?? []), dir]);
  }
  for (const depth of [...byDepth.keys()].sort((a, b) => a - b)) {
    if (generation !== treeGeneration) return;
    const { tree } = store.get();
    const shown = (byDepth.get(depth) ?? []).filter(
      (dir) => tree.expanded[dirname(dir)] && tree.children[dirname(dir)]?.some((e) => e.path === dir && e.type === 'dir'),
    );
    await Promise.all(shown.map((dir) => toggleDir(dir, true).catch(() => {})));
  }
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
  restoredFor = null;
  store.set({ workspace: ws, tree: { children: {}, expanded: { '': true } } });
  const files = restoreOpenFiles(ws); // the tabs that were open, while the tree loads
  try {
    await loadDir('');
  } finally {
    await files;
  }
  const generation = treeGeneration;
  await restoreOpenFolders(ws.root, generation);
  if (generation !== treeGeneration) return; // another folder meanwhile
  restoredFor = ws.root;
  savedOpen = (store.get().expandedFolders[ws.root] ?? []).join('\n');
  rememberOpenFolders(); // saves the list again if some of those folders are gone
}

/** Fetches one directory level into the tree cache. */
async function loadDir(dir: string): Promise<void> {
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
  // The saves on their way go first, or they could bring the old name back; the next ones wait.
  await flushCaseSaves(path);
  const sent = (): Promise<unknown>[] => [...savesWithin(path), ...caseSavesWithin(path)];
  for (let saves = sent(); saves.length > 0; saves = sent()) await Promise.all(saves);
  await holdSaves(async () => {
    await api.renameEntry(path, to);
    fileMoved(path, to); // test cases, runs, language choices
    renameFiles(path, to);
  });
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
  const unsaved = store.get().files.filter((f) => isWithin(f.path, path) && f.status === 'ready' && isUnsaved(f));
  for (const file of unsaved) {
    try {
      await api.saveFile({ path: replacePrefix(file.path, path, copy), content: getContent(file.path) ?? '', baseVersion: '' });
    } catch (err) {
      showToast(`Copied ${basename(file.path)} as last saved (unsaved edits not copied): ${api.errorMessage(err)}`);
    }
  }
  await refreshDir(dirname(path));
  return copy;
}

/** Deletes a file or folder from disk (caller confirms first) and closes affected tabs. */
export async function deleteEntry(path: string): Promise<void> {
  // Test case edits still waiting to be saved are saved first, so a delete that fails
  // loses nothing; the server deletes the saved cases with the files, and only then are
  // they forgotten here.
  await flushCaseSaves(path);
  await api.deleteEntry(path);
  fileDeleted(path);
  discardFilesWithin(path);
  setTree((tree) => pruneTree(tree, path, true));
  await refreshDir(dirname(path));
}

/**
 * Opens another folder in place of this one: asks about unsaved work, saves, and closes the
 * tabs only once the other folder is open. A Cancel (false), or a folder that can't be
 * opened (it throws), leaves everything as it was.
 */
function switchTo(open: () => Promise<Workspace>): Promise<boolean> {
  return switchingFolders(async () => {
    await flushPending();
    if (workHeldUp() && !(await askLoseUnsaved())) return false;
    if (!(await readyToClose(store.get().files.map((f) => f.path)))) return false;
    await flushCaseSaves();
    const ws = await whileFolderOpens(async () => {
      const next = await open();
      // First: a closing tab saves its cases, and that would be into the new folder.
      if (store.get().workspace?.root !== next.root) resetCases();
      discardFilesWithin('');
      return next;
    });
    await setWorkspace(ws);
    return true;
  });
}

/** Switches to another folder. Returns false if the user cancelled. */
export function openFolder(absPath: string): Promise<boolean> {
  return switchTo(() => api.openWorkspace(absPath));
}

/**
 * Switches to temporary files (deleted when milli stops). Returns false if the user cancelled.
 */
export async function useTemporaryFiles(): Promise<boolean> {
  const current = store.get().workspace;
  if (current?.temporary) {
    // Already there (answering the startup question): keep tabs and tree.
    const ws = await api.useTemporaryWorkspace();
    store.set({ workspace: ws });
    return true;
  }
  return switchTo(() => api.useTemporaryWorkspace());
}

/**
 * Moves the temporary files into a folder and opens it, keeping open tabs. Unsaved tabs
 * are saved first; files that exist in the folder are only replaced after asking.
 * Returns false if cancelled or a save failed.
 */
export async function saveTemporaryTo(folder: string): Promise<boolean> {
  const before = store.get().workspace;
  if (!before?.temporary) return false;
  for (const file of store.get().files) {
    if (file.status === 'ready' && isUnsaved(file) && !(await saveFile(file.path))) return false;
  }
  await flushCaseSaves(); // the server moves the test cases along with the files
  let ws: Awaited<ReturnType<typeof api.moveTemporaryFiles>>;
  try {
    ws = await api.moveTemporaryFiles(folder);
  } catch (err) {
    if (!api.isApiError(err, ErrorCode.Exists) || err.paths.length === 0) throw err;
    if (!(await askReplaceFiles(err.paths))) return false;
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
  return shortPath(absolutePath(rel) ?? rel);
}

/** A file's or folder's tooltip: its full name first, then the folder it's in. */
export function nameAndFolder(rel: string): string {
  const slash = rel.lastIndexOf('/');
  return `${rel.slice(slash + 1)}\n${fileLocation(slash < 0 ? '' : rel.slice(0, slash))}`;
}

/** Copies text to the clipboard and confirms with a toast. */
export async function copyText(text: string, what: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    showToast(`${what} copied`, 'info');
    return true;
  } catch {
    showToast(`Couldn't copy the ${what.toLowerCase()}`);
    return false;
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
