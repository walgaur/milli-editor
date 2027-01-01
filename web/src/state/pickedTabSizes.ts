// Tab sizes picked for an open file (status bar, Ctrl+K), which count over what its text and
// the setting say. Kept over a reload of the page (sessionStorage) until the file is closed.
const KEY = 'milli.tabSizes';

const picked = new Map<string, number>(read());

function read(): [string, number][] {
  try {
    return Object.entries(JSON.parse(sessionStorage.getItem(KEY) ?? '{}') as Record<string, number>);
  } catch {
    return [];
  }
}

function write(): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(Object.fromEntries(picked)));
  } catch {
    // only until the next reload then
  }
}

export function pickedTabSize(path: string): number | undefined {
  return picked.get(path);
}

/** `size` undefined: the file is closed, nothing is picked any more. */
export function setPickedTabSize(path: string, size: number | undefined): void {
  if (picked.get(path) === size) return;
  if (size === undefined) picked.delete(path);
  else picked.set(path, size);
  write();
}
