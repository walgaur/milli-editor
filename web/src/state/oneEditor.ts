// Milli is open in one place at a time: one tab, in one browser, on one device. A page
// claims the editor before it loads anything; while another page has it, this page only
// says so and offers "Use here". Taking over moves the session: the page that had the
// editor hands its open files, unsaved edits and STDIN text over through the server, and
// then shows the same "open elsewhere" screen. The server refuses changes from pages that
// don't have the editor, so a forgotten tab waking up can't save over anything.
import * as api from '../api/client';
import { ErrorCode } from '../api/types';
import { basename } from '../util/paths';
import { fileAt, showToast, store } from './appState';
import { activateFile, closeFile, isUnsaved, openFile, openWithEdits } from './codeFiles';
import { getContent } from './documents';
import { flushPending } from './flush';
import { stopPageEvents } from './pageEvents';
import { allStdin, takeStdin } from './stdin';
import { pickCaseAt, pickedCaseAt } from './testcases';

/** What a page that lost the editor leaves for the one that took it. */
interface Handoff {
  /** The folder the paths are in. */
  root: string;
  /** Open files in tab order: the test case picked in each (its position), and `edits` for the unsaved ones. */
  tabs: { path: string; case?: number; edits?: { content: string; baseVersion: string } }[];
  active: string | null;
  /** STDIN text per file. */
  stdin: Record<string, string>;
}

/** "?here" in the address: this page was opened with "Use here" and takes the editor. */
const HERE = 'here';
/**
 * A reload's old page, or a browser that was killed, may still hold the editor for a moment
 * (the server waits 1.5 s for a dropped connection to come back): retry for a little longer.
 */
const CLAIM_RETRIES = 5;
const CLAIM_RETRY_MS = 400;

let left = false;

/** This page lost the editor (its unsaved edits went with it: closing needs no warning). */
export function leftEditor(): boolean {
  return left;
}

/**
 * Claims the editor for this page. Returns false if it's open elsewhere; the page then
 * shows that instead of loading. Other failures return true: loading shows what's wrong.
 */
export async function claimEditor(): Promise<boolean> {
  const url = new URL(location.href);
  const takeover = url.searchParams.has(HERE);
  if (takeover) {
    url.searchParams.delete(HERE);
    history.replaceState(history.state, '', url);
  }
  for (let attempt = 0; ; attempt++) {
    try {
      await api.claimEditor(takeover);
      return true;
    } catch (err) {
      if (!api.isApiError(err, ErrorCode.OpenElsewhere)) return true;
      if (attempt >= CLAIM_RETRIES) return false;
      await new Promise((r) => setTimeout(r, CLAIM_RETRY_MS));
    }
  }
}

/** Opens this page again, taking the editor over ("Use here"). */
export function useHere(): void {
  const url = new URL(location.href);
  url.searchParams.set(HERE, '');
  location.replace(url);
}

/**
 * Another page took the editor: hand the session over, then step aside. Resolves with a
 * note for the "open elsewhere" screen ("" when all went well), or null if this page had
 * already left (it's called from the stream's event and from a refused change).
 */
export async function leaveEditor(): Promise<string | null> {
  if (left) return null;
  left = true;
  stopPageEvents();
  // Save what was pending (the server allows it for a moment after losing the editor).
  await flushPending();
  return handOver();
}

/**
 * Sends the session to the page that has the editor. Resolves with a note when that failed and
 * unsaved edits are still only here; it can be called again then.
 */
export async function handOver(): Promise<string> {
  const s = store.get();
  if (!s.workspace) return '';
  const data: Handoff = {
    root: s.workspace.root,
    tabs: s.files
      .filter((t) => t.status === 'ready')
      .map((t) => ({
        path: t.path,
        case: pickedCaseAt(t.path),
        ...(isUnsaved(t) ? { edits: { content: getContent(t.path) ?? '', baseVersion: t.deletedOnDisk ? '' : t.diskVersion } } : {}),
      })),
    active: s.activePath,
    stdin: allStdin(),
  };
  try {
    await api.handOver(data);
    left = true;
  } catch (err) {
    if (s.files.some(isUnsaved)) {
      left = false; // closing should still warn: the edits are only here
      return `Your unsaved changes couldn't be moved (${api.errorMessage(err)}). They are lost if you close or reload this page.`;
    }
  }
  return '';
}

/** Picks up the session another page left for this one (when it took the editor over). */
export async function collectHandoffs(): Promise<void> {
  let list: Handoff[];
  try {
    list = await api.collectHandoffs<Handoff>();
  } catch {
    return;
  }
  for (const data of list) await apply(data);
}

async function apply(data: Handoff): Promise<void> {
  const ws = store.get().workspace;
  const edited = data.tabs.filter((t) => t.edits);
  if (!ws || ws.root !== data.root) {
    if (edited.length > 0) showToast(`Unsaved changes from the other tab are for another folder and couldn't be brought over.`);
    return;
  }
  takeStdin(data.stdin);
  const lost: string[] = [];
  for (const tab of data.tabs) {
    if (tab.case) pickCaseAt(tab.path, tab.case);
    if (tab.edits) {
      if (!(await openWithEdits(tab.path, tab.edits.content, tab.edits.baseVersion))) lost.push(basename(tab.path));
    } else if (!fileAt(tab.path)) {
      await openFile(tab.path);
      if (fileAt(tab.path)?.status === 'error') await closeFile(tab.path); // gone since
    }
  }
  if (data.active && fileAt(data.active)) activateFile(data.active);
  if (lost.length > 0) showToast(`Couldn't bring over unsaved changes in ${lost.join(', ')}.`);
}
