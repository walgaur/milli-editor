// Which files changed since the last commit (when the open folder is in a git repository),
// for the explorer's markers and Show Changes. The server keeps it current and sends it on
// the page's event stream; it's also asked for when the folder or the setting changes and
// when the window gets focus back.
import * as api from '../api/client';
import type { GitStatus } from '../api/types';
import { store } from './appState';
import { Store } from './store';

export interface GitState {
  repo: boolean;
  /** Changed path → code ("M", "A", "D", "R", "U", "C"); a new folder ends with "/". */
  files: Record<string, string>;
  /** Folders holding a change (not the open folder itself, ""). */
  folders: Set<string>;
}

export const gitStore = new Store<GitState>({ repo: false, files: {}, folders: new Set() });

export function applyGitStatus(status: GitStatus): void {
  const files = status.files ?? {};
  const folders = new Set<string>();
  for (const path of Object.keys(files)) {
    const parts = path.replace(/\/$/, '').split('/');
    for (let i = 1; i < parts.length; i++) folders.add(parts.slice(0, i).join('/'));
    if (path.endsWith('/')) folders.add(path.slice(0, -1));
  }
  gitStore.set({ repo: status.repo, files, folders });
}

/**
 * A file's code, or "" if it hasn't changed. Files inside a folder that's new as a whole
 * are new too.
 */
export function gitCode(path: string): string {
  const { files } = gitStore.get();
  const own = files[path];
  if (own) return own;
  for (let i = path.lastIndexOf('/'); i > 0; i = path.lastIndexOf('/', i - 1)) {
    if (files[`${path.slice(0, i)}/`]) return 'U';
  }
  return '';
}

/** Whether a folder has changes inside. */
export function gitFolderChanged(path: string): boolean {
  return gitStore.get().folders.has(path);
}

/** Changes can be shown for files that are in the tree and changed. */
export function canShowChanges(path: string): boolean {
  const code = gitCode(path);
  return code !== '' && code !== 'D';
}

export const GIT_LABELS: Record<string, string> = {
  M: 'Modified',
  A: 'Added',
  R: 'Renamed',
  U: 'New (not in git yet)',
  C: 'Conflict',
  D: 'Deleted',
};

let asking = false;

/** Asks the server for the status now. */
export async function refreshGit(): Promise<void> {
  if (asking || store.get().unauthorized) return;
  asking = true;
  try {
    applyGitStatus(await api.getGitStatus());
  } catch {
    // The markers are a hint; they come with the next event.
  } finally {
    asking = false;
  }
}

/** Asks again when the folder or the setting changes, and when the window gets focus. */
export function watchGit(): void {
  store.select(
    (s) => `${s.workspace?.root ?? ''}|${s.settings.editor.gitChanges}`,
    () => void refreshGit(),
  );
  window.addEventListener('focus', () => void refreshGit());
}
