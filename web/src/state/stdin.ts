// Each file's STDIN text (the Input box), kept while the page is open. Not in the app store:
// only the box and a run read it, and a store change per keystroke would wake every subscriber.

import { createEmitter } from '../util/emitter';
import { isWithin, replacePrefix } from '../util/paths';

const texts = new Map<string, string>();
const taken = createEmitter<void>();
/** The file whose text changed: typed, or moved by a rename. */
const edited = createEmitter<string>();

/** A file's STDIN text ("" when none). */
export function stdinOf(path: string | null): string {
  return (path !== null && texts.get(path)) || '';
}

/** Sets a file's STDIN text (typed in the box: the box already shows it, so no one is told). */
export function setStdin(path: string, text: string): void {
  if (text === '') texts.delete(path);
  else texts.set(path, text);
  edited.emit(path);
}

/** Calls `listener` with the file after each edit typed in a STDIN box, and after a rename moves a text. */
export function onStdinEdit(listener: (path: string) => void): void {
  edited.on(listener);
}

/** Every file's STDIN text (for handing the session to another page). */
export function allStdin(): Record<string, string> {
  return Object.fromEntries(texts);
}

/** Takes the texts another page handed over; a text typed here meanwhile wins. */
export function takeStdin(from: Record<string, string>): void {
  for (const [path, text] of Object.entries(from)) if (text !== '' && !texts.has(path)) texts.set(path, text);
  taken.emit();
}

/** A file or folder closed or deleted: its texts go. */
export function forgetStdin(path: string): void {
  for (const p of [...texts.keys()]) if (isWithin(p, path)) texts.delete(p);
}

/** A file or folder was renamed: its texts follow. */
export function renameStdin(from: string, to: string): void {
  for (const [p, text] of [...texts.entries()]) {
    if (!isWithin(p, from)) continue;
    texts.delete(p);
    texts.set(replacePrefix(p, from, to), text);
    edited.emit(replacePrefix(p, from, to));
  }
}

/** Called when texts change other than by typing (a handover). */
export function onStdinTaken(listener: () => void): void {
  taken.on(listener);
}
