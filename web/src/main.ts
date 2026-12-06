// Entry point: builds the shell, wires global shortcuts, and loads data from the server.
import './theme/fonts.css';
import './theme/theme.css';
import './styles/base.css';
import './styles/shell.css';
import './styles/controls.css';
import './styles/topbar.css';
import './styles/explorer.css';
import './styles/editor.css';
import './styles/start.css';
import './styles/iopanel.css';
import './styles/iotabs.css';
import './styles/modals.css';
import './styles/statusbar.css';
import './styles/popupmenu.css';
import './styles/fontpicker.css';
import './styles/shortcuts.css';
import './styles/contextmenu.css';
import './styles/toast.css';
import './styles/unauthorized.css';
import './styles/motion.css';
import './styles/testcases.css';
import './styles/systemusage.css';
import './styles/runs.css';
import './styles/quicksettings.css';
import './styles/terminal.css';
import './styles/git.css';
import './styles/diff.css';
import './styles/settings-accent.css';
import './styles/zen.css';
import './styles/narrow.css';

import * as api from './api/client';
import { mountDiffView } from './components/diffView';
import { mountEditor } from './components/editor';
import { mountExplorer } from './components/explorer';
import { mountIOPanel } from './components/iopanel';
import { mountOpenFolderDialog } from './components/openFolderDialog';
import { initQuickOpen, toggleQuickOpen } from './components/quickOpen';
import { toggleQuickSettings } from './components/quickSettings';
import { mountSettingsModal, openSettings } from './components/settingsModal';
import { mountStatusbar } from './components/statusbar';
import { mountTabs } from './components/tabs';
import { mountTerminal } from './components/terminalPanel';
import { mountToast } from './components/toast';
import { mountTopbar } from './components/topbar';
import { activeRun, showToast, store } from './state/appState';
import { watchGit } from './state/git';
import { installKeybindings } from './state/keybindings';
import { applyLanguages } from './state/languages';
import { applyServerState } from './state/layout';
import { claimEditor, collectHandoffs, leaveEditor, leftEditor, showOpenElsewhere } from './state/oneEditor';
import { startPageEvents } from './state/pageEvents';
import { runActive } from './state/run';
import { flushPending } from './state/session';
import { applyLocalSettings, syncSettingsFromDisk } from './state/settings';
import { hasUnsavedTabs, saveActive } from './state/tabs';
import { setWorkspace } from './state/workspace';
import { applyAppearance } from './theme/appearance';
import { h } from './util/dom';
import { APP_NAME, logo } from './util/logo';

function buildShell(root: HTMLElement): void {
  mountTopbar(root);

  const main = h('div', { class: 'main' });
  root.append(main);
  mountExplorer(main);

  // The middle column: the editor's card (with Show Changes beside it when open), and the
  // terminal's card below.
  const center = h('div', { class: 'center' });
  const editorArea = h('div', { class: 'editor-area card' });
  const editorRow = h('div', { class: 'editor-row' }, [editorArea]);
  center.append(editorRow);
  main.append(center);
  mountTabs(editorArea);
  mountEditor(editorArea);
  mountDiffView(editorRow, editorArea);

  mountIOPanel(main);
  mountTerminal(main, center);
  mountStatusbar(root);
  mountSettingsModal();
  mountOpenFolderDialog();
  mountToast(root);
}

function bindGlobalShortcuts(): void {
  // One dispatcher for every configurable shortcut (Settings → Keyboard shortcuts).
  installKeybindings({
    save: saveActive,
    quickOpen: toggleQuickOpen,
    commandBar: () => toggleQuickSettings(),
    quickSettings: () => toggleQuickSettings('settings'),
    openSettings: () => openSettings(),
    run: () => {
      if (!activeRun().running) void runActive();
    },
  });

  // Closing or reloading the page stops its programs (pagehide: the page is really going;
  // beforeunload can still be cancelled).
  window.addEventListener('pagehide', (e) => {
    if (!e.persisted) api.closePage();
  });

  window.addEventListener('beforeunload', (e) => {
    api.pageUnloading();
    void flushPending();
    if (hasUnsavedTabs() && !leftEditor()) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
}

/** Browser tab title: the active file and where it is saved. */
function applyTitle(): void {
  store.select(
    (s) => {
      const ws = s.workspace;
      const where = !ws ? '' : ws.temporary ? 'Temporary files' : ws.name;
      const file = s.activePath ? s.activePath.slice(s.activePath.lastIndexOf('/') + 1) : '';
      return [file, where, APP_NAME].filter(Boolean).join(' — ');
    },
    (title) => {
      document.title = title;
    },
  );
}

function showUnauthorized(): void {
  const page = h('div', { class: 'unauthorized' }, [
    h('div', { class: 'unauthorized-card' }, [
      logo('hero'),
      h('p', {}, ['Open Milli using the link printed in your terminal (', h('code', { text: 'milli url' }), ').']),
    ]),
  ]);
  document.body.replaceChildren(page);
}

async function loadInitialData(): Promise<void> {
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

async function start(): Promise<void> {
  const root = document.getElementById('app');
  if (!root) throw new Error('#app element missing');

  api.onUnauthorized(() => {
    if (store.get().unauthorized) return;
    store.set({ unauthorized: true });
    showUnauthorized();
  });
  // A change refused because another page took the editor over (its event may be late).
  api.onOpenElsewhere(() => void leaveEditor());

  applyLocalSettings();
  applyAppearance(store);
  // Milli is open in one place at a time: claim it before loading anything.
  if (!(await claimEditor())) {
    showOpenElsewhere();
    return;
  }
  if (store.get().unauthorized) return;

  applyTitle();
  buildShell(root);
  bindGlobalShortcuts();
  initQuickOpen();

  const loaded = loadInitialData();
  // The stream opens now, not after the load: file changes made meanwhile aren't missed, and
  // the claim stays this page's (a claim without a stream is held for a few seconds only).
  startPageEvents({
    taken: () => void leaveEditor(),
    // The other page saved its settings as it left: read them again before taking its tabs.
    handoff: () => void loaded.then(() => Promise.all([syncSettingsFromDisk().catch(() => {}), collectHandoffs()])),
  });
  void loaded.then(() => {
    if (store.get().unauthorized) return;
    watchGit();
    void collectHandoffs(); // opened with "Use here": the session left by the other page
  });
}

void start();
