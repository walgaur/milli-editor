// The central application state and the single store instance.
import type { CaseHeights, CasePanel, Language, OpenFiles, RunPhase, RunResult, Settings, Timer, TreeEntry, Workspace } from '../api/types';
import type { FileKey } from '../dock/layout';
import type { Dock } from '../dock/moves';
import type { Preset } from '../dock/presets';
import { DEFAULT_LAYOUT as DEFAULT_DOCK, loadLayout, type SavedTerminal } from '../dock/saved';
import type { Indentation } from '../util/indentation';
import type { LineEnding } from '../util/lineEndings';
import { absPath } from '../util/paths';
import { NOTHING, type RunFills } from './runFills';
import { defaultSettings } from './settingsDefaults';
import { Store } from './store';

export type FileStatus = 'loading' | 'ready' | 'binary' | 'too_large' | 'error';

/** Why a file shows a notice bar. */
export type FileNotice =
  | 'conflict' // a save was rejected because the file changed on disk
  | 'external' // the file changed on disk while it had unsaved changes
  | 'readonly' // a save was refused because the file is read-only (shown while there are unsaved changes)
  | null;

/** A file open in the editor. */
export interface CodeFile {
  /** Its identity while it's open: a rename changes the path, never this. Work that waits holds it. */
  id: FileKey;
  /** Workspace-relative, "/"-separated path. */
  path: string;
  status: FileStatus;
  /** Explanation for non-ready statuses. */
  message: string;
  /** Editor content differs from what was last loaded/saved. */
  dirty: boolean;
  /** How its lines end (documents.ts; set once it's ready). */
  lineEnding: LineEnding;
  /** How it's indented (documents.ts). */
  indentation: Indentation;
  saving: boolean;
  /** Version token of the disk content the editor is based on. */
  diskVersion: string;
  /** The file was deleted on disk while open. */
  deletedOnDisk: boolean;
  notice: FileNotice;
}

/** A file's current (or last) run. Each open file has its own; one runs at a time. */
export interface RunState {
  running: boolean;
  /** The file (workspace-relative path). */
  path: string | null;
  result: RunResult | null;
  startedAt: number;
  /** Run was requested but the file has no language; the dropdown should be highlighted. */
  needsLanguage: boolean;
  /** The panels its output goes to. */
  fills: RunFills;
  /** Server-side run id (for sending input), once the run started. */
  runId: string | null;
  phase: RunPhase | null;
  /** Input can be typed while it runs (in the Console). */
  interactive: boolean;
  /** The program's stdin is still open (no EOF sent yet). */
  stdinOpen: boolean;
}

export interface Terminal extends SavedTerminal {
  /** What runs in it now ("zsh", "vim"). */
  title: string;
}

export interface TreeState {
  /** Loaded children per directory path ("" = root). */
  children: Record<string, TreeEntry[]>;
  expanded: Record<string, boolean>;
}

/** The sizes and folds inside the panels. Where the panels themselves are is the dock's. */
export interface Layout {
  stdinHeight: number;
  /** STDIN section folded to its header. */
  stdinCollapsed: boolean;
  /** STDOUT section folded to its header. */
  outputCollapsed: boolean;
  /** Tests: every case's pill shown at once (wrapped), instead of one row that scrolls. */
  casesAllShown: boolean;
  /** Tests: the heights the case boxes were dragged to (0 = not dragged). */
  caseHeights: CaseHeights;
  /** Tests: how the case's card and its result share the panel. */
  casePanel: CasePanel;
}

/** openFolder: switch folders. saveTemporary: pick a folder for the temporary files. */
export type ModalKind = 'settings' | 'openFolder' | 'saveTemporary' | null;

export interface Toast {
  id: number;
  message: string;
  kind: 'info' | 'error';
  /** A button in it; a toast with one stays until it's used or dismissed (unless it's brief). */
  action?: ToastAction;
}

export interface ToastAction {
  label: string;
  run(): void;
  /**
   * The button matters only for a moment (Undo): the toast goes by itself, and one that says
   * the same doesn't replace it (each undoes its own).
   */
  brief?: boolean;
}

export interface AppState {
  /** Signed out (or never signed in): the page stops talking to the server. */
  signedOut: boolean;
  /** Milli hasn't been reachable for a moment (pageEvents): what's saved now fails. */
  disconnected: boolean;
  /** Another folder is being opened: the tabs here are about to close, so nothing can be typed. */
  folderOpening: boolean;
  workspace: Workspace | null;
  languages: Language[];
  settings: Settings;
  /** Absolute file path → language id. */
  overrides: Record<string, string>;
  /** Folder → its recently opened files, most recent first (Quick Open; kept by the server). */
  recentFiles: Record<string, string[]>;
  /** Folder → the folders shown open in Files there (kept by the server). */
  expandedFolders: Record<string, string[]>;
  /** Folder ("" = temporary files) → what was open there (kept by the server). */
  openFiles: Record<string, OpenFiles>;
  layout: Layout;
  /** Where every tab is. Only state/dock.ts changes it, together with activePath. */
  dock: Dock;
  /** The terminals; each has a tab in the dock. Changed by state/dock.ts too. */
  terminals: Terminal[];
  /** The layouts someone saved. By state/dock.ts as well. */
  presets: Preset[];
  /** The top bar is hidden, and comes only while the pointer is at the window's top edge. And this. */
  barHidden: boolean;
  tree: TreeState;
  /** The files open in the editor. (The order of their tabs is the dock's.) */
  files: CodeFile[];
  /** The current file: its tab was in front last in the code pane used last. */
  activePath: string | null;
  /** Per file (workspace-relative path): its current or last run. */
  runs: Record<string, RunState>;
  modal: ModalKind;
  /** The notes showing at the bottom right, oldest first (toast.ts). */
  toasts: Toast[];
  /** The top bar's stopwatch and timer. */
  timer: Timer;
}

export const DEFAULT_TIMER: Timer = { shown: 'stopwatch', startedAt: 0, stopwatch: 0, timer: 0, length: 30 * 60_000 };

export const DEFAULT_LAYOUT: Layout = {
  stdinHeight: 160,
  stdinCollapsed: false,
  outputCollapsed: false,
  casesAllShown: false,
  caseHeights: { note: 0, input: 0, expected: 0 },
  casePanel: { cardHeight: 0, cardFolded: false, resultFolded: false },
};

export const store = new Store<AppState>({
  signedOut: false,
  disconnected: false,
  folderOpening: false,
  workspace: null,
  languages: [],
  settings: defaultSettings(),
  overrides: {},
  recentFiles: {},
  expandedFolders: {},
  openFiles: {},
  layout: { ...DEFAULT_LAYOUT },
  dock: loadLayout(DEFAULT_DOCK, []),
  terminals: [],
  presets: [],
  barHidden: false,
  tree: { children: {}, expanded: {} },
  files: [],
  activePath: null,
  runs: {},
  modal: null,
  toasts: [],
  timer: { ...DEFAULT_TIMER },
});

// Small typed helpers shared by actions and components.

/** Where a path of the open folder is on disk ("" = the folder); null when none is open. */
export function absolutePath(rel: string): string | null {
  const ws = store.get().workspace;
  return ws ? absPath(ws, rel) : null;
}

export function fileAt(path: string | null): CodeFile | undefined {
  if (path === null) return undefined;
  return store.get().files.find((f) => f.path === path);
}

/** An open file by its id, wherever it is now. */
export function fileById(id: string): CodeFile | undefined {
  return store.get().files.find((f) => f.id === id);
}

export function activeFile(): CodeFile | undefined {
  return fileAt(store.get().activePath);
}

export function updateFile(path: string, patch: Partial<CodeFile>): void {
  store.update((s) => ({
    files: s.files.map((f) => (f.path === path ? { ...f, ...patch } : f)),
  }));
}

/** A file that hasn't run yet. */
export function idleRun(path: string | null): RunState {
  return {
    running: false,
    path,
    result: null,
    startedAt: 0,
    needsLanguage: false,
    fills: NOTHING,
    runId: null,
    phase: null,
    interactive: false,
    stdinOpen: false,
  };
}

const IDLE = idleRun(null);

/** A file's current or last run (an idle state when it hasn't run). */
export function runOf(path: string | null, state: AppState = store.get()): RunState {
  return (path !== null && state.runs[path]) || (path === null ? IDLE : idleRun(path));
}

/** The active file's run. */
export function activeRun(state: AppState = store.get()): RunState {
  return runOf(state.activePath, state);
}

export function setRun(path: string, patch: Partial<RunState>): void {
  store.update((s) => ({ runs: { ...s.runs, [path]: { ...(s.runs[path] ?? idleRun(path)), ...patch, path } } }));
}

/** The file whose program is running (one runs at a time), or null. */
export function runningPath(): string | null {
  return Object.values(store.get().runs).find((r) => r.running)?.path ?? null;
}

export function setLayout(patch: Partial<Layout>): void {
  store.update((s) => ({ layout: { ...s.layout, ...patch } }));
}

let toastSeq = 0;

/** At most this many notes show at once. */
const MAX_TOASTS = 4;

/**
 * Shows a note at the bottom right, under the ones already there (none is replaced). The
 * same note again only starts over (as a new one, at the bottom), except ones with a brief
 * button. Past MAX_TOASTS, the
 * oldest without a button goes. Returns its id (dismissToast).
 */
export function showToast(message: string, kind: Toast['kind'] = 'error', action?: ToastAction): number {
  const id = ++toastSeq;
  store.update((s) => {
    const toasts = s.toasts.filter((t) => t.message !== message || t.kind !== kind || t.action?.brief);
    toasts.push({ id, message, kind, ...(action ? { action } : {}) });
    while (toasts.length > MAX_TOASTS) {
      const i = toasts.findIndex((t) => !t.action);
      toasts.splice(Math.max(i, 0), 1); // all have buttons: the oldest
    }
    return { toasts };
  });
  return id;
}

/** Takes a note away (clicked, used, or its time is up). */
export function dismissToast(id: number): void {
  store.update((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
}
