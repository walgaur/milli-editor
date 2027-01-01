// The page's one connection for live updates: file changes, the runs in progress, system
// usage (only while shown) and this page's runs' output. Browsers allow only 6 connections
// per http:// server, shared by every tab, so everything goes over this single stream.
import * as api from '../api/client';
import { store } from './appState';
import { handleFSEvent } from './events';
import { applyGitStatus } from './git';
import { dispatchRunEvent, reconcileRuns } from './runEvents';
import { applyRunList } from './runsFeed';
import { applySystemSample, systemPaused, systemStreamError, systemWanted } from './system';

/** What the stream tells about the editor being open in one place at a time (oneEditor). */
export interface EditorEvents {
  taken: () => void;
  handoff: () => void;
  /** The stream is back after it dropped (Milli restarted, maybe as a new version). */
  reconnected?: () => void;
}

let close: (() => void) | null = null;
let withSystem = false;
/** The stream has been open before: an open now is a reconnect. */
let opened = false;
/** The connection broke (not closed on purpose), so events may have been missed. */
let failed = false;
let retryDelay = 0;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let editor: EditorEvents = { taken: () => {}, handoff: () => {} };

/** Longest wait before opening a stream the browser gave up on again. */
const MAX_RETRY_MS = 30_000;

/** A drop shorter than this isn't shown: the browser tries again after 1 s (a Milli restart). */
const SHOW_DROP_MS = 2000;
let dropTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * The server sends something every 20 s at least (sse.go). Nothing for this long: the
 * connection died without the browser noticing, as it does while a laptop sleeps.
 */
const SILENT_MS = 50_000;
const SILENT_CHECK_MS = 5000;
let heardAt = 0;
let silent = false;
let silentTimer: ReturnType<typeof setInterval> | undefined;
const silentListeners: (() => void)[] = [];

/** Runs fn when the connection died silently: the page's other connections did too. */
export function onSilentConnection(fn: () => void): void {
  silentListeners.push(fn);
}

/** Two checks in a row: after a sleep, what had arrived before it is handled first. */
function checkSilence(): void {
  const was = silent;
  silent = Date.now() - heardAt > SILENT_MS;
  if (!silent || !was || store.get().signedOut) return;
  silent = false;
  failed = true;
  connectionLost();
  connect();
  for (const fn of silentListeners) fn();
}

function connectionLost(): void {
  dropTimer ??= setTimeout(() => store.set({ disconnected: true }), SHOW_DROP_MS);
}

function connectionBack(): void {
  clearTimeout(dropTimer);
  dropTimer = undefined;
  if (store.get().disconnected) store.set({ disconnected: false });
}

function connect(): void {
  close?.();
  clearTimeout(retryTimer);
  heardAt = Date.now();
  withSystem = systemWanted();
  close = api.openPageEvents(withSystem, {
    fs: handleFSEvent,
    runs: applyRunList,
    system: applySystemSample,
    git: applyGitStatus,
    run: dispatchRunEvent,
    taken: () => editor.taken(),
    handoff: () => editor.handoff(),
    heard: () => {
      heardAt = Date.now();
    },
    open: () => {
      heardAt = Date.now();
      retryDelay = 0;
      connectionBack();
      if (!opened) {
        opened = true;
        return;
      }
      // A reconnect: events written to the old connection as it went can be lost. Queued run
      // events arrive first; then end the runs the server no longer has.
      setTimeout(() => void reconcileRuns(), 2000);
      editor.reconnected?.();
      if (failed) {
        failed = false;
        // File changes aren't queued: look at the open folders and tabs again.
        handleFSEvent({ type: 'resync', path: '' });
      }
    },
    error: (closed) => {
      failed = true;
      connectionLost();
      if (withSystem) systemStreamError();
      if (closed) retry();
    },
  });
}

/**
 * Opens the stream again after the browser gave up on it (it only retries network errors by
 * itself). A cheap request first: a 401 shows the sign-in page instead of retrying for ever.
 */
function retry(): void {
  retryDelay = Math.min(Math.max(retryDelay * 2, 1000), MAX_RETRY_MS);
  clearTimeout(retryTimer);
  retryTimer = setTimeout(() => {
    void api
      .getRuns()
      .catch(() => {})
      .then(() => {
        if (close && !store.get().signedOut) connect();
      });
  }, retryDelay);
}

/**
 * System usage turned on or off, or the page shown or hidden: the open stream is told to
 * carry it or not. It isn't reopened: file changes made meanwhile would be lost (the server
 * doesn't keep them for the page). If it can't be told, the stream is reopened, and then
 * everything is looked at again.
 */
function update(): void {
  if (!close || systemWanted() === withSystem) return;
  if (withSystem) systemPaused();
  withSystem = systemWanted();
  void api.setPageSystem(withSystem).catch(() => {
    failed = true;
    connect();
  });
}

/** Opens the stream (right after the editor is claimed: changes from then on aren't missed). */
export function startPageEvents(events: EditorEvents): void {
  if (close) return;
  editor = events;
  connect();
  silentTimer = setInterval(checkSilence, SILENT_CHECK_MS);
  store.select(
    (s) => s.settings.editor.showSystemUsage,
    () => update(),
  );
  document.addEventListener('visibilitychange', update);
}

/** Closes the stream for good (the editor moved to another page). */
export function stopPageEvents(): void {
  clearInterval(silentTimer);
  clearTimeout(retryTimer);
  close?.();
  close = null;
  connectionBack();
}
