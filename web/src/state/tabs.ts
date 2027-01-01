// Tab lifecycle: open, save, close, and reconciliation with changes on disk.
import * as api from '../api/client';
import { ErrorCode, type FileContent, NO_FILE } from '../api/types';
import { basename, isWithin, replacePrefix } from '../util/paths';
import { getTab, showToast, store, type Tab, updateTab } from './appState';
import {
  createDocument,
  disposeDocument,
  getContent,
  markSaved,
  renameDocument,
  replaceContent,
  setDocumentLanguage,
  setEditedContent,
} from './documents';
import { fileClosed } from './files';
import { folderOpening } from './folderOpening';
import { highlightLanguageId } from './languages';
import { askSaveChanges } from './prompts';

/** Unsaved = edited in the editor, or the file vanished from disk while open. */
export function isUnsaved(tab: Tab): boolean {
  return tab.dirty || tab.deletedOnDisk;
}

export function hasUnsavedTabs(): boolean {
  return store.get().tabs.some(isUnsaved);
}

function newTab(path: string): Tab {
  return {
    path,
    status: 'loading',
    message: '',
    dirty: false,
    lineEnding: 'LF',
    indentation: { tabs: false, size: store.get().settings.editor.tabSize },
    saving: false,
    diskVersion: '',
    deletedOnDisk: false,
    notice: null,
  };
}

export function activateTab(path: string): void {
  if (getTab(path)) store.set({ activePath: path });
}

/** Opens a file in a tab, or focuses it if it is already open. */
export async function openFile(path: string): Promise<void> {
  if (getTab(path)) {
    activateTab(path);
    return;
  }
  store.update((s) => ({ tabs: [...s.tabs, newTab(path)], activePath: path }));
  await loadTab(path);
}

/**
 * Opens files in tabs after the open ones and shows `active` (what was open before a
 * reload). Files that can't be opened any more are left out, without a word.
 */
export async function reopenFiles(paths: string[], active: string | null): Promise<void> {
  const fresh = paths.filter((p, i) => !getTab(p) && paths.indexOf(p) === i);
  const show = active && (getTab(active) || fresh.includes(active)) ? active : null;
  store.update((s) => ({ tabs: [...s.tabs, ...fresh.map(newTab)], activePath: show ?? s.activePath ?? fresh[0] ?? null }));
  await Promise.all(fresh.map(loadTab));
  for (const p of fresh) if (getTab(p)?.status === 'error') removeTab(p);
}

async function loadTab(path: string): Promise<void> {
  try {
    const file = await api.readFile(path);
    if (!getTab(path)) return; // closed while loading
    createDocument(path, file.content, highlightLanguageId(path));
    updateTab(path, { status: 'ready', message: '', diskVersion: file.version, deletedOnDisk: false, dirty: false });
  } catch (err) {
    if (!getTab(path)) return;
    if (api.isApiError(err, ErrorCode.BinaryFile)) {
      updateTab(path, { status: 'binary', message: "Binary file — can't be opened" });
    } else if (api.isApiError(err, ErrorCode.FileTooLarge)) {
      updateTab(path, { status: 'too_large', message: err.message || 'File is larger than 5 MB and cannot be opened.' });
    } else {
      updateTab(path, { status: 'error', message: `Couldn't open file: ${api.errorMessage(err)}` });
    }
  }
}

/** Each file's save on its way, and the one asked for meanwhile (it goes once that's done). */
const saving = new Map<string, Promise<boolean>>();
const saveNext = new Map<string, Promise<boolean>>();

/**
 * Saves a tab to disk. With `force` the conflict check is skipped (overwrite).
 * Returns true on success. Asked while a save of the file is on its way, it saves once more
 * after that one, so edits typed meanwhile aren't dropped (repeated asks share that save).
 */
export function saveFile(path: string, force = false): Promise<boolean> {
  const running = saving.get(path);
  if (running) {
    let next = saveNext.get(path);
    if (!next) {
      next = running.then(() => {
        saveNext.delete(path);
        return saveFile(path, force);
      });
      saveNext.set(path, next);
    }
    return next;
  }
  const save = saveNow(path, force).finally(() => saving.delete(path));
  saving.set(path, save);
  return save;
}

async function saveNow(path: string, force: boolean): Promise<boolean> {
  const opening = folderOpening();
  if (opening) await opening; // closed then, or still this folder's
  const tab = getTab(path);
  if (tab?.status !== 'ready') return false;
  const content = getContent(path) ?? '';
  updateTab(path, { saving: true });
  try {
    const res = await api.saveFile({
      path,
      content,
      // A file that was deleted may have come back with something else in it.
      baseVersion: force ? '' : tab.deletedOnDisk ? NO_FILE : tab.diskVersion || NO_FILE,
    });
    updateTab(path, { saving: false, diskVersion: res.version, deletedOnDisk: false, notice: null });
    markSaved(path, content); // edits made during the save stay unsaved
    return true;
  } catch (err) {
    updateTab(path, { saving: false });
    if (api.isApiError(err, ErrorCode.Conflict)) {
      // Nothing typed here (Run saves a file shown as deleted): just show what's there now.
      if (getTab(path)?.dirty) updateTab(path, { notice: 'conflict' });
      else void checkDiskChange(path);
    } else if (api.isApiError(err, ErrorCode.ReadOnly)) {
      // The notice bar says it, once: autosave tries again after every change. A file not
      // shown (autosave as it's left) has no bar.
      const told = getTab(path)?.notice === 'readonly';
      updateTab(path, { notice: 'readonly' });
      if (!told && store.get().activePath !== path) showToast(`${basename(path)} is read-only, so your changes aren't saved.`);
    } else {
      showToast(`Couldn't save ${basename(path)}: ${api.errorMessage(err)}`);
    }
    return false;
  }
}

export function saveActive(): void {
  const path = store.get().activePath;
  if (path) void saveFile(path);
}

/** Drops a tab without prompting and picks a neighbour as the new active tab. */
function removeTab(path: string): void {
  fileClosed(path); // stops its program, drops its output, STDIN and test case results
  disposeDocument(path);
  store.update((s) => {
    const index = s.tabs.findIndex((t) => t.path === path);
    const tabs = s.tabs.filter((t) => t.path !== path);
    let activePath = s.activePath;
    if (activePath === path) {
      const next = tabs[Math.min(index, tabs.length - 1)];
      activePath = next ? next.path : null;
    }
    return { tabs, activePath };
  });
}

/** Closes a tab, asking Save / Don't Save / Cancel for unsaved changes. Returns false if cancelled. */
export async function closeTab(path: string): Promise<boolean> {
  return closeTabs([path]);
}

/**
 * Asks about every unsaved tab of these, then saves the ones to save. Returns false on a
 * Cancel (nothing was saved then) or when a save failed. Nothing is closed here.
 */
export async function readyToClose(paths: string[]): Promise<boolean> {
  const discard = new Set<string>();
  const unsaved = (path: string): boolean => {
    const tab = getTab(path);
    return tab?.status === 'ready' && isUnsaved(tab) && !discard.has(path);
  };
  // Again after the saves: more may have been typed meanwhile.
  for (;;) {
    await Promise.all(paths.map((p) => saving.get(p)));
    if (!paths.some(unsaved)) return true;
    const save: string[] = [];
    for (const path of paths) {
      if (!unsaved(path)) continue;
      activateTab(path);
      const choice = await askSaveChanges(basename(path));
      if (choice === 'cancel') return false;
      if (choice === 'save') save.push(path);
      else discard.add(path);
    }
    for (const path of save) {
      if (!unsaved(path) || (await saveFile(path))) continue; // autosaved meanwhile, or saved now
      activateTab(path);
      return false;
    }
  }
}

/** Closes every tab, prompting for unsaved ones. Returns false if the user cancelled. */
export function closeAllTabs(): Promise<boolean> {
  return closeTabs(store.get().tabs.map((t) => t.path));
}

/** Closes these tabs, prompting for unsaved ones first; a Cancel closes none (false). */
export async function closeTabs(paths: string[]): Promise<boolean> {
  if (!(await readyToClose(paths))) return false;
  for (const path of paths) if (getTab(path)) removeTab(path);
  return true;
}

/** Closes tabs at or under `path` ("" = all) without prompting: the person was asked already. */
export function discardTabsWithin(path: string): void {
  for (const tab of store.get().tabs) {
    if (isWithin(tab.path, path)) removeTab(tab.path);
  }
}

/** Re-points tabs after a rename of a file or folder from `from` to `to`. */
export function renameTabs(from: string, to: string): void {
  const moved = store.get().tabs.filter((t) => isWithin(t.path, from));
  if (moved.length === 0) return;
  for (const tab of moved) renameDocument(tab.path, replacePrefix(tab.path, from, to));
  store.update((s) => ({
    tabs: s.tabs.map((t) => (isWithin(t.path, from) ? { ...t, path: replacePrefix(t.path, from, to), deletedOnDisk: false } : t)),
    activePath: s.activePath !== null && isWithin(s.activePath, from) ? replacePrefix(s.activePath, from, to) : s.activePath,
  }));
  // A new extension is a new language: a.txt renamed to a.cpp is highlighted as C++.
  for (const tab of moved) {
    const path = replacePrefix(tab.path, from, to);
    setDocumentLanguage(path, highlightLanguageId(path));
  }
}

/** Replaces the tab's content with the disk version. */
export async function reloadFromDisk(path: string): Promise<void> {
  const tab = getTab(path);
  if (!tab) return;
  if (tab.status !== 'ready') {
    updateTab(path, { status: 'loading', message: '' });
    await loadTab(path);
    return;
  }
  try {
    const file = await api.readFile(path);
    replaceContent(path, file.content);
    updateTab(path, { diskVersion: file.version, deletedOnDisk: false, notice: null });
  } catch (err) {
    showToast(`Couldn't load ${basename(path)} from disk: ${api.errorMessage(err)}`);
  }
}

/** Keeps the editor content and rebases it on the current disk version. */
export async function keepMine(path: string): Promise<void> {
  try {
    const file = await api.readFile(path);
    updateTab(path, { diskVersion: file.version, deletedOnDisk: false, notice: null });
  } catch (err) {
    if (api.isApiError(err, ErrorCode.NotFound)) {
      updateTab(path, { deletedOnDisk: true, notice: null });
    } else {
      showToast(`Couldn't check ${basename(path)} on disk: ${api.errorMessage(err)}`);
    }
  }
}

/** Overwrites the disk file with the editor content (resolves a save conflict). */
export function overwriteDisk(path: string): void {
  void saveFile(path, true);
}

/** The latest disk check of each file: two quick writes mean two reads, and only the last counts. */
const latestCheck = new Map<string, number>();
let checks = 0;

/** Called when a file may have changed on disk (created/changed events). */
export async function checkDiskChange(path: string): Promise<void> {
  const tab = getTab(path);
  if (!tab || tab.status === 'loading') return;
  if (tab.status !== 'ready') {
    await reloadFromDisk(path);
    return;
  }
  const check = ++checks;
  latestCheck.set(path, check);
  let file: FileContent | undefined;
  try {
    // Only if it differs from what the tab has (a file shown as deleted is read whole).
    file = tab.deletedOnDisk ? await api.readFile(path) : await api.readFileIfChanged(path, tab.diskVersion);
    if (latestCheck.get(path) !== check) return; // a newer read decides
  } catch (err) {
    if (latestCheck.get(path) !== check) return;
    latestCheck.delete(path);
    // Gone: marked here too, as after a resync no delete event follows. Unreadable: kept.
    if (api.isApiError(err, ErrorCode.NotFound)) markDeletedOnDisk(path);
    return;
  }
  latestCheck.delete(path);
  const current = getTab(path);
  if (current?.status !== 'ready') return;
  if (!file || (file.version === current.diskVersion && !current.deletedOnDisk)) return; // e.g. our own save

  if (getContent(path) === file.content) {
    // Same content (our own save, or an identical external write): just rebase.
    updateTab(path, { diskVersion: file.version, deletedOnDisk: false, notice: null });
    markSaved(path);
  } else if (!current.dirty) {
    replaceContent(path, file.content);
    updateTab(path, { diskVersion: file.version, deletedOnDisk: false, notice: null });
  } else {
    updateTab(path, { deletedOnDisk: false, notice: 'external' });
  }
}

/** Checks the tabs at or under `path`, created or changed on disk: a folder that's back brings its files. */
export function checkTabsWithin(path: string): void {
  for (const tab of store.get().tabs) if (isWithin(tab.path, path)) void checkDiskChange(tab.path);
}

/** Marks tabs at or under `path` as deleted on disk (content is kept). */
export function markDeletedOnDisk(path: string): void {
  for (const p of latestCheck.keys()) if (isWithin(p, path)) latestCheck.delete(p); // read before it was deleted
  store.update((s) => ({
    tabs: s.tabs.map((t) => (isWithin(t.path, path) && t.status === 'ready' ? { ...t, deletedOnDisk: true, notice: null } : t)),
  }));
}

/**
 * Opens a file with unsaved edits brought over from the page that had the editor
 * (oneEditor). `baseVersion` is the disk version they were made on ("" = the file was
 * deleted there): if the file changed since, the tab says so and saving asks first.
 * Returns false if it couldn't be opened, or the file was already edited here.
 */
export async function openWithEdits(path: string, content: string, baseVersion: string): Promise<boolean> {
  const existing = getTab(path);
  if (existing && (existing.status !== 'ready' || existing.dirty)) return false;
  let disk: FileContent | null = null;
  try {
    disk = await api.readFile(path);
  } catch (err) {
    if (!api.isApiError(err, ErrorCode.NotFound)) return false;
  }
  const onDisk = disk?.content ?? '';
  if (getTab(path)) {
    replaceContent(path, onDisk);
  } else {
    store.update((s) => ({ tabs: [...s.tabs, newTab(path)] }));
    createDocument(path, onDisk, highlightLanguageId(path));
  }
  setEditedContent(path, content);
  const changedSince = disk !== null && baseVersion !== '' && disk.version !== baseVersion && content !== onDisk;
  updateTab(path, {
    status: 'ready',
    message: '',
    dirty: content !== onDisk,
    // Changed on disk since: keep the old version so a save is refused until the user decides.
    diskVersion: disk ? (changedSince ? baseVersion : disk.version) : '',
    deletedOnDisk: disk === null,
    notice: changedSince ? 'external' : null,
  });
  return true;
}
