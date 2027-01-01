// What's open is remembered for each folder (by the server): the files, which pane shows which,
// the current one, the test case picked in each, and each one's STDIN text (saved on its own as
// it's typed, so a save stays small however many tabs are open). A reload, a restart or
// coming back to the folder brings it back; run results don't come back.
import * as api from '../api/client';
import type { OpenFile, OpenFiles, Workspace } from '../api/types';
import { overTestLimit } from '../util/size';
import { fileAt, showToast, store } from './appState';
import { reopenFiles } from './codeFiles';
import { holdDock, savePanes } from './dock';
import { onStdinEdit, onStdinTaken, stdinOf, takeStdin } from './stdin';
import { onCasesChange, pickCaseAt, pickedCaseAt } from './testcases';

const SAVE_DELAY = 400;
/** The folder whose open files were put back ("" = temporary files): only then are changes saved. */
let restoredFor: string | null = null;
/** Switching folders: the tabs closing on the way out aren't saved as that folder's. */
let switching = false;
let timer: ReturnType<typeof setTimeout> | undefined;
let lastSaved = '';

const keyOf = (ws: Workspace): string => (ws.temporary ? '' : ws.root);

/** Files whose STDIN text changed since it was saved (too long to save, too: until it's shorter). */
const stdinChanged = new Set<string>();

function openNow(): OpenFiles {
  const { files: open, activePath } = store.get();
  const files = open
    .filter((f) => f.status !== 'error')
    .map(({ path }) => {
      const saved: OpenFile = { path };
      const position = pickedCaseAt(path);
      if (position > 0) saved.case = position;
      return saved;
    });
  return { files, active: activePath && files.some((f) => f.path === activePath) ? activePath : '', panes: savePanes() };
}

function current(): string | null {
  const ws = store.get().workspace;
  return !switching && ws && restoredFor === keyOf(ws) ? restoredFor : null;
}

function scheduleSave(): void {
  if (current() === null) return;
  clearTimeout(timer);
  timer = setTimeout(() => void saveNow(), SAVE_DELAY);
}

async function saveNow(): Promise<void> {
  clearTimeout(timer);
  timer = undefined;
  const key = current();
  if (key === null) return;
  const stdin = saveStdin(key);
  const open = openNow();
  const text = JSON.stringify(open);
  if (text === lastSaved) return stdin;
  lastSaved = text;
  store.set({ openFiles: { ...store.get().openFiles, [key]: open } });
  const files = api.patchState({ openFiles: { [key]: open } }).catch(() => {
    if (lastSaved === text) lastSaved = ''; // not saved: the next change sends it all again
  });
  await Promise.all([stdin, files]);
}

/** Sends the STDIN texts changed: each file's on its own. */
async function saveStdin(key: string): Promise<void> {
  const sent: Promise<void>[] = [];
  for (const path of [...stdinChanged]) {
    const text = stdinOf(path);
    if (fileAt(path) && overTestLimit(text)) continue; // not kept until it's shorter (its box shows it)
    stdinChanged.delete(path);
    if (!fileAt(path)) continue; // closed: its text goes with its tab
    sent.push(
      api.saveStdin({ folder: key, path, text }).catch((err: unknown) => {
        if (current() !== key) return; // another folder is open now
        stdinChanged.add(path); // sent again with the next change, or once Milli answers again
        showToast(`Couldn't keep the STDIN text: ${api.errorMessage(err)}`);
      }),
    );
  }
  await Promise.all(sent);
}

/** Whether a STDIN text is held up: not just waiting for its moment, but too long, or its save failed. */
export function stdinHeldUp(): boolean {
  return [...stdinChanged].some((path) => fileAt(path) && (timer === undefined || overTestLimit(stdinOf(path))));
}

/** Sends what isn't saved yet (the page is going away, or Milli answers again). */
export async function flushOpenFiles(): Promise<void> {
  if (timer !== undefined || stdinChanged.size > 0 || lastSaved === '') await saveNow();
}

/**
 * Runs a switch to another folder, once what's open is saved: the tabs it closes stay
 * remembered for the folder being left. Whatever happens (a Cancel too), what's open then is saved for the folder open then.
 */
export async function switchingFolders<T>(run: () => Promise<T>): Promise<T> {
  await flushOpenFiles();
  switching = true;
  holdDock(true); // nor are they a change of the layout
  try {
    return await run();
  } finally {
    switching = false;
    holdDock(false);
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
    reopenFiles(
      (saved?.files ?? []).map((f) => f.path),
      saved?.active || null,
      saved?.panes,
    ).catch(() => {}),
    stdin,
  ]);
  const now = store.get().workspace;
  if (!now || keyOf(now) !== key) return; // another folder meanwhile
  restoredFor = key;
  lastSaved = JSON.stringify(saved ?? { files: [], active: '' });
  // Files gone since are left out; tabs kept from elsewhere (temporary files moved to a
  // folder, a page handed over) save their texts here.
  stdinChanged.clear();
  for (const f of store.get().files) if (stdinOf(f.path) !== (texts[f.path] ?? '')) stdinChanged.add(f.path);
  scheduleSave();
}

function stdinEdited(path: string): void {
  stdinChanged.add(path);
  scheduleSave();
}

/** Saves what's open as it changes (call once). */
export function initReopen(): void {
  store.select((s) => `${s.files.map((f) => `${f.path}|${f.status === 'error'}`).join('\n')}\u0000${s.activePath ?? ''}`, scheduleSave);
  store.select((s) => s.dock.panes, scheduleSave);
  onCasesChange((change) => {
    if (change.kind === 'cases') scheduleSave();
  });
  onStdinEdit(stdinEdited);
  onStdinTaken(() => {
    for (const f of store.get().files) stdinChanged.add(f.path);
    scheduleSave();
  });
}
