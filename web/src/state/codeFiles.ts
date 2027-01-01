// The files open in the editor: opening, saving, closing, and what happens when they change on
// disk. (files.ts tells the rest of the page what moved, closed or went.)
import * as api from '../api/client';
import { ErrorCode, type FileContent, NO_FILE } from '../api/types';
import { basename, isWithin, replacePrefix } from '../util/paths';
import { type CodeFile, fileAt, showToast, store, updateFile } from './appState';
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
export function isUnsaved(file: CodeFile): boolean {
  return file.dirty || file.deletedOnDisk;
}

export function hasUnsavedFiles(): boolean {
  return store.get().files.some(isUnsaved);
}

function newFile(path: string): CodeFile {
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

export function activateFile(path: string): void {
  if (fileAt(path)) store.set({ activePath: path });
}

/** Opens a file in a tab, or focuses it if it is already open. */
export async function openFile(path: string): Promise<void> {
  if (fileAt(path)) {
    activateFile(path);
    return;
  }
  store.update((s) => ({ files: [...s.files, newFile(path)], activePath: path }));
  await loadFile(path);
}

/**
 * Opens files in tabs after the open ones and shows `active` (what was open before a
 * reload). Files that can't be opened any more are left out, without a word.
 */
export async function reopenFiles(paths: string[], active: string | null): Promise<void> {
  const fresh = paths.filter((p, i) => !fileAt(p) && paths.indexOf(p) === i);
  const show = active && (fileAt(active) || fresh.includes(active)) ? active : null;
  store.update((s) => ({ files: [...s.files, ...fresh.map(newFile)], activePath: show ?? s.activePath ?? fresh[0] ?? null }));
  await Promise.all(fresh.map(loadFile));
  for (const p of fresh) if (fileAt(p)?.status === 'error') removeFile(p);
}

async function loadFile(path: string): Promise<void> {
  try {
    const disk = await api.readFile(path);
    if (!fileAt(path)) return; // closed while loading
    createDocument(path, disk.content, highlightLanguageId(path));
    updateFile(path, { status: 'ready', message: '', diskVersion: disk.version, deletedOnDisk: false, dirty: false });
  } catch (err) {
    if (!fileAt(path)) return;
    if (api.isApiError(err, ErrorCode.BinaryFile)) {
      updateFile(path, { status: 'binary', message: "Binary file — can't be opened" });
    } else if (api.isApiError(err, ErrorCode.FileTooLarge)) {
      updateFile(path, { status: 'too_large', message: err.message || 'File is larger than 5 MB and cannot be opened.' });
    } else {
      updateFile(path, { status: 'error', message: `Couldn't open file: ${api.errorMessage(err)}` });
    }
  }
}

/** Each file's save on its way, and the one asked for meanwhile (it goes once that's done). */
const saving = new Map<string, Promise<boolean>>();
const saveNext = new Map<string, Promise<boolean>>();

/**
 * Saves a file to disk. With `force` the conflict check is skipped (overwrite).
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
  const file = fileAt(path);
  if (file?.status !== 'ready') return false;
  const content = getContent(path) ?? '';
  updateFile(path, { saving: true });
  try {
    const res = await api.saveFile({
      path,
      content,
      // A file that was deleted may have come back with something else in it.
      baseVersion: force ? '' : file.deletedOnDisk ? NO_FILE : file.diskVersion || NO_FILE,
    });
    updateFile(path, { saving: false, diskVersion: res.version, deletedOnDisk: false, notice: null });
    markSaved(path, content); // edits made during the save stay unsaved
    return true;
  } catch (err) {
    updateFile(path, { saving: false });
    if (api.isApiError(err, ErrorCode.Conflict)) {
      // Nothing typed here (Run saves a file shown as deleted): just show what's there now.
      if (fileAt(path)?.dirty) updateFile(path, { notice: 'conflict' });
      else void checkDiskChange(path);
    } else if (api.isApiError(err, ErrorCode.ReadOnly)) {
      // The notice bar says it, once: autosave tries again after every change. A file not
      // shown (autosave as it's left) has no bar.
      const told = fileAt(path)?.notice === 'readonly';
      updateFile(path, { notice: 'readonly' });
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

/** Closes a file without prompting; the one beside it is shown in its place. */
function removeFile(path: string): void {
  fileClosed(path); // stops its program, drops its output, STDIN and test case results
  disposeDocument(path);
  store.update((s) => {
    const index = s.files.findIndex((f) => f.path === path);
    const files = s.files.filter((f) => f.path !== path);
    let activePath = s.activePath;
    if (activePath === path) {
      const next = files[Math.min(index, files.length - 1)];
      activePath = next ? next.path : null;
    }
    return { files, activePath };
  });
}

/** Closes a file, asking Save / Don't Save / Cancel for unsaved changes. Returns false if cancelled. */
export async function closeFile(path: string): Promise<boolean> {
  return closeFiles([path]);
}

/**
 * Asks about every unsaved file of these, then saves the ones to save. Returns false on a
 * Cancel (nothing was saved then) or when a save failed. Nothing is closed here.
 */
export async function readyToClose(paths: string[]): Promise<boolean> {
  const discard = new Set<string>();
  const unsaved = (path: string): boolean => {
    const file = fileAt(path);
    return file?.status === 'ready' && isUnsaved(file) && !discard.has(path);
  };
  // Again after the saves: more may have been typed meanwhile.
  for (;;) {
    await Promise.all(paths.map((p) => saving.get(p)));
    if (!paths.some(unsaved)) return true;
    const save: string[] = [];
    for (const path of paths) {
      if (!unsaved(path)) continue;
      activateFile(path);
      const choice = await askSaveChanges(basename(path));
      if (choice === 'cancel') return false;
      if (choice === 'save') save.push(path);
      else discard.add(path);
    }
    for (const path of save) {
      if (!unsaved(path) || (await saveFile(path))) continue; // autosaved meanwhile, or saved now
      activateFile(path);
      return false;
    }
  }
}

/** Closes every file, prompting for unsaved ones. Returns false if the user cancelled. */
export function closeAllFiles(): Promise<boolean> {
  return closeFiles(store.get().files.map((f) => f.path));
}

/** Closes these files, prompting for unsaved ones first; a Cancel closes none (false). */
export async function closeFiles(paths: string[]): Promise<boolean> {
  if (!(await readyToClose(paths))) return false;
  for (const path of paths) if (fileAt(path)) removeFile(path);
  return true;
}

/** Closes the files at or under `path` ("" = all) without prompting: the person was asked already. */
export function discardFilesWithin(path: string): void {
  for (const file of store.get().files) {
    if (isWithin(file.path, path)) removeFile(file.path);
  }
}

/** The open files follow the rename of a file or folder from `from` to `to`. */
export function renameFiles(from: string, to: string): void {
  const moved = store.get().files.filter((f) => isWithin(f.path, from));
  if (moved.length === 0) return;
  for (const file of moved) renameDocument(file.path, replacePrefix(file.path, from, to));
  store.update((s) => ({
    files: s.files.map((f) => (isWithin(f.path, from) ? { ...f, path: replacePrefix(f.path, from, to), deletedOnDisk: false } : f)),
    activePath: s.activePath !== null && isWithin(s.activePath, from) ? replacePrefix(s.activePath, from, to) : s.activePath,
  }));
  // A new extension is a new language: a.txt renamed to a.cpp is highlighted as C++.
  for (const file of moved) {
    const path = replacePrefix(file.path, from, to);
    setDocumentLanguage(path, highlightLanguageId(path));
  }
}

/** Replaces the editor's content with what's on disk. */
export async function reloadFromDisk(path: string): Promise<void> {
  const file = fileAt(path);
  if (!file) return;
  if (file.status !== 'ready') {
    updateFile(path, { status: 'loading', message: '' });
    await loadFile(path);
    return;
  }
  try {
    const disk = await api.readFile(path);
    replaceContent(path, disk.content);
    updateFile(path, { diskVersion: disk.version, deletedOnDisk: false, notice: null });
  } catch (err) {
    showToast(`Couldn't load ${basename(path)} from disk: ${api.errorMessage(err)}`);
  }
}

/** Keeps the editor content and rebases it on the current disk version. */
export async function keepMine(path: string): Promise<void> {
  try {
    const disk = await api.readFile(path);
    updateFile(path, { diskVersion: disk.version, deletedOnDisk: false, notice: null });
  } catch (err) {
    if (api.isApiError(err, ErrorCode.NotFound)) {
      updateFile(path, { deletedOnDisk: true, notice: null });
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
  const file = fileAt(path);
  if (!file || file.status === 'loading') return;
  if (file.status !== 'ready') {
    await reloadFromDisk(path);
    return;
  }
  const check = ++checks;
  latestCheck.set(path, check);
  let disk: FileContent | undefined;
  try {
    // Only if it differs from what's here (a file shown as deleted is read whole).
    disk = file.deletedOnDisk ? await api.readFile(path) : await api.readFileIfChanged(path, file.diskVersion);
    if (latestCheck.get(path) !== check) return; // a newer read decides
  } catch (err) {
    if (latestCheck.get(path) !== check) return;
    latestCheck.delete(path);
    // Gone: marked here too, as after a resync no delete event follows. Unreadable: kept.
    if (api.isApiError(err, ErrorCode.NotFound)) markDeletedOnDisk(path);
    return;
  }
  latestCheck.delete(path);
  const current = fileAt(path);
  if (current?.status !== 'ready') return;
  if (!disk || (disk.version === current.diskVersion && !current.deletedOnDisk)) return; // e.g. our own save

  if (getContent(path) === disk.content) {
    // Same content (our own save, or an identical external write): just rebase.
    updateFile(path, { diskVersion: disk.version, deletedOnDisk: false, notice: null });
    markSaved(path);
  } else if (!current.dirty) {
    replaceContent(path, disk.content);
    updateFile(path, { diskVersion: disk.version, deletedOnDisk: false, notice: null });
  } else {
    updateFile(path, { deletedOnDisk: false, notice: 'external' });
  }
}

/** Checks the open files at or under `path`, created or changed on disk: a folder that's back brings its files. */
export function checkFilesWithin(path: string): void {
  for (const file of store.get().files) if (isWithin(file.path, path)) void checkDiskChange(file.path);
}

/** Marks open files at or under `path` as deleted on disk (content is kept). */
export function markDeletedOnDisk(path: string): void {
  for (const p of latestCheck.keys()) if (isWithin(p, path)) latestCheck.delete(p); // read before it was deleted
  store.update((s) => ({
    files: s.files.map((f) => (isWithin(f.path, path) && f.status === 'ready' ? { ...f, deletedOnDisk: true, notice: null } : f)),
  }));
}

/**
 * Opens a file with unsaved edits brought over from the page that had the editor
 * (oneEditor). `baseVersion` is the disk version they were made on ("" = the file was
 * deleted there): if the file changed since, a notice says so and saving asks first.
 * Returns false if it couldn't be opened, or the file was already edited here.
 */
export async function openWithEdits(path: string, content: string, baseVersion: string): Promise<boolean> {
  const existing = fileAt(path);
  if (existing && (existing.status !== 'ready' || existing.dirty)) return false;
  let disk: FileContent | null = null;
  try {
    disk = await api.readFile(path);
  } catch (err) {
    if (!api.isApiError(err, ErrorCode.NotFound)) return false;
  }
  const onDisk = disk?.content ?? '';
  if (fileAt(path)) {
    replaceContent(path, onDisk);
  } else {
    store.update((s) => ({ files: [...s.files, newFile(path)] }));
    createDocument(path, onDisk, highlightLanguageId(path));
  }
  setEditedContent(path, content);
  const changedSince = disk !== null && baseVersion !== '' && disk.version !== baseVersion && content !== onDisk;
  updateFile(path, {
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
