// Entry point: builds the shell, wires global shortcuts, and loads data from the server.
import './theme/fonts.css';
import './theme/theme.css';
import './styles/index.css';

import { mountBoard } from './components/boardPanel';
import { toggleQuickSettings } from './components/commandBar/palette';
import { installPrompts } from './components/confirmDialog';
import { mountFilesDrawer } from './components/filesDrawer';
import { mountOpenFolderDialog } from './components/openFolderDialog';
import { showOpenElsewhere } from './components/pageScreens';
import { panelPart } from './components/panels';
import { initQuickOpen, toggleQuickOpen } from './components/quickOpen';
import { mountRunAnnouncer } from './components/runAnnouncer';
import { mountSettingsModal, openSettings } from './components/settings';
import { showSignIn } from './components/signIn';
import { mountStatusbar } from './components/statusbar';
import { mountTerminal } from './components/terminalPanel';
import { mountToast } from './components/toast';
import { mountTopbar } from './components/topbar';
import { mountDock } from './dock/view';
import { activeRun, store } from './state/appState';
import { saveActive } from './state/codeFiles';
import { applyLocalDock } from './state/dock';
import { installKeybindings, isShortcutLabel } from './state/keybindings';
import { focusedPanel } from './state/panels';
import { initReopen } from './state/reopen';
import { runActive } from './state/run';
import { startSession } from './state/session';
import { applyLocalSettings } from './state/settings';
import { applyAppearance } from './theme/appearance';
import { h } from './util/dom';
import { installHints } from './util/hints';
import { APP_NAME } from './util/logo';

function buildShell(root: HTMLElement): void {
  mountTopbar(root);

  const main = h('div', { class: 'main' });
  root.append(main);
  mountDock(main);
  mountFilesDrawer(main);
  mountTerminal(main);
  mountStatusbar(root);
  mountBoard(root, panelPart('board'));
  mountSettingsModal();
  mountOpenFolderDialog();
  mountToast(root);
  mountRunAnnouncer(root);

  // Nothing typed while another folder opens could be saved.
  let focused: Element | null = null;
  store.select(
    (s) => s.folderOpening,
    (on) => {
      if (on) focused = document.activeElement;
      main.inert = on;
      if (!on && focused instanceof HTMLElement && main.contains(focused)) focused.focus();
    },
  );
}

/** One dispatcher for every configurable shortcut (Settings → Keyboard shortcuts). */
function bindGlobalShortcuts(): void {
  installKeybindings({
    save: saveActive,
    quickOpen: toggleQuickOpen,
    commandBar: () => toggleQuickSettings(),
    quickSettings: () => toggleQuickSettings('settings'),
    openSettings: () => openSettings(),
    run: () => {
      if (!activeRun().running) void runActive({ only: focusedPanel() });
    },
    compileRun: () => {
      if (!activeRun().running) void runActive({ rebuild: true, only: focusedPanel() });
    },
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

const root = document.getElementById('app');
if (!root) throw new Error('#app element missing');
// The browser's copy of the settings and the layout first, so the page doesn't flash the defaults.
applyLocalSettings();
applyLocalDock();
applyAppearance(store);
installHints(isShortcutLabel);
void startSession({
  build: () => {
    installPrompts();
    applyTitle();
    buildShell(root);
    bindGlobalShortcuts();
    initQuickOpen();
    initReopen();
  },
  openElsewhere: showOpenElsewhere,
  signIn: showSignIn,
});
