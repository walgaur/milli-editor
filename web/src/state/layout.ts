// The sizes and folds inside the panels: applied instantly, persisted to server state in the
// background. (Where the panels are is the dock's: dock.ts.) And the phone's Files drawer.
import * as api from '../api/client';
import type { State } from '../api/types';
import { debounce } from '../util/debounce';
import { createEmitter } from '../util/emitter';
import { DEFAULT_LAYOUT, DEFAULT_TIMER, type Layout, setLayout, store } from './appState';
import { applyBoardLayout } from './board';
import { applyDock, togglePanel } from './dock';
import { applyTerminalLayout } from './terminal';

const persist = debounce((layout: Layout) => {
  api
    .patchState({
      stdinHeight: layout.stdinHeight,
      stdinCollapsed: layout.stdinCollapsed,
      outputCollapsed: layout.outputCollapsed,
      casesAllShown: layout.casesAllShown,
      caseHeights: layout.caseHeights,
      casePanel: layout.casePanel,
    })
    .catch(() => {
      // Layout is cosmetic; a failed save is not worth interrupting the user.
    });
}, 400);

/** Sends a pending save now (the page is going away). */
export function flushLayout(): void {
  persist.flush();
}

/** Updates sizes or collapse states immediately and schedules a save. */
export function resizeLayout(patch: Partial<Layout>): void {
  setLayout(patch);
  persist(store.get().layout);
}

/**
 * Phone widths: Files is a drawer over the editor, opened for a moment (not saved). Must
 * match the phone breakpoint in the CSS.
 */
const PHONE = '(max-width: 600px)';
let drawerOpen = false;
const drawer = createEmitter<boolean>();

/** Shows Files, or hides it. */
export function toggleExplorer(): void {
  if (window.matchMedia(PHONE).matches) {
    setFilesDrawer(!drawerOpen);
    return;
  }
  togglePanel(':files');
}

/** Opens or closes the Files drawer (phone widths only; it closes after a file is picked). */
export function setFilesDrawer(open: boolean): void {
  const on = open && window.matchMedia(PHONE).matches;
  if (on === drawerOpen) return;
  drawerOpen = on;
  drawer.emit(on);
}

/** Calls `listener` when the Files drawer opens or closes (the explorer shows it). */
export function onFilesDrawer(listener: (open: boolean) => void): () => void {
  return drawer.on(listener);
}

/** Applies layout and overrides from server state (values of 0 mean "unset"). */
export function applyServerState(state: State): void {
  setLayout({
    stdinHeight: state.stdinHeight > 0 ? state.stdinHeight : DEFAULT_LAYOUT.stdinHeight,
    stdinCollapsed: state.stdinCollapsed === true,
    outputCollapsed: state.outputCollapsed === true,
    casesAllShown: state.casesAllShown === true,
    caseHeights: { ...DEFAULT_LAYOUT.caseHeights, ...(state.caseHeights ?? {}) },
    casePanel: { ...DEFAULT_LAYOUT.casePanel, ...(state.casePanel ?? {}) },
  });
  store.set({
    overrides: { ...(state.languageOverrides ?? {}) },
    recentFiles: { ...(state.recentFiles ?? {}) },
    expandedFolders: { ...(state.expandedFolders ?? {}) },
    openFiles: { ...(state.openFiles ?? {}) },
    timer: { ...DEFAULT_TIMER, ...state.timer, length: state.timer?.length || DEFAULT_TIMER.length },
  });
  applyDock(state);
  applyTerminalLayout(state.terminal);
  applyBoardLayout(state.board);
}
