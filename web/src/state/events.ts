// Reacts to workspace change events pushed by the server (on the page's event stream).
import type { FSEvent } from '../api/types';
import { dirname, isWithin } from '../util/paths';
import { store } from './appState';
import { checkDiskChange, checkFilesWithin, markDeletedOnDisk } from './codeFiles';
import { savesHeld } from './holdSaves';
import { casesChangedOnDisk } from './testcases';
import { refreshDir } from './workspace';

const TREE_REFRESH_DELAY_MS = 120;
const CASES_RELOAD_DELAY_MS = 150;

/** Milli's folder in the open folder: the test cases (.milli/tests), hidden in the tree. */
const MILLI_DIR = '.milli';

let casesTimer: ReturnType<typeof setTimeout> | undefined;

/** Test case files changed on disk (a git pull, an edit by hand): read them again, once per batch. */
function scheduleCasesReload(): void {
  if (casesTimer !== undefined) return;
  casesTimer = setTimeout(() => {
    casesTimer = undefined;
    casesChangedOnDisk();
  }, CASES_RELOAD_DELAY_MS);
}

const pendingDirs = new Set<string>();
let refreshTimer: ReturnType<typeof setTimeout> | undefined;

function scheduleTreeRefresh(dir: string): void {
  pendingDirs.add(dir);
  if (refreshTimer !== undefined) return;
  refreshTimer = setTimeout(() => {
    refreshTimer = undefined;
    const dirs = [...pendingDirs];
    pendingDirs.clear();
    for (const d of dirs) void refreshDir(d);
  }, TREE_REFRESH_DELAY_MS);
}

/** A file change from the page's event stream. */
export function handleFSEvent(event: FSEvent): void {
  if (event.path === MILLI_DIR || event.path.startsWith(`${MILLI_DIR}/`)) scheduleCasesReload();
  switch (event.type) {
    case 'created':
      scheduleTreeRefresh(dirname(event.path));
      // A folder deleted and made again (a git checkout does this) says only this about what's in it.
      for (const dir of Object.keys(store.get().tree.children)) if (isWithin(dir, event.path)) scheduleTreeRefresh(dir);
      checkFilesWithin(event.path);
      break;
    case 'changed':
      checkFilesWithin(event.path);
      break;
    case 'deleted': {
      scheduleTreeRefresh(dirname(event.path));
      // While a rename is on its way this may be the old name, which isn't a deletion: looked at after.
      const held = savesHeld();
      if (held) void held.then(() => checkFilesWithin(event.path));
      else markDeletedOnDisk(event.path);
      break;
    }
    case 'resync':
      for (const dir of Object.keys(store.get().tree.children)) scheduleTreeRefresh(dir);
      for (const file of store.get().files) void checkDiskChange(file.path);
      scheduleCasesReload();
      break;
  }
}
