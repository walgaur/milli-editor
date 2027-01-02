// Running files: starting, stopping and following each file's run (its events: runEvents;
// its output: runOutput; its STDIN: stdin). Every file has its own output and STDIN, but one
// program runs at a time: running another file offers to stop it. Stop asks the server to stop it
// (it ends the whole process tree); closing a file's tab or reloading the page stops its run.
// What's on screen decides what a run fills (runFills.ts): Input sends the file's STDIN up front
// and closes it; the Console keeps it open so it can be typed while it runs; the test cases each
// have an input of their own. Input and the cases can be filled by one run.
import * as api from '../api/client';
import { ErrorCode, MAX_TEST_BYTES, type RunEvent, type RunRequest, type RunResult, type StdinRequest, type TestCase } from '../api/types';
import type { PanelId } from '../dock/panels';
import { languageName } from '../languages';
import { basename, isWithin, replacePrefix } from '../util/paths';
import { kilobytes, overTestLimit } from '../util/size';
import { activeFile, dismissToast, fileAt, fileById, runningPath, runOf, setRun, showToast, store } from './appState';
import { activateFile, isUnsaved, saveFile } from './codeFiles';
import { getContent } from './documents';
import { onFileClosed, onFileMoved } from './files';
import { effectiveFormat, effectiveLanguage, refreshLanguages } from './languages';
import { revealFills, visiblePanels } from './panels';
import { localResult, streamRun } from './runEvents';
import { fillsFor, NOTHING, type RunFills } from './runFills';
import { emitConsole, forgetOutput, type OutputPanel, outputOf, renameOutput } from './runOutput';
import { forgetStdin, renameStdin, stdinOf } from './stdin';
import {
  caseCompileOutput,
  caseFinished,
  caseOutput,
  caseRunFinished,
  caseRunStarted,
  caseStarted,
  ensureCases,
  type FileCases,
  fileCases,
  hasCases,
  pickFailedCase,
} from './testcases';

/**
 * Runs in flight from this page. `ref.path` follows renames, so a run that is going when its
 * file is renamed reports to the new name.
 */
interface InFlight {
  ctrl: AbortController;
  ref: { path: string };
}
const inFlight = new Map<string, InFlight>();

/** The note offering to stop the program that's running; it goes when that one ends. */
let busyNote: number | null = null;

function clearBusyNote(): void {
  if (busyNote !== null) dismissToast(busyNote);
  busyNote = null;
}

/**
 * Another file's program is running, and one runs at a time: says which, with a button that
 * stops it and runs the file at `path` after all (`run`). Returns true when it did.
 */
function otherRunning(path: string, run: () => void): boolean {
  const other = runningPath();
  if (other === null) return false;
  busyNote = showToast(`${basename(other)} is still running.`, 'info', {
    label: 'Stop it and run',
    run: () => {
      stopRun(runningPath());
      if (!fileAt(path)) return; // closed meanwhile
      activateFile(path);
      run();
    },
  });
  return true;
}

function begin(path: string): InFlight {
  clearBusyNote();
  const run: InFlight = { ctrl: new AbortController(), ref: { path } };
  inFlight.set(path, run);
  return run;
}

/** The run is still the file's current one (not stopped or replaced). */
function current(run: InFlight): boolean {
  return inFlight.get(run.ref.path) === run;
}

function end(run: InFlight): void {
  if (current(run)) inFlight.delete(run.ref.path);
  if (inFlight.size === 0) clearBusyNote();
}

/** A rejected start (too many programs running) reads as "Cannot run" with the reason. */
function failure(err: unknown): RunResult {
  if (api.isApiError(err, ErrorCode.TooManyRuns)) return localResult('invalid_request', api.errorMessage(err));
  return localResult('internal_error', api.errorMessage(err));
}

/** How a run is shown, and what its own events do. */
interface Follow {
  fills: RunFills;
  /** Its events other than started, phase and result. */
  onEvent(path: string, event: RunEvent): void;
  /** It ended (not stopped), and the file's run state says so. */
  onEnd(path: string, result: RunResult): void;
  /** It was stopped (the run state already says so), and no newer run of the file has started. */
  onStopped(path: string): void;
}

/**
 * Starts a run of the file at `path` and follows it to its end. `path` follows renames, so
 * the hooks get the file's name at the time.
 */
async function follow(path: string, req: RunRequest, f: Follow): Promise<void> {
  const run = begin(path);
  setRun(path, {
    fills: f.fills,
    running: true,
    result: null,
    startedAt: performance.now(),
    needsLanguage: false,
    runId: null,
    phase: null,
    interactive: f.fills.console,
    stdinOpen: f.fills.console,
  });
  let result: RunResult | null = null;
  const finish = (final: RunResult): void => {
    setRun(run.ref.path, { running: false, result: final, runId: null, stdinOpen: false });
    f.onEnd(run.ref.path, final);
    if (final.status === 'toolchain_missing') void refreshLanguages();
  };
  try {
    await streamRun(req, run.ctrl.signal, (event) => {
      if (!current(run)) return;
      const at = run.ref.path;
      if (event.type === 'started') setRun(at, { runId: event.id });
      else if (event.type === 'phase') setRun(at, { phase: event.phase });
      else if (event.type === 'result') result = event.result;
      else f.onEvent(at, event);
    });
    if (!current(run)) return;
    finish(result ?? localResult('internal_error', 'The run ended unexpectedly.'));
  } catch (err) {
    if (!current(run)) {
      if (!inFlight.has(run.ref.path)) f.onStopped(run.ref.path);
      return;
    }
    finish(failure(err));
  } finally {
    end(run);
  }
}

interface RunChoice {
  /** Compile even when the program was built before from the same code ("Compile and run"). */
  rebuild?: boolean;
  /** The panel with the keyboard, which then runs alone (null: the code or the top bar). */
  only?: PanelId | null;
}

/**
 * Saves the active file and runs what the editor shows, filling what's on screen (fillsFor).
 * The save runs alongside (the run sends the editor's text, so it never waits for the disk); a
 * failed save is reported but doesn't stop the run.
 */
export async function runActive(choice: RunChoice = {}): Promise<void> {
  const file = activeFile();
  if (file?.status !== 'ready' || runOf(file.path).running) return;
  if (isUnsaved(file)) void saveFile(file.path);

  const visible = visiblePanels();
  const fills = (path: string, entry?: FileCases): RunFills =>
    fillsFor(visible, { hasInput: stdinOf(path) !== '', hasCases: !entry || hasCases(entry) }, choice.only ?? null);
  // Whether the file has cases is known once they're loaded: a run that may fill them waits.
  const entry = fills(file.path).cases ? await ensureCases(file.path) : undefined;
  const path = fileById(file.id)?.path; // renamed or closed meanwhile
  if (path === undefined) return;
  const filled = fills(path, entry);
  await run(path, filled, filled.cases && entry ? entry.cases : [], choice.rebuild === true, () => void runActive(choice));
}

/** Runs one test case of the active file (the ▶ on a case). */
export async function runOneCase(id: string): Promise<void> {
  const file = activeFile();
  if (file?.status !== 'ready' || runOf(file.path).running) return;
  if (isUnsaved(file)) void saveFile(file.path);
  const cases = fileCases(file.path)?.cases.filter((c) => c.id === id) ?? [];
  await run(file.path, { ...NOTHING, cases: true }, cases, false, () => void runOneCase(id));
}

/**
 * Compiles the file once and runs it with each input there is to run: the Input box's first,
 * then the cases'. What each one prints, and how it ends, goes to the panel or the case it's
 * from. `again` starts the same run once another file's program is stopped for it.
 */
async function run(path: string, fills: RunFills, cases: TestCase[], rebuild: boolean, again: () => void): Promise<void> {
  if (runOf(path).running) return; // started while this one waited for the cases
  const panel: OutputPanel | null = fills.console ? 'console' : fills.input ? 'input' : null;
  const language = effectiveLanguage(path);
  const format = effectiveFormat(path);
  if (format) {
    showToast(`${basename(path)} is ${languageName(format)}: there's nothing to run.`, 'info');
    return;
  }
  if (!language) {
    if (panel) emitConsole({ kind: 'reset', path, panel });
    setRun(path, { needsLanguage: true, result: null, fills });
    return;
  }
  if (otherRunning(path, again)) return;
  revealFills(fills); // a result is useless unseen
  if (fills.cases && cases.length === 0) return; // they couldn't be loaded: Tests says so
  const stdin = fills.input ? stdinOf(path) : '';
  if (overTestLimit(stdin)) {
    showToast(`The input is over ${kilobytes(MAX_TEST_BYTES)}; shorten it to run.`);
    return;
  }
  const big = cases.find((c) => overTestLimit(c.input));
  if (big) {
    const at = (fileCases(path)?.cases.indexOf(big) ?? 0) + 1;
    showToast(`Case ${at}'s input is over ${kilobytes(MAX_TEST_BYTES)}; shorten it to run.`);
    return;
  }

  const ids = cases.map((c) => c.id);
  const before = fills.input ? 1 : 0; // the Input box's own, ahead of the cases
  const caseAt = (index: number | undefined): string | undefined => (index === undefined ? undefined : ids[index - before]);
  if (panel) emitConsole({ kind: 'reset', path, panel });
  if (fills.cases) caseRunStarted(path, ids);
  await follow(
    path,
    {
      fileName: basename(path),
      language: language.id,
      content: getContent(path) ?? '',
      stdin: fills.cases ? '' : stdin,
      interactive: fills.console,
      ...(fills.cases ? { cases: [...(fills.input ? [stdin] : []), ...cases.map((c) => c.input)] } : {}),
      rebuild,
      path,
    },
    {
      fills,
      onEvent: (p, event) => {
        if (event.type === 'output') {
          const id = caseAt(event.case);
          if (event.stream === 'compile' && fills.cases) caseCompileOutput(p, event.data);
          if (id) caseOutput(p, id, event.stream, event.data);
          else if (panel) emitConsole({ kind: 'output', path: p, panel, stream: event.stream, data: event.data });
        } else if (event.type === 'caseStart') {
          const id = caseAt(event.case);
          if (id) caseStarted(p, id);
        } else if (event.type === 'caseResult') {
          const id = caseAt(event.case);
          if (id) caseFinished(p, id, event.result);
          else if (panel) endPanel(p, panel, event.result);
        }
      },
      onEnd: (p, result) => {
        if (panel) endPanel(p, panel, result);
        if (!fills.cases) return;
        caseRunFinished(p, result);
        if (ids.length > 1) pickFailedCase(p);
      },
      onStopped: (p) => {
        if (fills.cases) caseRunFinished(p, localResult('stopped', 'Stopped'));
      },
    },
  );
}

/**
 * How a panel's part of a run ended. Beside cases, its own result comes first; the run's, at
 * the very end, then only adds the compile step.
 */
function endPanel(path: string, panel: OutputPanel, result: RunResult): void {
  const own = outputOf(path, panel).last?.result;
  const shown = own ? { ...own, compileTimeMs: result.compileTimeMs, buildReused: result.buildReused } : result;
  emitConsole({ kind: 'ended', path, panel, run: { ...runOf(path), running: false, result: shown } });
}

/** The program input is being sent to, and its last send: each waits for the one before, so input arrives in order. */
let sending = { runId: '', last: Promise.resolve() };

function sendInOrder(runId: string, body: StdinRequest): void {
  const before = sending.runId === runId ? sending.last : Promise.resolve();
  sending = { runId, last: before.then(() => api.sendStdin(runId, body)).catch(reportStdinError) };
}

/** Sends typed input to a file's running program (and echoes it in its console). */
export function sendInput(path: string, text: string): void {
  const { runId, stdinOpen, running } = runOf(path);
  if (!running || !runId || !stdinOpen || text === '') return;
  emitConsole({ kind: 'output', path, panel: 'console', stream: 'input', data: text });
  sendInOrder(runId, { data: text });
}

/** Closes a file's program's stdin (end of input), sending `pending` text first. */
export function sendEOF(path: string, pending = ''): void {
  const { runId, stdinOpen, running } = runOf(path);
  if (!running || !runId || !stdinOpen) return;
  if (pending) emitConsole({ kind: 'output', path, panel: 'console', stream: 'input', data: pending });
  setRun(path, { stdinOpen: false });
  sendInOrder(runId, { data: pending, eof: true });
}

function reportStdinError(err: unknown): void {
  // The program finishing while input is in flight is normal, not an error.
  if (api.isApiError(err, ErrorCode.RunNotFound) || api.isApiError(err, ErrorCode.StdinClosed)) return;
  showToast(`Couldn't send input: ${api.errorMessage(err)}`);
}

/** Stops a file's run (default: the active file's); the server kills the process tree. */
export function stopRun(path: string | null = store.get().activePath): void {
  if (path === null) return;
  const run = inFlight.get(path);
  if (!run) return;
  inFlight.delete(path);
  run.ctrl.abort();
  const stopped = localResult('stopped', 'Stopped');
  setRun(path, { running: false, result: stopped, runId: null, stdinOpen: false });
  const { fills } = runOf(path);
  const panel = fills.console ? 'console' : fills.input ? 'input' : null;
  if (panel) endPanel(path, panel, stopped);
}

/** Run or Stop for the active file. */
export function toggleRun(): void {
  if (runOf(store.get().activePath).running) stopRun();
  else void runActive();
}

/** A file's tab closed (or the file was deleted): stop its run and forget its output and STDIN. */
function forgetRuns(path: string): void {
  for (const p of [...inFlight.keys()]) if (isWithin(p, path)) stopRun(p);
  forgetOutput(path);
  forgetStdin(path);
  store.update((s) => ({
    runs: Object.fromEntries(Object.entries(s.runs).filter(([p]) => !isWithin(p, path))),
  }));
}

/** A file or folder was renamed: runs, output and STDIN follow it. */
function renameRuns(from: string, to: string): void {
  const moved = (p: string): string => (isWithin(p, from) ? replacePrefix(p, from, to) : p);
  for (const [p, run] of [...inFlight.entries()]) {
    if (!isWithin(p, from)) continue;
    inFlight.delete(p);
    run.ref.path = moved(p);
    inFlight.set(run.ref.path, run);
  }
  renameOutput(from, to);
  renameStdin(from, to);
  store.update((s) => ({
    runs: Object.fromEntries(Object.entries(s.runs).map(([p, r]) => [moved(p), { ...r, path: moved(p) }])),
  }));
}

onFileClosed(forgetRuns);
onFileMoved(renameRuns);
