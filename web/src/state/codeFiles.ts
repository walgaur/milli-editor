// The files open in the editor: opening, saving, closing, and what happens when they change on
// disk. (files.ts tells the rest of the page what moved, closed or went; where their tabs are is
// dock.ts's. Every open file has one at least.)
import * as api from '../api/client';
import { ErrorCode, type FileContent, NO_FILE } from '../api/types';
import type { Held, Target } from '../dock/aim';
import type { FileKey, TabKey } from '../dock/layout';
import { basename, isWithin, replacePrefix } from '../util/paths';
import { type CodeFile, fileAt, fileById, showToast, store, updateFile } from './appState';
import { dropFile, dropFiles, dropTabs, filesOnlyIn, isVisible, restorePanes, showFile } from './dock';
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
import { savesHeld } from './holdSaves';
import { highlightLanguageId } from './languages';
import { askSaveChanges } from './prompts';

/** Unsaved = edited in the editor, or the file vanished from disk while open. */
export function isUnsaved(file: CodeFile): boolean {
  return file.dirty || file.deletedOnDisk;
}

export function hasUnsavedFiles(): boolean {
  return store.get().files.some(isUnsaved);
}

let opened = 0;

function newFile(path: string): CodeFile {
  return {
    id: `f${++opened}`,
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

/** Shows an open file and makes it the current one. */
export function activateFile(path: string): void {
  const file = fileAt(path);
  if (file) showFile(file.id);
}

function addFiles(files: CodeFile[]): void {
  store.update((s) => ({ files: [...s.files, ...files] }));
}

/** Opens a file in a tab, or shows it if it is already open. */
export function openFile(path: string): Promise<void> {
  return openWith(path, showFile);
}

/** Opens a file dragged out of Files where it was dropped; open already, it gets another view there. */
export function openFileAt(path: string, held: Held, to: Target): Promise<void> {
  return openWith(path, (id) => dropFile(id, held, to));
}

async function openWith(path: string, show: (id: FileKey) => void): Promise<void> {
  const open = fileAt(path);
  const file = open ?? newFile(path);
  if (!open) addFiles([file]);
  show(file.id);
  if (!open) await loadFile(file.id);
}

/**
 * Opens files beside the open ones, each where it was (`panes`, from savePanes), and shows
 * `active`: what was open before a reload. Files that can't be opened any more are left out,
 * without a word.
 */
export async function reopenFiles(paths: string[], active: string | null, panes: string | undefined): Promise<void> {
  const fresh = paths.filter((p, i) => !fileAt(p) && paths.indexOf(p) === i).map(newFile);
  addFiles(fresh);
  restorePanes(panes, active);
  await Promise.all(fresh.map((f) => loadFile(f.id)));
  removeFiles(fresh.map((f) => f.id).filter((id) => fileById(id)?.status === 'error'));
}

async function loadFile(id: string): Promise<void> {
  const asked = fileById(id)?.path;
  if (asked === undefined) return;
  let path: string | undefined;
  try {
    const disk = await api.readFile(asked);
    path = fileById(id)?.path;
    if (path === undefined) return; // closed while loading
    createDocument(path, disk.content, highlightLanguageId(path));
    updateFile(path, { status: 'ready', message: '', diskVersion: disk.version, deletedOnDisk: false, dirty: false });
  } catch (err) {
    path = fileById(id)?.path;
    if (path === undefined) return;
    if (path !== asked) return loadFile(id); // renamed while loading
    if (api.isApiError(err, ErrorCode.BinaryFile)) {
      updateFile(path, { status: 'binary', message: "Binary file — can't be opened" });
    } else if (api.isApiError(err, ErrorCode.FileTooLarge)) {
      updateFile(path, { status: 'too_large', message: err.message || 'File is larger than 5 MB and cannot be opened.' });
    } else {
      updateFile(path, { status: 'error', message: `Couldn't open file: ${api.errorMessage(err)}` });
    }
  }
}

/** Each file's save on its way, and the one asked for meanwhile (it goes once that's done), by its id. */
const saving = new Map<string, Promise<boolean>>();
const saveNext = new Map<string, Promise<boolean>>();

/**
 * Saves a file to disk. With `force` the conflict check is skipped (overwrite).
 * Returns true on success. Asked while a save of the file is on its way, it saves once more
 * after that one, so edits typed meanwhile aren't dropped (repeated asks share that save).
 */
export async function saveFile(path: string, force = false): Promise<boolean> {
  const file = fileAt(path);
  return file ? saveById(file.id, force) : false;
}

function saveById(id: string, force: boolean): Promise<boolean> {
  const running = saving.get(id);
  if (running) {
    let next = saveNext.get(id);
    if (!next) {
      next = running.then(() => {
        saveNext.delete(id);
        return saveById(id, force);
      });
      saveNext.set(id, next);
    }
    return next;
  }
  const save = saveNow(id, force).finally(() => saving.delete(id));
  saving.set(id, save);
  return save;
}

/** The saves on their way at or under `path`. A rename waits for them. */
export function savesWithin(path: string): Promise<unknown>[] {
  return store.get().files.flatMap((f) => (isWithin(f.path, path) ? (saving.get(f.id) ?? []) : []));
}

async function saveNow(id: string, force: boolean): Promise<boolean> {
  for (let held = savesHeld(); held; held = savesHeld()) await held;
  const file = fileById(id); // closed meanwhile, perhaps, or renamed
  if (file?.status !== 'ready') return false;
  const { path } = file; // stays so until the save is done: a rename waits for it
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
      if (!told && !isVisible(path)) showToast(`${basename(path)} is read-only, so your changes aren't saved.`);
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

/** Closes files without prompting, with every tab they have. */
function removeFiles(ids: readonly FileKey[]): void {
  const paths = ids.flatMap((id) => fileById(id)?.path ?? []);
  if (paths.length === 0) return;
  for (const path of paths) fileClosed(path); // stops its program, drops its output, STDIN and test case results
  dropFiles(ids);
  store.update((s) => ({ files: s.files.filter((f) => !ids.includes(f.id)) }));
  for (const path of paths) disposeDocument(path); // last: no view shows it any more
}

/** Closes a file, asking Save / Don't Save / Cancel for unsaved changes. Returns false if cancelled. */
export async function closeFile(path: string): Promise<boolean> {
  return closeFiles([path]);
}

const idsOf = (paths: string[]): FileKey[] => paths.flatMap((p) => fileAt(p)?.id ?? []);

/**
 * Asks about every unsaved file of these, then saves the ones to save. Returns false on a
 * Cancel (nothing was saved then) or when a save failed. Nothing is closed here.
 */
export async function readyToClose(paths: string[]): Promise<boolean> {
  const ids = idsOf(paths);
  const discard = new Set<string>();
  const unsaved = (id: string): CodeFile | null => {
    const file = fileById(id);
    return file?.status === 'ready' && isUnsaved(file) && !discard.has(id) ? file : null;
  };
  // Again after the saves: more may have been typed meanwhile.
  for (;;) {
    await Promise.all(ids.map((id) => saving.get(id)));
    if (!ids.some(unsaved)) return true;
    const save: string[] = [];
    for (const id of ids) {
      const file = unsaved(id);
      if (!file) continue;
      activateFile(file.path);
      const choice = await askSaveChanges(basename(file.path));
      if (choice === 'cancel') return false;
      if (choice === 'save') save.push(id);
      else discard.add(id);
    }
    for (const id of save) {
      if (!unsaved(id) || (await saveById(id, false))) continue; // autosaved meanwhile, or saved now
      const file = fileById(id);
      if (file) activateFile(file.path);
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
  const ids = idsOf(paths);
  if (!(await readyToClose(paths))) return false;
  removeFiles(ids);
  return true;
}

/**
 * Closes tabs. A file closes with the last tab that shows its text, and only then is it asked
 * about; a Cancel closes none (false).
 */
export async function closeTabs(tabs: readonly TabKey[]): Promise<boolean> {
  const closing = filesOnlyIn(tabs).flatMap((id) => fileById(id)?.path ?? []);
  if (!(await closeFiles(closing))) return false;
  dropTabs(tabs);
  return true;
}

/** Closes the files at or under `path` ("" = all) without prompting: the person was asked already. */
export function discardFilesWithin(path: string): void {
  removeFiles(
    store
      .get()
      .files.filter((f) => isWithin(f.path, path))
      .map((f) => f.id),
  );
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
    await loadFile(file.id);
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
    const file = newFile(path);
    addFiles([file]);
    createDocument(path, onDisk, highlightLanguageId(path));
    showFile(file.id);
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
