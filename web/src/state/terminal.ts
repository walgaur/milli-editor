// The terminals: shells that run on the server, each shown in a tab of the dock (state/dock.ts
// says where). This starts and ends them, and matches them with the server's after a reload, a
// restart or a lost connection. A terminal keeps its id, and with it its tab; its session changes
// when its shell has to be started again.
import * as api from '../api/client';
import type { TerminalKey } from '../dock/layout';
import type { Place } from '../dock/moves';
import { isTerminal, paneOf, seenTabs, seesTerminal } from '../dock/moves';
import { relPath } from '../util/paths';
import { showToast, store, type Terminal } from './appState';
import { addTerminal, hideTerminals, putTerminals, setTerminals, showTerminals, tabOfTerminal } from './dock';

/** As many as the server runs. */
const MAX_TERMINALS = 10;

const all = (): Terminal[] => store.get().terminals;
const bySession = (session: string): Terminal | undefined => all().find((t) => t.session === session);

export function terminalOf(tab: TerminalKey): Terminal | undefined {
  return all().find((t) => tabOfTerminal(t.id) === tab);
}

function change(id: number, patch: Partial<Terminal>): void {
  setTerminals(all().map((t) => (t.id === id ? { ...t, ...patch } : t)));
}

/** The terminal the keyboard was in last. */
let last: TerminalKey | '' = '';
store.select(
  ({ dock }) => dock.panes[dock.focus]?.front ?? '',
  (front) => {
    if (isTerminal(front)) last = front;
  },
);

function lastUsed(): TerminalKey | undefined {
  const { dock } = store.get();
  if (isTerminal(last) && paneOf(dock, last)) return last;
  return seenTabs(dock).find(isTerminal) ?? Object.values(dock.panes).flatMap((p) => p.tabs.filter(isTerminal))[0];
}

/**
 * The folder the shown terminal is in, relative to the open folder ("" is the open folder
 * itself), or null when none is shown or it's elsewhere.
 */
export function terminalFolder(): string | null {
  const { workspace: ws, dock } = store.get();
  const seen = seenTabs(dock).filter(isTerminal);
  const tab = seen.find((k) => k === last) ?? seen[0];
  const cwd = tab && terminalOf(tab)?.cwd;
  return ws && cwd ? relPath(ws, cwd) : null;
}

/** What runs in a terminal and its folder (kept, for a shell started again). */
export function setInfo(session: string, title: string, cwd: string): void {
  const t = bySession(session);
  if (t && (t.title !== title || t.cwd !== cwd)) change(t.id, { title, cwd });
}

// ---------------------------------------------------------------- starting them

/** When this page started each shell. */
const startedAt = new Map<string, number>();
const startedWithin = (session: string, ms: number): boolean => Date.now() - (startedAt.get(session) ?? 0) < ms;

/** A shell nobody can have ended yet by typing: it ends by itself (a wrong shell setting). */
const ENDS_BY_ITSELF_MS = 1000;
/**
 * Shells started in place of one that was gone. One that's gone again this soon isn't
 * replaced once more: Milli would start a shell that ends by itself for ever.
 */
const replacements = new Set<string>();
const REPLACED_ONCE_MS = 10_000;

function sayShellEnds(): void {
  showToast('The shell ended as soon as it started (Settings → Terminal).');
}

async function startShell(cwd: string): Promise<Omit<Terminal, 'id' | 'name'> | null> {
  try {
    const t = await api.newTerminal(cwd, 100, 30);
    startedAt.set(t.id, Date.now());
    return { session: t.id, title: t.title, cwd: t.cwd };
  } catch (err) {
    showToast(`Couldn't open a terminal: ${api.errorMessage(err)}`);
    return null;
  }
}

const freeId = (taken: readonly Terminal[]): number => Math.max(0, ...taken.map((t) => t.id)) + 1;

/** The check against the server's terminals, shared by every caller; null until asked (and again after the terminal is turned off). */
let checking: Promise<boolean> | null = null;

/** Checks once (see check); callers at the same time share it. A failed check is tried again next time. */
export function ensureChecked(): Promise<boolean> {
  checking ??= check().then((ok) => {
    if (!ok) {
      checking = null;
      hideTerminals();
    }
    return ok;
  });
  return checking;
}

/**
 * Matches the terminals with the ones running on the server: one whose shell is gone gets a new
 * one in its folder; a shell that runs in none gets a tab. False when terminals can't be used.
 */
async function check(): Promise<boolean> {
  let list: Awaited<ReturnType<typeof api.getTerminals>>;
  try {
    list = await api.getTerminals();
  } catch (err) {
    showToast(`Couldn't open the terminal: ${api.errorMessage(err)}`);
    return false;
  }
  if (list.disabled) {
    showToast(list.disabled);
    return false;
  }
  const running = new Map(list.terminals.map((t) => [t.id, t]));
  const found = new Map<number, Partial<Terminal> | null>();
  for (const { id, session, cwd } of all()) {
    const runs = running.get(session);
    if (runs) {
      running.delete(session);
      found.set(id, { title: runs.title, cwd: runs.cwd });
      continue;
    }
    const ends = replacements.has(session) && startedWithin(session, REPLACED_ONCE_MS);
    if (ends) sayShellEnds();
    const fresh = ends ? null : await startShell(cwd);
    if (fresh) replacements.add(fresh.session);
    found.set(id, fresh);
  }
  // (One may have been closed meanwhile.)
  const next = all().flatMap((t) => (found.get(t.id) === null ? [] : [{ ...t, ...found.get(t.id) }]));
  for (const t of running.values()) {
    if (next.length < MAX_TERMINALS) next.push({ id: freeId(next), session: t.id, title: t.title, cwd: t.cwd, name: '' });
  }
  setTerminals(next);
  return true;
}

/** Starts a terminal and shows it: a tab beside the one used last (or `near`), or a pane at that side of it. */
async function start(cwd: string, near = lastUsed(), side?: 'right' | 'bottom'): Promise<void> {
  if (all().length >= MAX_TERMINALS) {
    showToast(`At most ${MAX_TERMINALS} terminals.`);
    return;
  }
  const shell = await startShell(cwd);
  if (shell) addTerminal({ id: freeId(all()), name: '', ...shell }, near, side);
}

/** A new terminal in `cwd` (absolute, or relative to the open folder; "" = the open folder). */
export async function newTerminal(cwd = '', near?: TerminalKey): Promise<void> {
  if (await ensureChecked()) await start(cwd, near);
}

/** Starts one where there's none, without showing it: something is about to give it a place. */
export async function ensureTerminal(): Promise<void> {
  if (all().length > 0 || !store.get().settings.terminal.enabled || !(await ensureChecked()) || all().length > 0) return;
  const shell = await startShell('');
  if (shell) setTerminals([{ id: 1, name: '', ...shell }]);
}

/** Sends every terminal to one place (starting one if there is none). */
export async function placeTerminals(where: Place): Promise<void> {
  await ensureTerminal();
  const tab = lastUsed();
  if (tab) putTerminals(tab, where);
}

/** Another terminal beside this one (or the one used last), or below it, in the same folder. */
export async function splitTerminal(side: 'right' | 'bottom', tab = lastUsed()): Promise<void> {
  if (!tab || !seesTerminal(store.get().dock)) await openTerminals();
  else if (await ensureChecked()) await start(terminalOf(tab)?.cwd ?? '', tab, side);
}

// ---------------------------------------------------------------- showing and hiding them

/** Shows the terminals and goes to the one used last (starting one if there is none). */
async function openTerminals(): Promise<void> {
  if (!(await ensureChecked())) return;
  const tab = lastUsed();
  if (tab) showTerminals(tab);
  else await start('');
}

/** The top bar's button and the command bar: hides the terminals while one can be seen, else shows them. */
export function showOrHideTerminals(): void {
  if (seesTerminal(store.get().dock)) hideTerminals();
  else void openTerminals();
}

/** Ctrl+`: shows the terminals and goes there; with the keyboard there already, hides them. */
export function toggleTerminals(): void {
  const { dock } = store.get();
  const inside = document.activeElement?.closest<HTMLElement>('.pane')?.dataset.pane === dock.focus;
  if (inside && isTerminal(dock.panes[dock.focus].front)) hideTerminals();
  else void openTerminals();
}

/**
 * Whether a key goes to the shell: it comes from a terminal itself (xterm), not from the boxes
 * around it (find, a tab being renamed), where Milli's shortcuts work as anywhere.
 */
export function isInTerminal(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('.terminal-part .xterm') !== null;
}

// ---------------------------------------------------------------- names, and closing them

/** The longest name. */
export const MAX_NAME = 40;

/** Names a terminal; an empty name goes back to naming it after what runs in it. */
export function renameTerminal(tab: TerminalKey, name: string): void {
  const clean = [...name.replace(/\p{Cc}/gu, '').trim()].slice(0, MAX_NAME).join('').trim();
  const t = terminalOf(tab);
  if (t) change(t.id, { name: clean });
}

/** Closes a terminal and ends its shell. */
export function closeTerminal(tab: TerminalKey): void {
  const t = terminalOf(tab);
  if (!t) return;
  api.closeTerminal(t.session).catch(() => {});
  setTerminals(all().filter((x) => x !== t));
}

/** A shell ended: its tab goes. */
export function terminalEnded(session: string): void {
  if (startedWithin(session, ENDS_BY_ITSELF_MS)) sayShellEnds();
  setTerminals(all().filter((t) => t.session !== session));
}

// ---------------------------------------------------------------- lost, and turned off

/** How long a lost terminal waits for Milli to answer again (tries × wait). */
const LOST_TRIES = 40;
const LOST_WAIT_MS = 1500;
let relinking: Promise<void> | null = null;

/**
 * A terminal's connection is gone without its shell having exited: Milli stopped (it restarts by
 * itself as a new version after an upgrade) and its terminals with it. Once Milli answers again,
 * those whose shell is gone get a new one in their folder (check).
 */
export function terminalLost(): Promise<void> {
  // Every lost one is handled by the one check.
  relinking ??= (async () => {
    for (let i = 0; i < LOST_TRIES; i++) {
      try {
        await api.getTerminals();
        break;
      } catch {
        await new Promise((r) => setTimeout(r, LOST_WAIT_MS));
      }
    }
    checking = null;
    await ensureChecked();
  })().finally(() => {
    relinking = null;
  });
  return relinking;
}

// Turned off in Settings: the server ends every terminal; the tabs go at once (the ones not
// shown wouldn't hear of it), and it's checked again when turned back on.
store.select(
  (s) => s.settings.terminal.enabled,
  (on, was) => {
    if (on || was === undefined) return;
    checking = null;
    setTerminals([]);
  },
);
