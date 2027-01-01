// Entry point: builds the shell, wires global shortcuts, and loads data from the server.
import './theme/fonts.css';
import './theme/theme.css';
import './styles/index.css';

import { mountBoard } from './components/boardPanel';
import { mountCodeEditor } from './components/codeEditor';
import { toggleQuickSettings } from './components/commandBar/palette';
import { installPrompts } from './components/confirmDialog';
import { mountDiffView } from './components/diffView';
import { mountExplorer } from './components/explorer';
import { mountIOPanel } from './components/iopanel';
import { mountOpenFolderDialog } from './components/openFolderDialog';
import { showOpenElsewhere } from './components/pageScreens';
import { panelPart } from './components/panels';
import { initQuickOpen, toggleQuickOpen } from './components/quickOpen';
import { mountRunAnnouncer } from './components/runAnnouncer';
import { mountSettingsModal, openSettings } from './components/settings';
import { showSignIn } from './components/signIn';
import { mountStatusbar } from './components/statusbar';
import { mountTabs } from './components/tabs';
import { mountTerminal } from './components/terminalPanel';
import { mountToast } from './components/toast';
import { mountTopbar } from './components/topbar';
import { activeRun, store } from './state/appState';
import { saveActive } from './state/codeFiles';
import { installKeybindings, isShortcutLabel } from './state/keybindings';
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
  mountExplorer(main, panelPart('files'));

  // The middle column: the editor's card (with Show Changes beside it when open), and the
  // terminal's card below.
  const center = h('div', { class: 'center' });
  const editorArea = h('div', { class: 'editor-area card' });
  const editorRow = h('div', { class: 'editor-row' }, [editorArea]);
  center.append(editorRow);
  main.append(center);
  mountTabs(editorArea);
  mountCodeEditor(editorArea);
  mountDiffView(editorArea);

  mountIOPanel(main);
  mountTerminal(main, center);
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
      if (!activeRun().running) void runActive();
    },
    compileRun: () => {
      if (!activeRun().running) void runActive({ rebuild: true });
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
// The browser's copy of the settings first, so the page doesn't flash the defaults.
applyLocalSettings();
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
