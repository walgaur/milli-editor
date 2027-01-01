// While the server opens another folder, the old one's tabs are still here (they close once
// it's open). A save names only the file, not the folder, so one sent now could land in the
// new folder: saves wait until it's settled which folder is open.
import { store } from './appState';

let opening: Promise<void> | null = null;

/** Settles once the folder being opened is open, or couldn't be (null = none is being opened). */
export function folderOpening(): Promise<void> | null {
  return opening;
}

/** Runs `open` (the request, then closing the old folder's tabs) with every save waiting for it. */
export async function whileFolderOpens<T>(open: () => Promise<T>): Promise<T> {
  let settle = (): void => {};
  opening = new Promise((resolve) => (settle = resolve));
  store.set({ folderOpening: true });
  try {
    return await open();
  } finally {
    opening = null;
    store.set({ folderOpening: false });
    settle();
  }
}
