// Per-file test cases (I/O tab, test case mode). The server keeps them in the open folder
// (.milli/tests, so they go into git) or, for the temporary files, in Milli's data folder.
// They're loaded when a file is shown and saved ~0.5 s after an edit, from the version
// they were read at: when they changed on disk meanwhile (a git pull), the save is refused
// and the person chooses (notice). A change on disk is read again when nothing is waiting
// to be saved. Run results (outputs) are kept here in memory only. Keys are
// workspace-relative paths, like tabs.
import * as api from '../api/client';
import { ErrorCode, MAX_TEST_CASES, type OutputStream, type RunResult, type TestCase, type TestCases } from '../api/types';
import { type Comparison, compareOutput } from '../util/compare';
import { createEmitter } from '../util/emitter';
import { isWithin, replacePrefix } from '../util/paths';
import { overTestLimit } from '../util/size';
import { dismissToast, showToast } from './appState';
import { onFileClosed, onFileDeleted, onFileMoved } from './files';
import { savesHeld } from './holdSaves';
import { visiblePanels } from './panels';
import { stdinOf } from './stdin';

export type OutputSegment = { stream: Exclude<OutputStream, 'compile'>; data: string };

/** One case's last run. */
export interface CaseOutcome {
  state: 'queued' | 'running' | 'done';
  result: RunResult | null;
  /**
   * The case as it was run: its result is judged against this expected output, so editing
   * the case afterwards never changes the result (only running it again does).
   */
  ranWith: { input: string; expected: string };
  /** stdout and stderr in the order they arrived. */
  segments: OutputSegment[];
  stdout: string;
}

/** The compile step of a file's last case run. */
export interface CompileOutcome {
  output: string;
  /** compile_error, toolchain_missing, … ; null while running or when it compiled. */
  failure: RunResult | null;
}

export interface FileCases {
  /**
   * failed: they couldn't be loaded (Milli couldn't be reached), so what's saved isn't known.
   * unreadable: the saved cases can't be read (a typo, a merge conflict). See problem.
   */
  status: 'loading' | 'ready' | 'failed' | 'unreadable';
  cases: TestCase[];
  /** The version of the saved cases these started from ('' = none saved). */
  version: string;
  /** Where they're kept, relative to the open folder ('' = Milli's data folder). */
  file: string;
  /**
   * Saving stopped: the saved cases changed on disk since they were read ('changed'), or
   * can't be read ('unreadable'). Edits stay here until the person picks.
   */
  notice: 'changed' | 'unreadable' | null;
  /** Why they can't be loaded or read (status or notice), and which file ('' = not about one). */
  problem: { message: string; file: string } | null;
  selected: string;
  outcomes: Map<string, CaseOutcome>;
  compile: CompileOutcome | null;
  /** Ids of cases over the size limit: none of the file's cases are saved until they fit. */
  tooLarge: Set<string>;
  /** Edited, and the edits haven't been sent (or couldn't be). */
  unsaved: boolean;
}

export type CasesChange =
  | { kind: 'cases'; path: string } // list, selection, content or outcome status changed
  | { kind: 'output'; path: string; id: string; segment: OutputSegment } // live output
  | { kind: 'compile'; path: string; data: string }; // live compiler output

const files = new Map<string, FileCases>();
const changes = createEmitter<CasesChange>();
const SAVE_DELAY = 500;
// What waits is kept by the cases themselves, not by their file's path: a rename may come first.
const pendingSaves = new Map<FileCases, ReturnType<typeof setTimeout>>();
/** Saves on their way to the server, and cases to read again once theirs is done. */
const savesInFlight = new Map<FileCases, Promise<void>>();
const reloadAfterSave = new Set<FileCases>();

export function onCasesChange(listener: (change: CasesChange) => void): () => void {
  return changes.on(listener);
}

function emit(change: CasesChange): void {
  changes.emit(change);
}

function changed(path: string): void {
  emit({ kind: 'cases', path });
}

export function fileCases(path: string): FileCases | undefined {
  return files.get(path);
}

/** Where these cases' file is now (undefined: they were dropped). */
function pathOf(entry: FileCases): string | undefined {
  for (const [path, e] of files) if (e === entry) return path;
  return undefined;
}

let idSeq = 0;
function newId(): string {
  return `${Date.now().toString(36)}${(++idSeq).toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

function emptyCase(input = ''): TestCase {
  return { id: newId(), input, expected: '' };
}

/** Loads in progress: a second caller (a Run pressed while they load) waits for the same one. */
const loads = new Map<FileCases, Promise<FileCases>>();

/**
 * Loads a file's cases (once). A file without cases starts with one case holding the
 * current STDIN text, so turning test cases on mid-problem keeps the input. While they
 * load, every caller gets the loaded cases, never the empty list they start as. Ones that
 * failed to load are tried again.
 */
export function ensureCases(path: string): Promise<FileCases> {
  const existing = files.get(path);
  if (existing && existing.status !== 'failed') return loads.get(existing) ?? Promise.resolve(existing);
  const entry = noCases();
  files.set(path, entry);
  const load = loadCases(path, entry).finally(() => loads.delete(entry));
  loads.set(entry, load);
  return load;
}

function noCases(): FileCases {
  return {
    status: 'loading',
    cases: [],
    version: '',
    file: '',
    notice: null,
    problem: null,
    selected: '',
    outcomes: new Map(),
    compile: null,
    tooLarge: new Set(),
    unsaved: false,
  };
}

async function loadCases(path: string, entry: FileCases): Promise<FileCases> {
  changed(path);
  let saved: TestCases | null = null;
  let failure: unknown = null;
  try {
    saved = await api.getTestCases(path);
  } catch (err) {
    if (!noFile(err)) failure = err; // no file, no cases
  }
  const now = pathOf(entry);
  if (now === undefined) return files.get(path) ?? entry; // dropped meanwhile
  if (now !== path) return loadCases(now, entry); // renamed: the answer may be about a file that's gone
  if (failure) {
    // There may be saved cases: none are made up in their place, which a save would then keep.
    const problem = unreadable(failure);
    entry.status = problem ? 'unreadable' : 'failed';
    entry.problem = problem ?? { message: api.errorMessage(failure), file: '' };
    changed(path);
    return entry;
  }
  let cases = saved?.cases ?? [];
  if (cases.length === 0) {
    // What's in the Input box is the first one's, unless Input is there beside Tests: a run fills both.
    cases = [emptyCase(visiblePanels().has('input') ? '' : stdinOf(path))];
    if (cases[0].input) scheduleSave(entry);
  }
  entry.cases = cases;
  flagTooLarge(entry);
  entry.version = saved?.version ?? '';
  entry.file = saved?.file ?? '';
  entry.selected = cases[Math.min(wantedCase.get(path) ?? 0, cases.length - 1)].id;
  wantedCase.delete(path);
  entry.status = 'ready';
  changed(path);
  return entry;
}

/** The file is gone, or can't have cases: there are none, and nowhere to keep any. */
const noFile = (err: unknown): boolean => api.isApiError(err, ErrorCode.InvalidPath) || api.isApiError(err, ErrorCode.NotFound);

/** The file named by a cases_unreadable error, and why (null for any other error). */
function unreadable(err: unknown): FileCases['problem'] {
  if (!api.isApiError(err, ErrorCode.CasesUnreadable)) return null;
  return { message: api.errorMessage(err), file: err.paths[0] ?? '' };
}

/**
 * Reads a file's saved cases again (they changed on disk). Cases that say the same keep
 * their ids, so their last results stay. Edits that aren't saved yet are never replaced: they
 * are saved instead, and that save finds out about the change itself. `force` (the person
 * asked) drops them, once what's saved has been read.
 */
export async function reloadCases(path: string, force = false): Promise<void> {
  const entry = files.get(path);
  if (!entry || entry.status === 'loading') return;
  if (entry.status === 'failed') {
    await ensureCases(path);
    return;
  }
  if (entry.notice && !force) return; // edits that weren't saved: the person picks (notice)
  if (pendingSaves.has(entry) || savesInFlight.has(entry)) {
    reloadAfterSave.add(entry);
    return;
  }
  if (entry.unsaved && !force) return save(entry); // an earlier save failed, or a case is too large
  const editedMeanwhile = (): boolean =>
    files.get(path) !== entry || pendingSaves.has(entry) || savesInFlight.has(entry) || (entry.unsaved && !force);
  let saved: TestCases;
  try {
    saved = await api.getTestCases(path);
  } catch (err) {
    if (editedMeanwhile()) return;
    const problem = unreadable(err);
    if (problem) {
      entry.status = 'unreadable';
      entry.problem = problem;
      entry.notice = null;
      entry.unsaved = false;
      changed(path);
    } else if (force) {
      showToast(`Couldn't load the test cases: ${api.errorMessage(err)}`);
    }
    return;
  }
  if (editedMeanwhile()) return;
  entry.file = saved.file ?? '';
  if (!force && entry.status === 'ready' && !entry.notice && saved.version === entry.version) return; // nothing new (often our own save)
  const old = entry.cases;
  const cases = saved.cases.length > 0 ? saved.cases : [emptyCase()];
  // The same case at the same place keeps its id (and last result); any other gets a new
  // one, so an old result never shows on a different case.
  cases.forEach((c, i) => {
    const same = old[i] && old[i].input === c.input && old[i].expected === c.expected && (old[i].note ?? '') === (c.note ?? '');
    c.id = same ? old[i].id : newId();
  });
  const ids = new Set(cases.map((c) => c.id));
  for (const id of entry.outcomes.keys()) if (!ids.has(id)) entry.outcomes.delete(id);
  // None yet (they couldn't be read until now): the one picked before the page was reloaded.
  const at = old.length > 0 ? old.findIndex((c) => c.id === entry.selected) : (wantedCase.get(path) ?? 0);
  wantedCase.delete(path);
  entry.cases = cases;
  flagTooLarge(entry);
  entry.selected = ids.has(entry.selected) ? entry.selected : cases[Math.max(0, Math.min(at, cases.length - 1))].id;
  entry.version = saved.version;
  entry.status = 'ready';
  entry.notice = null;
  entry.problem = null;
  entry.unsaved = false;
  changed(path);
}

/** Something in Milli's folder (.milli) changed on disk: every loaded file's cases are read again. */
export function casesChangedOnDisk(): void {
  for (const path of files.keys()) void reloadCases(path);
}

/** After a refused save: keep these edits, saving them over what changed on disk. */
export async function keepMyCases(path: string): Promise<void> {
  const entry = ready(path);
  if (!entry) return;
  try {
    entry.version = (await api.getTestCases(path)).version;
  } catch (err) {
    const problem = unreadable(err);
    if (problem) {
      entry.notice = 'unreadable';
      entry.problem = problem;
      changed(path);
    } else {
      showToast(`Couldn't keep the test cases: ${api.errorMessage(err)}`);
    }
    return;
  }
  entry.notice = null;
  entry.problem = null;
  changed(pathOf(entry) ?? path);
  await save(entry);
}

/** After a refused save: drop these edits and show what's saved. */
export function useSavedCases(path: string): void {
  const entry = files.get(path);
  if (!entry) return;
  clearTimeout(pendingSaves.get(entry));
  pendingSaves.delete(entry);
  void reloadCases(path, true); // the notice goes once they're read
}

function ready(path: string): FileCases | undefined {
  const entry = files.get(path);
  return entry?.status === 'ready' ? entry : undefined;
}

/** Cases to pick once their file's cases load, by position (what was picked before a reload). */
const wantedCase = new Map<string, number>();

/** Picks a file's case by its position, now or once its cases load. */
export function pickCaseAt(path: string, position: number): void {
  const entry = ready(path);
  if (entry) {
    const c = entry.cases[Math.min(position, entry.cases.length - 1)];
    if (c) selectCase(path, c.id);
  } else if (position > 0) {
    wantedCase.set(path, position);
  }
}

/** The position of the case picked in a file (0 when none is, or they aren't loaded). */
export function pickedCaseAt(path: string): number {
  const entry = files.get(path);
  if (entry?.status !== 'ready') return wantedCase.get(path) ?? 0;
  return Math.max(
    0,
    entry.cases.findIndex((c) => c.id === entry.selected),
  );
}

export function selectCase(path: string, id: string): void {
  const entry = ready(path);
  if (!entry || entry.selected === id || !entry.cases.some((c) => c.id === id)) return;
  entry.selected = id;
  changed(path);
}

/** Adds an empty case (or a copy of `copyOf`) after the selected one and selects it. */
export function addCase(path: string, copyOf?: string): void {
  const entry = ready(path);
  if (!entry) return;
  if (entry.cases.length >= MAX_TEST_CASES) {
    showToast(`A file can have at most ${MAX_TEST_CASES} test cases.`);
    return;
  }
  const source = copyOf ? entry.cases.find((c) => c.id === copyOf) : undefined;
  const c = source ? { ...source, id: newId() } : emptyCase();
  const at = source ? entry.cases.indexOf(source) + 1 : entry.cases.length;
  entry.cases.splice(at, 0, c);
  entry.selected = c.id;
  if (source && entry.tooLarge.has(source.id)) entry.tooLarge.add(c.id);
  scheduleSave(entry);
  changed(path);
}

/** Whether a file has cases of its own: more than the one empty case every file starts with. */
export function hasCases(entry: FileCases | undefined): boolean {
  return entry?.status === 'ready' && (entry.cases.length > 1 || entry.cases.some((c) => !isEmpty(c)));
}

const isEmpty = (c: TestCase): boolean => !c.input && !c.expected && !c.note;

/** The notes that offer to undo a deletion, and whose case each one is. */
const undoNotes = new Map<number, FileCases>();

/**
 * Deletes a case; deleting the only case leaves one empty case. A note offers to put it back
 * (unless it was empty).
 */
export function deleteCase(path: string, id: string): void {
  const entry = ready(path);
  if (!entry) return;
  const at = entry.cases.findIndex((c) => c.id === id);
  if (at < 0) return;
  const [deleted] = entry.cases.splice(at, 1);
  const outcome = entry.outcomes.get(id);
  entry.outcomes.delete(id);
  entry.tooLarge.delete(id);
  const filler = entry.cases.length === 0 ? emptyCase() : null;
  if (filler) entry.cases.push(filler);
  if (entry.selected === id) entry.selected = entry.cases[Math.min(at, entry.cases.length - 1)].id;
  scheduleSave(entry);
  changed(path);
  if (isEmpty(deleted)) return;
  const note = showToast(filler ? 'Case cleared' : `Case ${at + 1} deleted`, 'info', {
    label: 'Undo',
    brief: true,
    run: () => {
      undoNotes.delete(note);
      putCaseBack(entry, deleted, at, outcome?.state === 'done' ? outcome : undefined, filler?.id);
    },
  });
  undoNotes.set(note, entry);
}

/**
 * Undoes a deletion: the case is back at its place, with its last result, and picked. filler is
 * the empty case left in place of the only one: it goes again, unless it was filled in.
 */
function putCaseBack(entry: FileCases, c: TestCase, at: number, outcome: CaseOutcome | undefined, filler?: string): void {
  const path = pathOf(entry); // the file may have been renamed
  if (path === undefined || entry.status !== 'ready') {
    showToast("Couldn't put the case back: the file's test cases can't be read.");
    return;
  }
  const empty = entry.cases.findIndex((x) => x.id === filler && isEmpty(x));
  if (empty >= 0) entry.outcomes.delete(entry.cases.splice(empty, 1)[0].id);
  if (entry.cases.length >= MAX_TEST_CASES) {
    showToast(`Couldn't put the case back: a file can have at most ${MAX_TEST_CASES} test cases.`);
    return;
  }
  entry.cases.splice(at, 0, c);
  entry.selected = c.id;
  if (outcome) entry.outcomes.set(c.id, outcome);
  if (caseOverLimit(c)) entry.tooLarge.add(c.id);
  scheduleSave(entry);
  changed(path);
}

/** The cases are gone for good (the file was deleted, or another folder opened): so are their Undos. */
function dropUndo(gone: (entry: FileCases) => boolean): void {
  for (const [note, entry] of undoNotes) {
    if (!gone(entry)) continue;
    undoNotes.delete(note);
    dismissToast(note);
  }
}

/** Edits a case's input, expected output or note (saved shortly after). */
export function updateCase(path: string, id: string, patch: Partial<Pick<TestCase, 'input' | 'expected' | 'note'>>): void {
  const entry = ready(path);
  const c = entry?.cases.find((x) => x.id === id);
  if (!entry || !c) return;
  // The last result stays as it was (it was judged against the case as it ran); the view
  // says the case changed since.
  Object.assign(c, patch);
  const wasTooLarge = entry.tooLarge.has(id);
  const tooLarge = caseOverLimit(c);
  if (tooLarge) entry.tooLarge.add(id);
  else entry.tooLarge.delete(id);
  scheduleSave(entry);
  // Expected edits re-check the verdict; a note shows on the case's tab.
  if (tooLarge !== wasTooLarge || 'input' in patch || 'expected' in patch || 'note' in patch) changed(path);
}

const caseOverLimit = (c: TestCase): boolean => overTestLimit(c.input) || overTestLimit(c.expected);

/** Marks the cases too large to save (read from a file written by hand, or before the limit). */
function flagTooLarge(entry: FileCases): void {
  entry.tooLarge = new Set(entry.cases.filter(caseOverLimit).map((c) => c.id));
}

/** Whether a case is too large, or else which one (counted from 1) keeps its edits from being saved. */
export function caseTooLarge(path: string, id: string): boolean | number {
  const entry = files.get(path);
  if (!entry || entry.tooLarge.size === 0) return false;
  if (entry.tooLarge.has(id)) return true;
  return entry.unsaved && entry.cases.findIndex((c) => entry.tooLarge.has(c.id)) + 1;
}

// ---------------------------------------------------------------- saving

function scheduleSave(entry: FileCases): void {
  entry.unsaved = true;
  clearTimeout(pendingSaves.get(entry));
  pendingSaves.set(
    entry,
    setTimeout(() => void save(entry), SAVE_DELAY),
  );
}

async function save(entry: FileCases): Promise<void> {
  pendingSaves.delete(entry);
  // One save of a file at a time: the next starts from the version this one saved.
  const busy = (): Promise<void> | null => savesInFlight.get(entry) ?? savesHeld();
  for (let wait = busy(); wait; wait = busy()) await wait;
  const path = pathOf(entry); // stays so until the save is done: a rename waits for it
  if (path === undefined || entry.status !== 'ready') return;
  // Too large: kept here until it fits. A notice: kept here until the person picks.
  if (!entry.unsaved || entry.tooLarge.size > 0 || entry.notice) return;
  const done = send(path, entry);
  savesInFlight.set(entry, done);
  try {
    await done;
  } finally {
    savesInFlight.delete(entry);
    if (reloadAfterSave.delete(entry) && !pendingSaves.has(entry) && !entry.unsaved) void reloadCases(path);
  }
}

/** The saves of test cases on their way at or under `path`. A rename waits for them. */
export function caseSavesWithin(path: string): Promise<unknown>[] {
  return [...files].flatMap(([p, entry]) => (isWithin(p, path) ? (savesInFlight.get(entry) ?? []) : []));
}

async function send(path: string, entry: FileCases): Promise<void> {
  entry.unsaved = false; // an edit made while it's on its way sets it again
  try {
    const cases = entry.cases.map(({ id, input, expected, note }) => ({ id, input, expected, note: note || undefined }));
    entry.version = (await api.saveTestCases({ path, cases, version: entry.version })).version;
  } catch (err) {
    if (noFile(err)) return; // nothing to keep them for
    entry.unsaved = true;
    if (api.isApiError(err, ErrorCode.Conflict)) {
      entry.notice = 'changed';
      changed(path);
      return;
    }
    const problem = unreadable(err);
    if (problem) {
      entry.notice = 'unreadable';
      entry.problem = problem;
      changed(path);
      return;
    }
    if (api.isApiError(err, ErrorCode.CaseTooLarge)) return;
    showToast(`Couldn't keep the test cases: ${api.errorMessage(err)}`);
  }
}

/** Whether edits are held up: not just waiting for their moment, but refused or failed. */
export function casesHeldUp(): boolean {
  return [...files.values()].some((e) => e.unsaved && (!pendingSaves.has(e) || e.tooLarge.size > 0 || e.notice !== null));
}

/**
 * Saves every edit that isn't saved yet, and waits for the saves on their way: before closing a
 * tab, renaming or switching folders, and when Milli can be reached again after a save failed.
 */
export async function flushCaseSaves(prefix?: string): Promise<void> {
  const wanted = [...files].filter(([p]) => prefix === undefined || isWithin(p, prefix)).map(([, entry]) => entry);
  await Promise.all(
    wanted.map((entry) => {
      if (!entry.unsaved) return savesInFlight.get(entry);
      clearTimeout(pendingSaves.get(entry));
      return save(entry);
    }),
  );
}

/**
 * A file's tab is closing: its pending edits are saved now, and its cases' results (the
 * output of their last run) are dropped, as its console output is. The cases stay loaded.
 */
function closeFileCases(path: string): void {
  void flushCaseSaves(path);
  const entry = files.get(path);
  if (entry && (entry.outcomes.size > 0 || entry.compile)) {
    entry.outcomes = new Map();
    entry.compile = null;
    changed(path);
  }
}

/** Forgets cases at or under `path` (deleted: the server dropped them too). */
function forgetCases(path: string): void {
  for (const [p, entry] of [...files]) {
    if (!isWithin(p, path)) continue;
    clearTimeout(pendingSaves.get(entry));
    pendingSaves.delete(entry);
    reloadAfterSave.delete(entry);
    dropUndo((e) => e === entry);
    files.delete(p);
    changed(p);
  }
}

/** Re-keys loaded cases after a rename (the server moved the saved ones, to a new file). */
function renameCases(from: string, to: string): void {
  for (const [p, position] of [...wantedCase]) {
    if (!isWithin(p, from)) continue;
    wantedCase.delete(p);
    wantedCase.set(replacePrefix(p, from, to), position);
  }
  for (const [p, entry] of [...files.entries()]) {
    if (!isWithin(p, from)) continue;
    files.delete(p);
    const moved = replacePrefix(p, from, to);
    files.set(moved, entry);
    void reloadCases(moved); // learns where they're kept now
  }
}

onFileMoved(renameCases);
onFileClosed(closeFileCases);
onFileDeleted(forgetCases);

/** Forgets everything (another folder was opened). */
export function resetCases(): void {
  for (const t of pendingSaves.values()) clearTimeout(t);
  dropUndo(() => true);
  pendingSaves.clear();
  reloadAfterSave.clear();
  files.clear();
  loads.clear();
  wantedCase.clear();
}

// ---------------------------------------------------------------- runs

/** A case run starts: the given cases are queued, their old outcomes dropped. */
export function caseRunStarted(path: string, ids: string[]): void {
  const entry = files.get(path);
  if (!entry) return;
  entry.compile = { output: '', failure: null };
  for (const id of ids) {
    const c = entry.cases.find((x) => x.id === id);
    const ranWith = { input: c?.input ?? '', expected: c?.expected ?? '' };
    entry.outcomes.set(id, { state: 'queued', result: null, segments: [], stdout: '', ranWith });
  }
  changed(path);
}

export function caseCompileOutput(path: string, data: string): void {
  const entry = files.get(path);
  if (!entry?.compile) return;
  entry.compile.output += data;
  emit({ kind: 'compile', path, data });
}

export function caseStarted(path: string, id: string): void {
  const o = files.get(path)?.outcomes.get(id);
  if (!o) return;
  o.state = 'running';
  changed(path);
}

export function caseOutput(path: string, id: string, stream: OutputStream, data: string): void {
  const o = files.get(path)?.outcomes.get(id);
  if (!o || stream === 'compile') return;
  const last = o.segments[o.segments.length - 1];
  if (last && last.stream === stream) last.data += data;
  else o.segments.push({ stream, data });
  if (stream === 'stdout') o.stdout += data;
  emit({ kind: 'output', path, id, segment: { stream, data } });
}

export function caseFinished(path: string, id: string, result: RunResult): void {
  const o = files.get(path)?.outcomes.get(id);
  if (!o) return;
  o.state = 'done';
  o.result = result;
  changed(path);
}

const comparisons = new WeakMap<CaseOutcome, Comparison>();

/**
 * What a case that ran to its end printed, against the expected output it had then (not what's
 * typed since). An empty one expects no output: printing anything is a wrong answer.
 */
export function comparisonOf(o: CaseOutcome): Comparison {
  let cmp = comparisons.get(o);
  if (!cmp) {
    cmp = compareOutput(o.stdout, o.ranWith.expected);
    comparisons.set(o, cmp);
  }
  return cmp;
}

/** After a run of them all: the first case that failed is picked, unless the picked one failed too. */
export function pickFailedCase(path: string): void {
  const entry = ready(path);
  if (!entry) return;
  const failed = (id: string): boolean => {
    const o = entry.outcomes.get(id);
    if (!o?.result || o.result.status === 'stopped') return false;
    return o.result.status !== 'success' || !comparisonOf(o).pass;
  };
  if (failed(entry.selected)) return;
  const first = entry.cases.find((c) => failed(c.id));
  if (first) selectCase(path, first.id);
}

/**
 * The run ended. A failed compile (or a run that never started) is recorded; cases that
 * didn't get to run lose their "queued" mark, and a case cut off by Stop shows Stopped.
 */
export function caseRunFinished(path: string, result: RunResult): void {
  const entry = files.get(path);
  if (!entry) return;
  // Another status than these two means that no case ran (runner/steps.go).
  if (entry.compile && result.status !== 'success' && result.status !== 'stopped') {
    entry.compile.failure = result;
  }
  for (const [id, o] of entry.outcomes) {
    if (o.state === 'queued') entry.outcomes.delete(id);
    else if (o.state === 'running') {
      o.state = 'done';
      o.result = {
        ...result,
        status: 'stopped',
        exitCode: null,
        runTimeMs: null,
        peakMemoryBytes: null,
        peakMemoryAtMost: false,
        compileTimeMs: null,
        message: '',
      };
    }
  }
  changed(path);
}
