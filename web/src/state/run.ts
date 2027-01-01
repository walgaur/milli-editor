// Running files: starting, stopping and following each file's run (its events: runEvents;
// its output: runOutput; its STDIN: stdin). Every file has its own output and STDIN, but one
// program runs at a time: running another file offers to stop it. Stop asks the server to stop it
// (it ends the whole process tree); closing a file's tab or reloading the page stops its run.
// The right panel's tab decides the input: I/O sends the file's STDIN up front and closes
// input; Console keeps input open so it can be typed while it runs.
import * as api from '../api/client';
import { ErrorCode, type IOMode, MAX_TEST_BYTES, type RunEvent, type RunRequest, type RunResult, type StdinRequest } from '../api/types';
import { basename, isWithin, replacePrefix } from '../util/paths';
import { kilobytes, overTestLimit } from '../util/size';
import { activeFile, dismissToast, fileAt, runningPath, runOf, setRun, showToast, store } from './appState';
import { activateFile, isUnsaved, saveFile } from './codeFiles';
import { getContent } from './documents';
import { onFileClosed, onFileMoved } from './files';
import { effectiveLanguage, refreshLanguages } from './languages';
import { localResult, streamRun } from './runEvents';
import { emitConsole, forgetOutput, outputOf, renameOutput } from './runOutput';
import { forgetStdin, renameStdin, stdinOf } from './stdin';
import { caseCompileOutput, caseFinished, caseOutput, caseRunFinished, caseRunStarted, caseStarted, ensureCases } from './testcases';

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
  mode: IOMode;
  interactive: boolean;
  cases: boolean;
  /** Its events other than started, phase and result. */
  onEvent(path: string, event: RunEvent): void;
  /** It ended (not stopped), and the file's run state says so. */
  onEnd(path: string, result: RunResult): void;
  /** It was stopped while the request was going (the run state already says "Stopped"). */
  onStopped?(path: string): void;
}

/**
 * Starts a run of the file at `path` and follows it to its end. `path` follows renames, so
 * the hooks get the file's name at the time.
 */
async function follow(path: string, req: RunRequest, f: Follow): Promise<void> {
  const run = begin(path);
  setRun(path, {
    mode: f.mode,
    running: true,
    result: null,
    startedAt: performance.now(),
    needsLanguage: false,
    runId: null,
    phase: null,
    interactive: f.interactive,
    stdinOpen: f.interactive,
    cases: f.cases,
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
      f.onStopped?.(run.ref.path);
      return;
    }
    finish(failure(err));
  } finally {
    end(run);
  }
}

/**
 * Saves the active tab and runs its current editor content. The save runs alongside the run
 * (the run sends the editor text, so it never waits for the disk); a failed save is reported
 * but doesn't stop the run. `rebuild` compiles even when the program was built before from the
 * same code ("Compile and run").
 */
export async function runActive(rebuild = false): Promise<void> {
  const file = activeFile();
  if (file?.status !== 'ready' || runOf(file.path).running) return;
  if (isUnsaved(file)) void saveFile(file.path);

  const mode = store.get().layout.ioMode;
  const testCases = mode === 'io' && store.get().layout.testCases;
  const language = effectiveLanguage(file.path);
  if (!language) {
    if (!testCases) emitConsole({ kind: 'reset', path: file.path, mode });
    setRun(file.path, { needsLanguage: true, result: null, mode, cases: testCases });
    return;
  }
  if (otherRunning(file.path, () => void runActive(rebuild))) return;
  if (testCases) {
    await runCases(file.path, language.id, null, rebuild);
    return;
  }

  const interactive = mode === 'console';
  if (!interactive && overTestLimit(stdinOf(file.path))) {
    showToast(`The input is over ${kilobytes(MAX_TEST_BYTES)}; shorten it to run.`);
    return;
  }
  emitConsole({ kind: 'reset', path: file.path, mode });
  // Output is streamed to the file's console (kept there once); the result carries the totals.
  await follow(
    file.path,
    {
      fileName: basename(file.path),
      language: language.id,
      content: getContent(file.path) ?? '',
      stdin: interactive ? '' : stdinOf(file.path),
      interactive,
      rebuild,
      path: file.path,
    },
    {
      mode,
      interactive,
      cases: false,
      onEvent: (path, event) => {
        if (event.type === 'output') emitConsole({ kind: 'output', path, mode, stream: event.stream, data: event.data });
      },
      onEnd: (path) => {
        outputOf(path, mode).last = runOf(path);
      },
    },
  );
}

/** Runs one test case of the active file (the ▶ on a case). */
export async function runOneCase(id: string): Promise<void> {
  const file = activeFile();
  if (file?.status !== 'ready' || runOf(file.path).running) return;
  if (isUnsaved(file)) void saveFile(file.path);
  const language = effectiveLanguage(file.path);
  if (!language) {
    setRun(file.path, { needsLanguage: true, result: null, mode: 'io', cases: true });
    return;
  }
  if (otherRunning(file.path, () => void runOneCase(id))) return;
  await runCases(file.path, language.id, [id]);
}

/**
 * Compiles once and runs the program per test case (all, or only `only`). Each case's
 * output and result go to its outcome in the test case state.
 */
async function runCases(path: string, language: string, only: string[] | null, rebuild = false): Promise<void> {
  const entry = await ensureCases(path);
  if (runOf(path).running) return;
  const cases = entry.cases.filter((c) => !only || only.includes(c.id));
  if (cases.length === 0) return;
  const big = cases.findIndex((c) => overTestLimit(c.input));
  if (big >= 0) {
    showToast(`Case ${entry.cases.indexOf(cases[big]) + 1}'s input is over ${kilobytes(MAX_TEST_BYTES)}; shorten it to run.`);
    return;
  }
  const ids = cases.map((c) => c.id);

  caseRunStarted(path, ids);
  await follow(
    path,
    { fileName: basename(path), language, content: getContent(path) ?? '', stdin: '', cases: cases.map((c) => c.input), rebuild, path },
    {
      mode: 'io',
      interactive: false,
      cases: true,
      onEvent: (p, event) => {
        if (event.type === 'output') {
          if (event.case === undefined) {
            if (event.stream === 'compile') caseCompileOutput(p, event.data);
          } else if (ids[event.case]) {
            caseOutput(p, ids[event.case], event.stream, event.data);
          }
        } else if (event.type === 'caseStart') {
          if (ids[event.case]) caseStarted(p, ids[event.case]);
        } else if (event.type === 'caseResult') {
          if (ids[event.case]) caseFinished(p, ids[event.case], event.result);
        }
      },
      onEnd: (p, result) => caseRunFinished(p, result),
      onStopped: (p) => caseRunFinished(p, localResult('stopped', 'Stopped')),
    },
  );
}

/** The program input is being sent to, and its last send: each waits for the one before, so input arrives in order. */
let sending = { runId: '', last: Promise.resolve() };

function sendInOrder(runId: string, body: StdinRequest): void {
  const before = sending.runId === runId ? sending.last : Promise.resolve();
  sending = { runId, last: before.then(() => api.sendStdin(runId, body)).catch(reportStdinError) };
}

/** Sends typed input to a file's running program (and echoes it in its console). */
export function sendInput(path: string, text: string): void {
  const { runId, stdinOpen, running, mode } = runOf(path);
  if (!running || !runId || !stdinOpen || text === '') return;
  emitConsole({ kind: 'output', path, mode, stream: 'input', data: text });
  sendInOrder(runId, { data: text });
}

/** Closes a file's program's stdin (end of input), sending `pending` text first. */
export function sendEOF(path: string, pending = ''): void {
  const { runId, stdinOpen, running, mode } = runOf(path);
  if (!running || !runId || !stdinOpen) return;
  if (pending) emitConsole({ kind: 'output', path, mode, stream: 'input', data: pending });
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
  const state = runOf(path);
  setRun(path, { running: false, result: localResult('stopped', 'Stopped'), runId: null, stdinOpen: false });
  if (!state.cases) outputOf(path, state.mode).last = runOf(path);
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
