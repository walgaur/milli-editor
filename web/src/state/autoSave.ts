// Autosave (Settings → Editor → Autosave): edited files are saved by themselves, a moment
// after the last change ("delay") or when focus moves to another file, tab or window
// ("focus"). Leaving the page (hiding the tab, switching windows) saves at once with
// either. A file whose disk copy changed (the conflict notice) or was deleted isn't saved
// by itself: what to keep is the person's choice.

import { activeFile, fileAt, fileById, store } from './appState';
import { saveFile } from './codeFiles';
import { onDocumentEdit } from './documents';
import { leftEditor } from './oneEditor';

/** Saves waiting for the delay, by the file's id. */
const timers = new Map<string, ReturnType<typeof setTimeout>>();
/** Files whose autosave failed (Milli couldn't be reached). */
const failed = new Set<string>();

function mode(): 'off' | 'delay' | 'focus' {
  return store.get().settings.editor.autoSave;
}

/** Saves a file now, if it has unsaved edits autosave may save. */
async function saveIfEdited(id: string): Promise<void> {
  clearTimeout(timers.get(id));
  timers.delete(id);
  failed.delete(id);
  const file = fileById(id);
  if (file?.status !== 'ready' || !file.dirty || file.deletedOnDisk || file.notice === 'conflict') return;
  if (store.get().signedOut || leftEditor()) return; // the save would be refused
  if (!(await saveFile(file.path))) failed.add(id);
}

/** Milli answers again: saves the files whose autosave failed meanwhile. */
export async function retryAutoSaves(): Promise<void> {
  if (mode() !== 'off') await Promise.all([...failed].map(saveIfEdited));
}

/** Saves every file with unsaved edits (leaving the page, or "focus" leaving the window). */
function saveAll(): void {
  if (mode() === 'off') return;
  for (const file of store.get().files) void saveIfEdited(file.id);
}

/** Starts autosaving (call once, when the page is built). */
export function initAutoSave(): void {
  onDocumentEdit((path) => {
    const id = fileAt(path)?.id;
    if (!id || mode() !== 'delay') return;
    clearTimeout(timers.get(id));
    timers.set(
      id,
      setTimeout(() => void saveIfEdited(id), store.get().settings.editor.autoSaveDelay),
    );
  });
  // "focus": another file or tab chosen saves the one left.
  store.select(
    () => activeFile()?.id,
    (_, previous) => {
      if (previous && mode() === 'focus') void saveIfEdited(previous);
    },
  );
  // Turned off: nothing waiting is saved after all.
  store.select(
    (s) => s.settings.editor.autoSave,
    (m) => {
      if (m === 'off') {
        for (const t of timers.values()) clearTimeout(t);
        timers.clear();
      }
    },
  );
  window.addEventListener('blur', saveAll);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') saveAll();
  });
}
