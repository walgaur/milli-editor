// Reacts to workspace change events pushed by the server (on the page's event stream).
import type { FSEvent } from '../api/types';
import { dirname } from '../util/paths';
import { getTab } from './appState';
import { checkDiskChange, markDeletedOnDisk } from './tabs';
import { refreshDir } from './workspace';

const TREE_REFRESH_DELAY_MS = 120;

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
  switch (event.type) {
    case 'created':
      scheduleTreeRefresh(dirname(event.path));
      if (getTab(event.path)) void checkDiskChange(event.path);
      break;
    case 'changed':
      if (getTab(event.path)) void checkDiskChange(event.path);
      break;
    case 'deleted':
      scheduleTreeRefresh(dirname(event.path));
      markDeletedOnDisk(event.path);
      break;
    case 'renamed':
      if (event.oldPath !== undefined) {
        scheduleTreeRefresh(dirname(event.oldPath));
        markDeletedOnDisk(event.oldPath);
      }
      scheduleTreeRefresh(dirname(event.path));
      if (getTab(event.path)) void checkDiskChange(event.path);
      break;
  }
}
