// The page's one connection for live updates: file changes, the runs in progress, system
// usage (only while shown) and this page's runs' output. Browsers allow only 6 connections
// per http:// server, shared by every tab, so everything goes over this single stream.
import * as api from '../api/client';
import { store } from './appState';
import { handleFSEvent } from './events';
import { dispatchRunEvent, reconcileRuns } from './run';
import { applyRunList } from './runsFeed';
import { applySystemSample, systemPaused, systemStreamError, systemWanted } from './system';

let close: (() => void) | null = null;
let withSystem = false;
let failed = false;

function connect(): void {
  close?.();
  withSystem = systemWanted();
  close = api.openPageEvents(withSystem, {
    fs: handleFSEvent,
    runs: applyRunList,
    system: applySystemSample,
    run: dispatchRunEvent,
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
  if (systemWanted() === withSystem) return;
  if (withSystem) systemPaused();
  connect(); // runs keep going: the server holds their events through a short reconnect
}

/** Opens the stream (after the initial data and settings are loaded). */
export function startPageEvents(): void {
  if (close) return;
  connect();
  store.select(
    (s) => s.settings.editor.showSystemUsage,
    () => update(),
  );
  document.addEventListener('visibilitychange', update);
}
