// Panel sizes: applied instantly, persisted to server state in the background.
import * as api from '../api/client';
import type { State } from '../api/types';
import { debounce } from '../util/debounce';
import { DEFAULT_LAYOUT, DEFAULT_TIMER, type Layout, setLayout, store } from './appState';
import { applyTerminalLayout } from './terminal';

const persist = debounce((layout: Layout) => {
  api
    .patchState({
      explorerWidth: layout.explorerWidth,
      ioPanelWidth: layout.ioPanelWidth,
      stdinHeight: layout.stdinHeight,
      ioPanelCollapsed: layout.ioPanelCollapsed,
      stdinCollapsed: layout.stdinCollapsed,
      outputCollapsed: layout.outputCollapsed,
      ioMode: layout.ioMode,
      testCases: layout.testCases,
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

/** Phone widths: Files is a drawer over the editor, opened for a moment (not saved). */
const PHONE = '(max-width: 600px)';

export function toggleExplorer(): void {
  if (window.matchMedia(PHONE).matches) {
    setFilesDrawer(!document.body.classList.contains('files-drawer'));
    return;
  }
  setLayout({ explorerVisible: !store.get().layout.explorerVisible });
}

/** Opens or closes the Files drawer (phone widths only; it closes after a file is picked). */
export function setFilesDrawer(open: boolean): void {
  const on = open && window.matchMedia(PHONE).matches;
  document.body.classList.toggle('files-drawer', on);
  document.removeEventListener('pointerdown', closeOutside, true);
  if (on) document.addEventListener('pointerdown', closeOutside, true);
}

/** A tap outside the drawer (and its button) closes it. */
function closeOutside(e: PointerEvent): void {
  const t = e.target as Element | null;
  if (t?.closest('.explorer, .top-btn[aria-label="Files"], .context-menu')) return;
  setFilesDrawer(false);
}

/** Applies layout and overrides from server state (values of 0 mean "unset"). */
export function applyServerState(state: State): void {
  setLayout({
    explorerWidth: state.explorerWidth > 0 ? state.explorerWidth : DEFAULT_LAYOUT.explorerWidth,
    ioPanelWidth: state.ioPanelWidth > 0 ? state.ioPanelWidth : DEFAULT_LAYOUT.ioPanelWidth,
    stdinHeight: state.stdinHeight > 0 ? state.stdinHeight : DEFAULT_LAYOUT.stdinHeight,
    ioPanelCollapsed: state.ioPanelCollapsed === true,
    stdinCollapsed: state.stdinCollapsed === true,
    outputCollapsed: state.outputCollapsed === true,
    ioMode: state.ioMode === 'console' ? 'console' : 'io',
    testCases: state.testCases === true,
  });
  store.set({
    overrides: { ...(state.languageOverrides ?? {}) },
    timer: state.timer?.mode
      ? { ...DEFAULT_TIMER, ...state.timer, duration: state.timer.duration || DEFAULT_TIMER.duration }
      : { ...DEFAULT_TIMER },
  });
  applyTerminalLayout(state.terminal);
}
