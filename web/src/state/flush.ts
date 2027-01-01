// Saving what isn't saved yet, in one place: the page going away, the page handing the editor
// to another one, and Milli answering again after it couldn't be reached all use it.
import { boardHeldUp, flushBoardLayout, flushBoardSave } from './board';
import { hasUnsavedFiles } from './codeFiles';
import { flushDock } from './dock';
import { flushLayout } from './layout';
import { flushOpenFiles, stdinHeldUp } from './reopen';
import { flushSettings } from './settings';
import { flushTerminalLayout } from './terminal';
import { casesHeldUp, flushCaseSaves } from './testcases';

/**
 * Sends every change still waiting for its debounce, or whose save failed: settings, the
 * layout, the terminal's and the board's layout, STDIN texts, test cases and the board's drawing (the
 * files themselves are saved by the person, or by autosave). It never rejects.
 */
export function flushPending(): Promise<void> {
  flushSettings();
  flushLayout();
  flushDock();
  flushTerminalLayout();
  flushBoardLayout();
  return Promise.all([flushOpenFiles(), flushCaseSaves(), flushBoardSave()])
    .then(() => {})
    .catch(() => {});
}

/** Test cases, STDIN texts or a drawing that couldn't be saved (a save failed, or one is too long). */
export function workHeldUp(): boolean {
  return casesHeldUp() || stdinHeldUp() || boardHeldUp();
}

/**
 * Whether leaving the page now would lose work: files with unsaved edits, or what's held up. What's only waiting for its debounce doesn't
 * count (flushPending sends it), so ask before flushing, or once that's done.
 */
export function wouldLoseWork(): boolean {
  return hasUnsavedFiles() || workHeldUp();
}
