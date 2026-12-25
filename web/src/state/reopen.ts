// What's open is remembered for each folder (by the server): the files in their tabs, the
// one shown, and in each the test case picked and the STDIN text. A reload, a restart or
// coming back to the folder brings it back; run results don't come back.
import * as api from '../api/client';
import type { OpenFile, OpenFiles, Workspace } from '../api/types';
import { store } from './appState';
import { onStdinEdit, stdinOf, takeStdin } from './stdin';
import { reopenFiles } from './tabs';
import { onCasesChange, pickCaseAt, pickedCaseAt } from './testcases';

const SAVE_DELAY = 400;
/** The largest STDIN text kept with a file (MaxSavedStdin in internal/api/state.go). */
const MAX_STDIN_BYTES = 64 << 10;

/** The folder whose open files were put back ("" = temporary files): only then are changes saved. */
let restoredFor: string | null = null;
/** Switching folders: the tabs closing on the way out aren't saved as that folder's. */
let switching = false;
let timer: ReturnType<typeof setTimeout> | undefined;
let lastSaved = '';

const keyOf = (ws: Workspace): string => (ws.temporary ? '' : ws.root);
const encoder = new TextEncoder();

function openNow(): OpenFiles {
  const { tabs, activePath } = store.get();
  const files = tabs
    .filter((t) => t.status !== 'error')
    .map((t) => {
      const f: OpenFile = { path: t.path };
      const position = pickedCaseAt(t.path);
      if (position > 0) f.case = position;
      const stdin = stdinOf(t.path);
      if (stdin && encoder.encode(stdin).length <= MAX_STDIN_BYTES) f.stdin = stdin;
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
  const open = openNow();
  const text = JSON.stringify(open);
  if (text === lastSaved) return;
  lastSaved = text;
  store.set({ openFiles: { ...store.get().openFiles, [key]: open } });
  void api.patchState({ openFiles: { [key]: open } }).catch(() => {}); // a convenience only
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
  if (saved) {
    takeStdin(Object.fromEntries(saved.files.filter((f) => f.stdin).map((f) => [f.path, f.stdin ?? ''])));
    for (const f of saved.files) if (f.case) pickCaseAt(f.path, f.case);
    await reopenFiles(
      saved.files.map((f) => f.path),
      saved.active || null,
    ).catch(() => {});
  }
  const now = store.get().workspace;
  if (!now || keyOf(now) !== key) return; // another folder meanwhile
  restoredFor = key;
  lastSaved = JSON.stringify(saved ?? { files: [], active: '' });
  scheduleSave(); // files gone since are left out; temporary files moved to a folder keep their tabs
}

/** Saves what's open as it changes (call once). */
export function initReopen(): void {
  store.select((s) => `${s.tabs.map((t) => `${t.path}|${t.status === 'error'}`).join('\n')}\u0000${s.activePath ?? ''}`, scheduleSave);
  onCasesChange((change) => {
    if (change.kind === 'cases') scheduleSave();
  });
  onStdinEdit(scheduleSave);
}
