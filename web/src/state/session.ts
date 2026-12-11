// The page's session with Milli, from start to end: claim the editor, build the page, open
// the event stream, load what the server has; save what's pending when the page goes away
// or hands the editor to another page. (Milli is open in one place at a time: oneEditor.)
import * as api from '../api/client';
import type { SessionStatus } from '../api/types';
import { checkAccess, isPublicMode, reportActivity } from './access';
import { showToast, store } from './appState';
import { watchGit } from './git';
import { applyLanguages } from './languages';
import { applyServerState, flushLayout } from './layout';
import { claimEditor, collectHandoffs, leaveEditor, leftEditor } from './oneEditor';
import { startPageEvents } from './pageEvents';
import { flushSettings, syncSettingsFromDisk } from './settings';
import { hasUnsavedTabs } from './tabs';
import { flushTerminalLayout } from './terminal';
import { flushCaseSaves } from './testcases';
import { setWorkspace } from './workspace';

/** The screens the session asks for (components build them; state doesn't touch the DOM). */
export interface SessionUI {
  /** Builds the page: called once the editor is this page's. */
  build(): void;
  /** Milli is open in another tab or browser (`note`: what happened to this page's work). */
  openElsewhere(note: string): void;
  /** The page was opened without its sign-in link. */
  unauthorized(): void;
  /**
   * Public mode: sign in with the password. `over`: the page is built and stays underneath
   * (it was signed out while in use), so its unsaved edits aren't lost.
   */
  signIn(status: SessionStatus, over: boolean): void;
}

/** The page is being left on purpose (Log out): no "unsaved changes" warning. */
let leaving = false;

export function leavePage(): void {
  leaving = true;
}

/**
 * Starts the page: claim the editor (or say it's open elsewhere), build the page, open the
 * stream at once (changes made while loading aren't missed, and a claim without a stream is
 * held for a few seconds only), then load settings, languages, state and the folder.
 */
export async function startSession(ui: SessionUI): Promise<void> {
  // Asking for the mode and claiming the editor go out together (the claim isn't held up).
  // A browser that isn't signed in is told how to get in before anything else (its claim
  // is just refused, before anyone listens for that).
  const claimed = claimEditor();
  const access = await checkAccess();
  if (access && !access.signedIn) {
    store.set({ unauthorized: true });
    if (access.mode === 'public') ui.signIn(access, false);
    else ui.unauthorized();
    return;
  }
  let built = false;
  api.onUnauthorized(() => {
    if (store.get().unauthorized) return;
    store.set({ unauthorized: true });
    if (!isPublicMode()) {
      ui.unauthorized();
      return;
    }
    // Signed out while here: say why, and sign in over the page (its edits stay).
    void checkAccess().then((st) => ui.signIn(st ?? { mode: 'public', signedIn: false }, built));
  });
  const leave = (): void =>
    void leaveEditor().then((note) => {
      if (note !== null) ui.openElsewhere(note);
    });
  // A change refused because another page took the editor over (its event may be late).
  api.onOpenElsewhere(leave);

  if (!(await claimed)) {
    ui.openElsewhere('');
    return;
  }
  if (store.get().unauthorized) return;

  ui.build();
  built = true;
  reportActivity();
  watchPageExit();
  const loaded = load();
  void rememberVersion();
  startPageEvents({
    taken: leave,
    // The other page saved its settings as it left: read them again before taking its tabs.
    handoff: () => void loaded.then(() => Promise.all([syncSettingsFromDisk().catch(() => {}), collectHandoffs()])),
    reconnected: () => void offerReloadIfUpdated(),
  });
  await loaded;
  if (store.get().unauthorized) return;
  watchGit();
  void collectHandoffs(); // opened with "Use here": the session left by the other page
}

/** The version of the Milli this page was loaded from. */
let loadedVersion: string | null = null;

async function rememberVersion(): Promise<void> {
  try {
    loadedVersion = (await api.getAbout()).version;
  } catch {
    // An older Milli: no reload offered after an update.
  }
}

/**
 * Milli came back after its stream dropped: if it's a new version now (it restarted itself
 * after an upgrade), this page still runs the old one. It offers a reload rather than doing
 * it, so nothing typed is lost.
 */
async function offerReloadIfUpdated(): Promise<void> {
  if (loadedVersion === null) return;
  let version: string;
  try {
    version = (await api.getAbout()).version;
  } catch {
    return;
  }
  if (version === loadedVersion) return;
  loadedVersion = version; // offered once
  showToast(`Milli was updated to ${version}. Reload the page to use the new version.`, 'info', {
    label: 'Reload',
    run: () => location.reload(),
  });
}

/** Everything the page shows from the server; one failure doesn't stop the rest. */
async function load(): Promise<void> {
  const results = await Promise.allSettled([
    syncSettingsFromDisk(),
    api.getLanguages().then((languages) => store.set({ languages })),
    api.getState().then(applyServerState),
    api.getWorkspace().then(setWorkspace),
  ]);
  if (store.get().unauthorized) return;
  applyLanguages(store.get().languages); // now that settings are in: a picked version that's gone
  const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (failed) showToast(`Couldn't load everything from the server: ${api.errorMessage(failed.reason)}`);
}

/** Closing or reloading the page: its programs stop, and what's pending is sent. */
function watchPageExit(): void {
  // pagehide: the page is really going (beforeunload can still be cancelled).
  window.addEventListener('pagehide', (e) => {
    if (!e.persisted) api.closePage();
  });
  window.addEventListener('beforeunload', (e) => {
    api.pageUnloading();
    void flushPending();
    if (hasUnsavedTabs() && !leftEditor() && !leaving) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
}

/**
 * Sends every change still waiting for its debounce: settings, layout, the terminal's
 * layout and test cases. Used when the page is going away (reload, close) and when it
 * hands the editor to another page, so both lists can't drift apart.
 */
export function flushPending(): Promise<void> {
  flushSettings();
  flushLayout();
  flushTerminalLayout();
  return flushCaseSaves().catch(() => {});
}
