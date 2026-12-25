// What's open is remembered for each folder (by the server): the files in their tabs, the
// one shown, the test case picked in each, and each one's STDIN text (saved on its own as
// it's typed, so a save stays small however many tabs are open). A reload, a restart or
// coming back to the folder brings it back; run results don't come back.
import * as api from '../api/client';
import type { OpenFile, OpenFiles, Workspace } from '../api/types';
import { overTestLimit } from '../util/size';
import { getTab, store } from './appState';
import { onStdinEdit, onStdinTaken, stdinOf, takeStdin } from './stdin';
import { reopenFiles } from './tabs';
import { onCasesChange, pickCaseAt, pickedCaseAt } from './testcases';

const SAVE_DELAY = 400;
/** The folder whose open files were put back ("" = temporary files): only then are changes saved. */
let restoredFor: string | null = null;
/** Switching folders: the tabs closing on the way out aren't saved as that folder's. */
let switching = false;
let timer: ReturnType<typeof setTimeout> | undefined;
let lastSaved = '';

const keyOf = (ws: Workspace): string => (ws.temporary ? '' : ws.root);

/** Files whose STDIN text changed since it was saved. */
const stdinChanged = new Set<string>();

function openNow(): OpenFiles {
  const { tabs, activePath } = store.get();
  const files = tabs
    .filter((t) => t.status !== 'error')
    .map((t) => {
      const f: OpenFile = { path: t.path };
      const position = pickedCaseAt(t.path);
      if (position > 0) f.case = position;
      return f;
    });
  return { files, active: activePath && files.some((f) => f.path === activePath) ? activePath : '' };
}

function current(): string | null {
  const ws = store.get().workspace;
  return !switching && ws && restoredFor === keyOf(ws) ? restoredFor : null;
}

function scheduleSave(): void {
  if (current() === null) return;
  clearTimeout(timer);
  timer = setTimeout(saveNow, SAVE_DELAY);
}

function saveNow(): void {
  clearTimeout(timer);
  timer = undefined;
  const key = current();
  if (key === null) return;
  saveStdin(key);
  const open = openNow();
  const text = JSON.stringify(open);
  if (text === lastSaved) return;
  lastSaved = text;
  store.set({ openFiles: { ...store.get().openFiles, [key]: open } });
  void api.patchState({ openFiles: { [key]: open } }).catch(() => {
    if (lastSaved === text) lastSaved = ''; // not saved: the next change sends it all again
  });
}

/** Sends the STDIN texts changed: each file's on its own. */
function saveStdin(key: string): void {
  for (const path of stdinChanged) {
    stdinChanged.delete(path);
    if (!getTab(path)) continue; // closed: its text goes with its tab
    const text = stdinOf(path);
    if (overTestLimit(text)) continue; // not kept until it's shorter (its box shows it)
    void api.saveStdin({ folder: key, path, text }).catch(() => {
      stdinChanged.add(path); // not saved: sent again with the next change
    });
  }
}

/** Sends a change still waiting (the page is going away). */
export function flushOpenFiles(): void {
  if (timer !== undefined) saveNow();
}

/**
 * Runs a switch to another folder: the tabs it closes stay remembered for the folder
 * being left. Whatever happens (a Cancel too), what's open then is saved for the folder open then.
 */
export async function switchingFolders<T>(run: () => Promise<T>): Promise<T> {
  flushOpenFiles();
  switching = true;
  try {
    return await run();
  } finally {
    switching = false;
    scheduleSave();
  }
}

/** Opens again what was open in this folder (call once its tree is asked for). */
export async function restoreOpenFiles(ws: Workspace): Promise<void> {
  const key = keyOf(ws);
  restoredFor = null;
  clearTimeout(timer);
  timer = undefined;
  const saved = store.get().openFiles[key];
  let texts: Record<string, string> = {};
  const stdin = api.getStdin(key).then(
    (r) => {
      texts = r.texts ?? {};
      takeStdin(texts);
    },
    () => {},
  );
  if (saved) for (const f of saved.files) if (f.case) pickCaseAt(f.path, f.case);
  await Promise.all([
    saved
      ? reopenFiles(
          saved.files.map((f) => f.path),
          saved.active || null,
        ).catch(() => {})
      : null,
    stdin,
  ]);
  const now = store.get().workspace;
  if (!now || keyOf(now) !== key) return; // another folder meanwhile
  restoredFor = key;
  lastSaved = JSON.stringify(saved ?? { files: [], active: '' });
  // Files gone since are left out; tabs kept from elsewhere (temporary files moved to a
  // folder, a page handed over) save their texts here.
  stdinChanged.clear();
  for (const t of store.get().tabs) if (stdinOf(t.path) !== (texts[t.path] ?? '')) stdinChanged.add(t.path);
  scheduleSave();
}

function stdinEdited(path: string): void {
  stdinChanged.add(path);
  scheduleSave();
}

/** Saves what's open as it changes (call once). */
export function initReopen(): void {
  store.select((s) => `${s.tabs.map((t) => `${t.path}|${t.status === 'error'}`).join('\n')}\u0000${s.activePath ?? ''}`, scheduleSave);
  onCasesChange((change) => {
    if (change.kind === 'cases') scheduleSave();
  });
  onStdinEdit(stdinEdited);
  onStdinTaken(() => {
    for (const t of store.get().tabs) stdinChanged.add(t.path);
    scheduleSave();
  });
}
