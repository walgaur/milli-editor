// Entry point: builds the shell, wires global shortcuts, and loads data from the server.
import './theme/theme.css';
import './theme/app.css';

import * as api from './api/client';
import { mountActivityBar } from './components/activitybar';
import { mountEditor } from './components/editor';
import { mountExplorer } from './components/explorer';
import { mountIOPanel } from './components/iopanel';
import { mountOpenFolderDialog } from './components/openFolderDialog';
import { mountSettingsModal } from './components/settingsModal';
import { mountTabs } from './components/tabs';
import { mountToast } from './components/toast';
import { mountTopbar } from './components/topbar';
import { showToast, store } from './state/appState';
import { startWatching } from './state/events';
import { applyServerState } from './state/layout';
import { runActive } from './state/run';
import { applyLocalSettings, flushSettings, syncSettingsFromDisk } from './state/settings';
import { hasUnsavedTabs, saveActive } from './state/tabs';
import { setWorkspace } from './state/workspace';
import { h, isPrimaryModifier } from './util/dom';

function buildShell(root: HTMLElement): void {
  mountTopbar(root);

  const main = h('div', { class: 'main' });
  root.append(main);
  mountActivityBar(main);
  mountExplorer(main);

  const editorArea = h('div', { class: 'editor-area' });
  main.append(editorArea);
  mountTabs(editorArea);
  mountEditor(editorArea);

  mountIOPanel(main);
  mountSettingsModal();
  mountOpenFolderDialog();
  mountToast(root);
}

function bindGlobalShortcuts(): void {
  // Monaco handles these itself while it has focus (and stops propagation); this covers the rest of the UI.
  window.addEventListener('keydown', (e) => {
    if (e.defaultPrevented || !isPrimaryModifier(e) || e.altKey) return;
    if (e.key === 's' || e.key === 'S') {
      e.preventDefault();
      saveActive();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (!store.get().run.running) void runActive();
    }
  });

  window.addEventListener('beforeunload', (e) => {
    flushSettings();
    if (hasUnsavedTabs()) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
}

function applyTheme(): void {
  store.select(
    (s) => s.settings.editor.theme,
    (theme) => {
      document.documentElement.dataset.theme = theme;
    },
  );
}

function showUnauthorized(): void {
  const page = h('div', { class: 'unauthorized' }, [
    h('div', { class: 'unauthorized-card' }, [
      h('div', { class: 'empty-logo', text: 'milli' }),
      h('p', {}, [
        'Open milli using the link printed in your terminal (',
        h('code', { text: 'milli url' }),
        ').',
      ]),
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
  const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (failed) showToast(`Couldn't load everything from the server: ${api.errorMessage(failed.reason)}`);
}

function start(): void {
  const root = document.getElementById('app');
  if (!root) throw new Error('#app element missing');

  api.onUnauthorized(() => {
    if (store.get().unauthorized) return;
    store.set({ unauthorized: true });
    showUnauthorized();
  });

  applyLocalSettings();
  applyTheme();
  buildShell(root);
  bindGlobalShortcuts();

  void loadInitialData().then(() => {
    if (!store.get().unauthorized) startWatching();
  });
}

start();
