// A save names only a file, by its path in the open folder. While the server opens another
// folder, or renames something, what that path means is about to change, so a save sent now
// could land in the wrong folder or bring back the old name: saves wait until it's done.
import { store } from './appState';

let holds = 0;
let released: Promise<void> | null = null;
let release = (): void => {};

/** Settles once saves may go (null = now). Ask again after waiting: they may be held once more. */
export function savesHeld(): Promise<void> | null {
  return released;
}

/** Runs `change` with every save waiting for it. Nothing in it may wait for a save. */
export async function holdSaves<T>(change: () => Promise<T>): Promise<T> {
  if (holds++ === 0) released = new Promise((resolve) => (release = resolve));
  try {
    return await change();
  } finally {
    if (--holds === 0) {
      released = null;
      release();
    }
  }
}

/** Runs `open` (the request, then closing the old folder's files): saves wait, and nothing can be typed. */
export async function whileFolderOpens<T>(open: () => Promise<T>): Promise<T> {
  store.set({ folderOpening: true });
  try {
    return await holdSaves(open);
  } finally {
    store.set({ folderOpening: false });
  }
}
