// Milli is open in one place at a time: one tab, in one browser, on one device. A page
// claims the editor before it loads anything; while another page has it, this page only
// says so and offers "Use here". Taking over moves the session: the page that had the
// editor hands its open files, unsaved edits and STDIN text over through the server, and
// then shows the same "open elsewhere" screen. The server refuses changes from pages that
// don't have the editor, so a forgotten tab waking up can't save over anything.
import * as api from '../api/client';
import { ErrorCode } from '../api/types';
import { h } from '../util/dom';
import { logo } from '../util/logo';
import { basename } from '../util/paths';
import { getTab, showToast, store } from './appState';
import { getContent } from './documents';
import { flushLayout } from './layout';
import { stopPageEvents } from './pageEvents';
import { flushSettings } from './settings';
import { activateTab, closeTab, isUnsaved, openFile, openWithEdits } from './tabs';
import { flushTerminalLayout } from './terminal';
import { flushCaseSaves } from './testcases';

/** What a page that lost the editor leaves for the one that took it. */
interface Handoff {
  /** The folder the paths are in. */
  root: string;
  /** Open files in tab order; `edits` for the unsaved ones. */
  tabs: { path: string; edits?: { content: string; baseVersion: string } }[];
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

/** Replaces the page with "open somewhere else" and a "Use here" button. */
export function showOpenElsewhere(note = ''): void {
  const useHere = h('button', {
    class: 'btn btn-primary',
    text: 'Use here',
    attrs: { type: 'button' },
    on: {
      click: () => {
        const url = new URL(location.href);
        url.searchParams.set(HERE, '');
        location.replace(url);
      },
    },
  });
  document.body.replaceChildren(
    h('div', { class: 'unauthorized' }, [
      h('div', { class: 'unauthorized-card open-elsewhere' }, [
        logo('hero'),
        h('p', { text: 'Milli editor is open in another tab or browser.' }),
        note ? h('p', { class: 'open-elsewhere-note', text: note }) : null,
        useHere,
      ]),
    ]),
  );
  useHere.focus();
}

/** Another page took the editor: hand the session over, then step aside. */
export async function leaveEditor(): Promise<void> {
  if (left) return;
  left = true;
  stopPageEvents();
  // Save what was pending (the server allows it for a moment after losing the editor).
  flushSettings();
  flushLayout();
  flushTerminalLayout();
  await flushCaseSaves().catch(() => {});

  const s = store.get();
  let note = '';
  if (s.workspace) {
    const data: Handoff = {
      root: s.workspace.root,
      tabs: s.tabs
        .filter((t) => t.status === 'ready')
        .map((t) =>
          isUnsaved(t)
            ? { path: t.path, edits: { content: getContent(t.path) ?? '', baseVersion: t.deletedOnDisk ? '' : t.diskVersion } }
            : { path: t.path },
        ),
      active: s.activePath,
      stdin: Object.fromEntries(Object.entries(s.stdin).filter(([, v]) => v !== '')),
    };
    try {
      await api.handOver(data);
    } catch (err) {
      if (s.tabs.some(isUnsaved)) {
        left = false; // closing should still warn: the edits are only here
        note = `Your unsaved changes couldn't be moved (${api.errorMessage(err)}). They are lost if you close or reload this page.`;
      }
    }
  }
  showOpenElsewhere(note);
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
  store.update((s) => ({ stdin: { ...data.stdin, ...Object.fromEntries(Object.entries(s.stdin).filter(([, v]) => v !== '')) } }));
  const lost: string[] = [];
  for (const tab of data.tabs) {
    if (tab.edits) {
      if (!(await openWithEdits(tab.path, tab.edits.content, tab.edits.baseVersion))) lost.push(basename(tab.path));
    } else if (!getTab(tab.path)) {
      await openFile(tab.path);
      if (getTab(tab.path)?.status === 'error') await closeTab(tab.path); // gone since
    }
  }
  if (data.active && getTab(data.active)) activateTab(data.active);
  if (lost.length > 0) showToast(`Couldn't bring over unsaved changes in ${lost.join(', ')}.`);
}
