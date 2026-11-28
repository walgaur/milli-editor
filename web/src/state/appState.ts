// The central application state and the single store instance.
import type { Language, RunResult, Settings, TreeEntry, Workspace } from '../api/types';
import { Store } from './store';
import { defaultSettings } from './settingsDefaults';

export type TabStatus = 'loading' | 'ready' | 'binary' | 'too_large' | 'error';

/** Why a tab shows a notice bar. */
export type TabNotice =
  | 'conflict' // a save was rejected because the file changed on disk
  | 'external' // the file changed on disk while the tab had unsaved changes
  | null;

export interface Tab {
  /** Workspace-relative, "/"-separated path; the tab's identity. */
  path: string;
  status: TabStatus;
  /** Explanation for non-ready statuses. */
  message: string;
  /** Editor content differs from what was last loaded/saved. */
  dirty: boolean;
  saving: boolean;
  /** Version token of the disk content the editor is based on. */
  diskVersion: string;
  /** The file was deleted on disk while open. */
  deletedOnDisk: boolean;
  notice: TabNotice;
}

export interface RunState {
  running: boolean;
  /** Path of the file being (or last) run. */
  path: string | null;
  result: RunResult | null;
  startedAt: number;
  /** Run was requested but the file has no language; the dropdown should be highlighted. */
  needsLanguage: boolean;
}

export interface TreeState {
  /** Loaded children per directory path ("" = root). */
  children: Record<string, TreeEntry[]>;
  expanded: Record<string, boolean>;
}

export interface Layout {
  explorerVisible: boolean;
  explorerWidth: number;
  ioPanelWidth: number;
  stdinHeight: number;
}

export type ModalKind = 'settings' | 'openFolder' | null;

export interface Toast {
  id: number;
  message: string;
  kind: 'info' | 'error';
}

export interface AppState {
  unauthorized: boolean;
  workspace: Workspace | null;
  languages: Language[];
  settings: Settings;
  /** Absolute file path → language id. */
  overrides: Record<string, string>;
  layout: Layout;
  tree: TreeState;
  tabs: Tab[];
  activePath: string | null;
  run: RunState;
  stdin: string;
  modal: ModalKind;
  toast: Toast | null;
}

export const DEFAULT_LAYOUT: Layout = {
  explorerVisible: true,
  explorerWidth: 240,
  ioPanelWidth: 420,
  stdinHeight: 160,
};

export const store = new Store<AppState>({
  unauthorized: false,
  workspace: null,
  languages: [],
  settings: defaultSettings(),
  overrides: {},
  layout: { ...DEFAULT_LAYOUT },
  tree: { children: {}, expanded: {} },
  tabs: [],
  activePath: null,
  run: { running: false, path: null, result: null, startedAt: 0, needsLanguage: false },
  stdin: '',
  modal: null,
  toast: null,
});

// Small typed helpers shared by actions and components.

export function getTab(path: string | null): Tab | undefined {
  if (path === null) return undefined;
  return store.get().tabs.find((t) => t.path === path);
}

export function activeTab(): Tab | undefined {
  return getTab(store.get().activePath);
}

export function updateTab(path: string, patch: Partial<Tab>): void {
  store.update((s) => ({
    tabs: s.tabs.map((t) => (t.path === path ? { ...t, ...patch } : t)),
  }));
}

export function setRun(patch: Partial<RunState>): void {
  store.update((s) => ({ run: { ...s.run, ...patch } }));
}

export function setLayout(patch: Partial<Layout>): void {
  store.update((s) => ({ layout: { ...s.layout, ...patch } }));
}

let toastSeq = 0;

export function showToast(message: string, kind: Toast['kind'] = 'error'): void {
  store.set({ toast: { id: ++toastSeq, message, kind } });
}
