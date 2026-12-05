// The page's one connection for live updates: file changes, the runs in progress, system
// usage (only while shown) and this page's runs' output. Browsers allow only 6 connections
// per http:// server, shared by every tab, so everything goes over this single stream.
import * as api from '../api/client';
import { store } from './appState';
import { handleFSEvent } from './events';
import { applyGitStatus } from './git';
import { dispatchRunEvent, reconcileRuns } from './run';
import { applyRunList } from './runsFeed';
import { applySystemSample, systemPaused, systemStreamError, systemWanted } from './system';

/** What the stream tells about the editor being open in one place at a time (oneEditor). */
export interface EditorEvents {
  taken: () => void;
  handoff: () => void;
}

let close: (() => void) | null = null;
let withSystem = false;
let failed = false;
let editor: EditorEvents = { taken: () => {}, handoff: () => {} };

function connect(): void {
  close?.();
  withSystem = systemWanted();
  close = api.openPageEvents(withSystem, {
    fs: handleFSEvent,
    runs: applyRunList,
    system: applySystemSample,
    git: applyGitStatus,
    run: dispatchRunEvent,
    taken: () => editor.taken(),
    handoff: () => editor.handoff(),
    open: () => {
      if (failed) {
        failed = false;
        // Reconnected: queued run events arrive first; then end runs the server lost.
        setTimeout(() => void reconcileRuns(), 2000);
      }
    },
    error: () => {
      failed = true;
      if (withSystem) systemStreamError();
    },
  });
}

/** Reconnects when system usage is turned on or off, or the page is shown or hidden. */
function update(): void {
  if (!close || systemWanted() === withSystem) return;
  if (withSystem) systemPaused();
  connect(); // runs keep going: the server holds their events through a short reconnect
}

/** Opens the stream (after the initial data and settings are loaded). */
export function startPageEvents(events: EditorEvents): void {
  if (close) return;
  editor = events;
  connect();
  store.select(
    (s) => s.settings.editor.showSystemUsage,
    () => update(),
  );
  document.addEventListener('visibilitychange', update);
}

/** Closes the stream for good (the editor moved to another page). */
export function stopPageEvents(): void {
  close?.();
  close = null;
}
