// Autosave (Settings → Editor → Autosave): edited files are saved by themselves, a moment
// after the last change ("delay") or when focus moves to another file, tab or window
// ("focus"). Leaving the page (hiding the tab, switching windows) saves at once with
// either. A file whose disk copy changed (the conflict notice) or was deleted isn't saved
// by itself: what to keep is the person's choice.

import { isWithin, replacePrefix } from '../util/paths';
import { fileAt, store } from './appState';
import { saveFile } from './codeFiles';
import { onDocumentEdit } from './documents';
import { onFileClosed, onFileMoved } from './files';
import { leftEditor } from './oneEditor';

const timers = new Map<string, ReturnType<typeof setTimeout>>();
/** Files whose autosave failed (Milli couldn't be reached). */
const failed = new Set<string>();

function mode(): 'off' | 'delay' | 'focus' {
  return store.get().settings.editor.autoSave;
}

/** Saves a file now, if it has unsaved edits autosave may save. */
async function saveIfEdited(path: string): Promise<void> {
  clearTimeout(timers.get(path));
  timers.delete(path);
  failed.delete(path);
  const file = fileAt(path);
  if (file?.status !== 'ready' || !file.dirty || file.deletedOnDisk || file.notice === 'conflict') return;
  if (store.get().signedOut || leftEditor()) return; // the save would be refused
  if (!(await saveFile(path))) failed.add(path);
}

/** Milli answers again: saves the files whose autosave failed meanwhile. */
export async function retryAutoSaves(): Promise<void> {
  if (mode() !== 'off') await Promise.all([...failed].map(saveIfEdited));
}

/** Saves every file with unsaved edits (leaving the page, or "focus" leaving the window). */
function saveAll(): void {
  if (mode() === 'off') return;
  for (const file of store.get().files) void saveIfEdited(file.path);
}

/** Starts autosaving (call once, when the page is built). */
export function initAutoSave(): void {
  onDocumentEdit((path) => {
    if (mode() !== 'delay') return;
    clearTimeout(timers.get(path));
    timers.set(
      path,
      setTimeout(() => void saveIfEdited(path), store.get().settings.editor.autoSaveDelay),
    );
  });
  // "focus": another file or tab chosen saves the one left.
  store.select(
    (s) => s.activePath,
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
  // A save waiting for a renamed file waits under its new name (the delay starts again).
  onFileMoved((from, to) => {
    for (const [p, t] of [...timers]) {
      if (!isWithin(p, from)) continue;
      clearTimeout(t);
      timers.delete(p);
      const moved = replacePrefix(p, from, to);
      timers.set(
        moved,
        setTimeout(() => void saveIfEdited(moved), store.get().settings.editor.autoSaveDelay),
      );
    }
  });
  onFileClosed((path) => {
    for (const [p, t] of [...timers]) {
      if (isWithin(p, path)) {
        clearTimeout(t);
        timers.delete(p);
      }
    }
  });
  window.addEventListener('blur', saveAll);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') saveAll();
  });
}
