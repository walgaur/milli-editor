// Entry point: builds the shell, wires global shortcuts, and loads data from the server.
import './theme/fonts.css';
import './theme/theme.css';
import './styles/index.css';

import { ACTIONS } from './actions';
import { installPrompts } from './components/confirmDialog';
import { mountFilesDrawer } from './components/filesDrawer';
import { mountOpenFolderDialog } from './components/openFolderDialog';
import { showOpenElsewhere } from './components/pageScreens';
import { initQuickOpen } from './components/quickOpen';
import { mountRunAnnouncer } from './components/runAnnouncer';
import { mountSettingsModal } from './components/settings';
import { showSignIn } from './components/signIn';
import { mountStatusbar } from './components/statusbar';
import { mountToast } from './components/toast';
import { mountTopbar } from './components/topbar';
import { mountDock } from './dock/view';
import { registerActions } from './state/actionRegistry';
import { store } from './state/appState';
import { applyLocalDock } from './state/dock';
import { installKeybindings, isShortcutLabel } from './state/keybindings';
import { initReopen } from './state/reopen';
import { startSession } from './state/session';
import { applyLocalSettings } from './state/settings';
import { applyAppearance } from './theme/appearance';
import { h } from './util/dom';
import { installHints } from './util/hints';
import { APP_NAME } from './util/logo';
import { installMiddleClick } from './util/middleClick';

function buildShell(root: HTMLElement): void {
  mountTopbar(root);

  const main = h('div', { class: 'main' });
  root.append(main);
  mountDock(main);
  mountFilesDrawer(main);
  mountStatusbar(root);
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
registerActions(ACTIONS);
// The browser's copy of the settings and the layout first, so the page doesn't flash the defaults.
applyLocalSettings();
applyLocalDock();
applyAppearance(store);
installHints(isShortcutLabel);
installMiddleClick();
void startSession({
  build: () => {
    installPrompts();
    applyTitle();
    buildShell(root);
    installKeybindings();
    initQuickOpen();
    initReopen();
  },
  openElsewhere: showOpenElsewhere,
  signIn: showSignIn,
});
