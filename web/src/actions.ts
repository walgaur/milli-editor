// Everything Milli can be told to do by name, each described once: what it's called, its
// shortcut, its icon and what it does. The keyboard (state/keybindings.ts), the command bar,
// Settings → Keyboard, the top bar and the menus all take it from here, through
// state/actionRegistry.ts: this file imports them, so they can't import it.
//
// Not here, since how many there are isn't fixed: a new file in each language, layouts and
// places for panels, and the settings (components/commandBar/items.ts).
import { showChanges } from './components/changes';
import { toggleQuickSettings } from './components/commandBar/palette';
import { toggleQuickOpen } from './components/quickOpen';
import { openSettings } from './components/settings';
import { logOut } from './components/signIn';
import type { Action, EditorAction } from './state/actionRegistry';
import { activeFile, activeRun, store } from './state/appState';
import { saveActive } from './state/codeFiles';
import { canArrange, enterNextPane, maximizePane, splitCurrent, togglePanel } from './state/dock';
import { changeFontSize, changeTerminalFontSize } from './state/fontSize';
import { canShowChanges } from './state/git';
import { effectiveFormat, effectiveLanguage } from './state/languages';
import { toggleExplorer } from './state/layout';
import { focusedPanel } from './state/panels';
import { toggleBar } from './state/presets';
import { runActive, toggleRun } from './state/run';
import { updateSettings } from './state/settings';
import { newTerminal, showOrHideTerminals, splitTerminal, toggleTerminals } from './state/terminal';
import { toggleTimer } from './state/timer';
import { basename } from './util/paths';

/** `verb` with the current file's name, or false without one. */
function ofFile(verb: string): string | false {
  const path = store.get().activePath;
  return path !== null && `${verb} ${basename(path)}`;
}

/** What Milli does itself; the shortcuts work anywhere in the page. */
const APP_ACTIONS = {
  run: {
    label: 'Run file',
    group: 'General',
    key: 'Mod+Enter',
    icon: () => (activeRun().running ? 'stop' : 'play'),
    words: 'run execute compile start',
    now: () => {
      const path = store.get().activePath;
      const running = activeRun().running;
      return (running || (path !== null && !effectiveFormat(path))) && ofFile(running ? 'Stop' : 'Run');
    },
    // The shortcut never stops a program, and fills the panel the keyboard is in.
    run: (byKey) => {
      if (!byKey) toggleRun();
      else if (!activeRun().running) void runActive({ only: focusedPanel() });
    },
    terminal: true,
    board: true,
  },
  compileRun: {
    label: 'Compile and run file',
    group: 'General',
    key: 'Mod+Shift+Enter',
    icon: 'play',
    words: 'rebuild build again fresh recompile',
    now: () => {
      const path = store.get().activePath;
      return path !== null && !activeRun().running && effectiveLanguage(path)?.kind === 'compiled' && ofFile('Compile and run');
    },
    run: (byKey) => {
      if (!activeRun().running) void runActive({ rebuild: true, only: byKey ? focusedPanel() : null });
    },
    terminal: true,
    board: true,
  },
  save: {
    label: 'Save file',
    group: 'General',
    key: 'Mod+S',
    bar: 'searched',
    words: 'write disk',
    now: () => ofFile('Save'),
    run: saveActive,
    board: true,
  },
  showChanges: {
    label: 'Show Changes (since the last commit)',
    group: 'General',
    icon: 'changes',
    words: 'git diff compare commit',
    now: () => {
      const path = store.get().activePath;
      return path !== null && canShowChanges(path) && ofFile('Show Changes of');
    },
    run: () => {
      const path = store.get().activePath;
      if (path !== null && canShowChanges(path)) void showChanges(path);
    },
  },
  quickOpen: {
    label: 'Go to file (search files by name)',
    group: 'General',
    key: 'Mod+P',
    icon: 'search',
    words: 'open find search quick',
    now: () => 'Go to a file…',
    run: toggleQuickOpen,
    board: true,
  },
  commandBar: {
    label: 'Command bar (files, actions and settings)',
    group: 'General',
    key: 'Mod+K',
    bar: 'never',
    run: () => toggleQuickSettings(),
  },
  quickSettings: {
    label: 'Command bar, at the settings',
    group: 'General',
    key: 'Mod+Shift+P',
    bar: 'never',
    run: () => toggleQuickSettings('settings'),
    terminal: true,
    board: true,
  },
  openSettings: {
    label: 'Open settings',
    group: 'General',
    key: 'Mod+,',
    bar: 'never', // it's among the settings there
    run: () => openSettings(),
    terminal: true,
    board: true,
  },
  fontIncrease: {
    label: 'Increase font size',
    group: 'General',
    key: 'Mod+=',
    bar: 'searched',
    words: 'bigger larger zoom text',
    run: () => changeFontSize(1),
    terminal: () => changeTerminalFontSize(1), // it has a size of its own
  },
  fontDecrease: {
    label: 'Decrease font size',
    group: 'General',
    key: 'Mod+-',
    bar: 'searched',
    words: 'smaller zoom text',
    run: () => changeFontSize(-1),
    terminal: () => changeTerminalFontSize(-1),
  },
  fontReset: {
    label: 'Reset font size',
    group: 'General',
    key: 'Mod+0',
    bar: 'searched',
    words: 'default normal zoom text',
    run: () => changeFontSize(0),
    terminal: () => changeTerminalFontSize(0),
  },
  toggleMinimap: {
    label: 'Toggle minimap',
    group: 'General',
    bar: 'never', // a setting there
    run: () => {
      const on = !store.get().settings.editor.minimap;
      updateSettings((d) => (d.editor.minimap = on));
    },
  },
  toggleTimer: {
    label: 'Start or pause the stopwatch or timer',
    group: 'General',
    key: 'Alt+Shift+T',
    bar: 'never', // each has its own there
    run: toggleTimer,
    terminal: true,
    board: true,
  },
  logOut: {
    label: 'Log out',
    group: 'General',
    icon: 'logout',
    words: 'sign out signout logout leave',
    run: () => void logOut(),
  },

  toggleTerminal: {
    label: 'Show or hide the terminal',
    group: 'Terminal',
    key: 'Mod+`',
    icon: 'terminal',
    words: 'shell console',
    // The shortcut goes to a terminal that's shown already, and hides it from there.
    run: (byKey) => (byKey ? toggleTerminals() : showOrHideTerminals()),
    terminal: true,
    board: true,
  },
  newTerminal: {
    label: 'New terminal',
    group: 'Terminal',
    key: 'Mod+Shift+`',
    icon: 'terminal',
    words: 'shell tab',
    run: () => void newTerminal(),
    terminal: true,
  },
  splitTerminal: {
    label: 'Split the terminal',
    group: 'Terminal',
    key: 'Mod+Shift+5',
    bar: 'searched',
    icon: 'splitRight',
    words: 'shell beside pane two',
    now: () => canArrange() && 'Split the terminal',
    run: () => void splitTerminal('right'),
    terminal: true,
  },

  toggleBoard: {
    label: 'Show or hide the board',
    group: 'Layout',
    key: 'Alt+Shift+B',
    icon: 'board',
    words: 'draw drawing sketch whiteboard excalidraw pen diagram',
    run: () => togglePanel(':board'),
    terminal: true,
    board: true,
  },
  toggleFiles: {
    label: 'Show or hide Files',
    group: 'Layout',
    icon: 'explorer',
    words: 'explorer tree sidebar',
    run: toggleExplorer,
  },
  splitEditor: {
    label: 'Split right: the same file beside itself',
    group: 'Layout',
    key: 'Mod+\\',
    icon: 'splitRight',
    words: 'same file beside editor pane two',
    now: () => canArrange() && !!activeFile() && 'Split right',
    run: splitCurrent,
  },
  maximizePane: {
    label: 'Maximize the pane, or bring the rest back',
    group: 'Layout',
    key: 'Mod+Shift+M',
    icon: 'maximize',
    words: 'full screen zoom bigger restore',
    now: () => canArrange() && 'Maximize or restore the pane',
    run: () => maximizePane(),
    terminal: true,
    board: true,
  },
  nextPane: {
    label: 'Go to the next pane',
    group: 'Layout',
    key: 'F6',
    bar: 'searched',
    words: 'focus switch keyboard',
    run: () => enterNextPane(1),
    board: true,
  },
  previousPane: {
    label: 'Go to the previous pane',
    group: 'Layout',
    key: 'Shift+F6',
    bar: 'searched',
    words: 'focus switch keyboard',
    run: () => enterNextPane(-1),
    board: true,
  },
  toggleBar: {
    label: 'Hide or show the top bar',
    group: 'Layout',
    key: 'Alt+Shift+H',
    icon: 'plTop',
    words: 'header full screen space',
    now: () => canArrange() && (store.get().barHidden ? 'Show the top bar' : 'Hide the top bar'), // (a narrow window always has it)
    run: toggleBar,
    terminal: true,
    board: true,
  },
} satisfies Record<string, Action>;

/** What the editor does: each engine has its own way (engines/), and the shortcuts are for the code. */
const EDITOR_ACTIONS = {
  moveLineUp: { label: 'Move line up', group: 'Editing', key: 'Alt+ArrowUp' },
  moveLineDown: { label: 'Move line down', group: 'Editing', key: 'Alt+ArrowDown' },
  copyLineUp: { label: 'Copy line up', group: 'Editing', key: 'Alt+Shift+ArrowUp' },
  copyLineDown: { label: 'Copy line down', group: 'Editing', key: 'Alt+Shift+ArrowDown' },
  deleteLine: { label: 'Delete line', group: 'Editing', key: 'Mod+Shift+K' },
  toggleComment: { label: 'Toggle line comment', group: 'Editing', key: 'Mod+/' },
  addCursorAbove: { label: 'Add cursor above', group: 'Multiple cursors', key: 'Mod+Alt+ArrowUp' },
  addCursorBelow: { label: 'Add cursor below', group: 'Multiple cursors', key: 'Mod+Alt+ArrowDown' },
  selectNextOccurrence: { label: 'Add next occurrence to selection', group: 'Multiple cursors', key: 'Mod+D' },
  selectAllOccurrences: { label: 'Select all occurrences', group: 'Multiple cursors', key: 'Mod+Shift+L' },
  find: { label: 'Find', group: 'Search', key: 'Mod+F', words: 'search text in file' },
  replace: { label: 'Find and replace', group: 'Search', key: 'Mod+H', words: 'search text in file' },
  gotoLine: { label: 'Go to line', group: 'Search', key: 'Mod+G', words: 'jump number' },
} satisfies Record<string, EditorAction>;

/** In the order Settings → Keyboard shows them, each group together. */
export const ACTIONS = { ...APP_ACTIONS, ...EDITOR_ACTIONS };

export type EditorActionId = keyof typeof EDITOR_ACTIONS;
export type ActionId = keyof typeof ACTIONS;
