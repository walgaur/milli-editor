// Running files with live output. Every file has its own run, output and STDIN, and up to
// MAX_RUNS_PER_TAB files can run at once from this page. Stop aborts the request (the
// server kills the process tree); closing a file's tab or reloading the page stops its run.
// The right panel's tab decides the input: I/O sends the file's STDIN up front and closes
// input; Console keeps input open so it can be typed while it runs.
import * as api from '../api/client';
import {
  ErrorCode,
  type IOMode,
  MAX_RUNS_PER_TAB,
  MAX_TEST_CASE_BYTES,
  type OutputStream,
  type PageRunEvent,
  type RunEvent,
  type RunRequest,
  type RunResult,
} from '../api/types';
import { basename, isWithin, replacePrefix } from '../util/paths';
import { type RunState, activeTab, runOf, runningCount, setRun, showToast, stdinOf, store } from './appState';
import { getContent } from './documents';
import { effectiveLanguage, refreshLanguages } from './languages';
import { isUnsaved, saveFile } from './tabs';
import {
  caseCompileOutput,
  caseFinished,
  caseOutput,
  caseRunFinished,
  caseRunStarted,
  caseStarted,
  ensureCases,
} from './testcases';

export type OutputChunk = { stream: OutputStream | 'input'; data: string };

/** A file's output in one panel tab (I/O or Console), and the last run shown there. */
export interface ModeOutput {
  chunks: OutputChunk[];
  /** The last run in this mode once it ended (the file's current run may be in the other mode). */
  last: RunState | null;
}

/** Live output for a file's panel tab: cleared at the start of a run, then streamed. */
export type ConsoleChunk =
  | { kind: 'reset'; path: string; mode: IOMode }
  | { kind: 'output'; path: string; mode: IOMode; stream: OutputStream | 'input'; data: string };

const consoleListeners = new Set<(chunk: ConsoleChunk) => void>();
const outputs = new Map<string, Record<IOMode, ModeOutput>>();

/** Subscribes to live console output (streamed chunks arrive here, not through the store). */
export function onConsole(listener: (chunk: ConsoleChunk) => void): () => void {
  consoleListeners.add(listener);
  return () => consoleListeners.delete(listener);
}

/** A file's output in a panel tab (empty when it hasn't run there). */
export function outputOf(path: string, mode: IOMode): ModeOutput {
  let o = outputs.get(path);
  if (!o) {
    o = { io: { chunks: [], last: null }, console: { chunks: [], last: null } };
    outputs.set(path, o);
  }
  return o[mode];
}

function emitConsole(chunk: ConsoleChunk): void {
  const out = outputOf(chunk.path, chunk.mode);
  if (chunk.kind === 'reset') {
    out.chunks = [];
    out.last = null;
  } else {
    const last = out.chunks[out.chunks.length - 1];
    if (last && last.stream === chunk.stream) last.data += chunk.data;
    else out.chunks.push({ stream: chunk.stream, data: chunk.data });
  }
  for (const listener of consoleListeners) listener(chunk);
}

/**
 * Runs in flight from this page. `ref.path` follows renames, so a run that is going when its
 * file is renamed reports to the new name.
 */
interface InFlight {
  ctrl: AbortController;
  ref: { path: string };
}
const inFlight = new Map<string, InFlight>();

function localResult(status: RunResult['status'], message: string): RunResult {
  return {
    status,
    compileOutput: '',
    stdout: '',
    stderr: '',
    exitCode: null,
    compileTimeMs: null,
    runTimeMs: null,
    peakMemoryBytes: null,
    peakMemoryAtMost: false,
    truncated: false,
    message,
  };
}

// ---------------------------------------------------------------- run events
//
// A run is started with a short request; its events arrive on the page's one event stream
// (see pageEvents) and are handed to the run here by id. Events that arrive before the start
// request has returned are held until the run is listening.

const runHandlers = new Map<string, (event: RunEvent) => void>();
const early = new Map<string, RunEvent[]>();

/** A "run" event from the page's event stream. */
export function dispatchRunEvent(event: PageRunEvent): void {
  const handler = runHandlers.get(event.run);
  if (handler) {
    handler(event);
    return;
  }
  const held = early.get(event.run) ?? [];
  if (held.length === 0) setTimeout(() => early.delete(event.run), 30_000); // nobody claimed it
  held.push(event);
  early.set(event.run, held);
}

/**
 * Starts a run and calls onEvent for each of its events until the result. Aborting `signal`
 * stops it on the server and rejects with an AbortError.
 */
async function streamRun(req: RunRequest, signal: AbortSignal, onEvent: (event: RunEvent) => void): Promise<void> {
  const { id } = await api.startRun(req);
  return new Promise((resolve, reject) => {
    const finish = (): void => {
      runHandlers.delete(id);
      signal.removeEventListener('abort', onAbort);
    };
    const onAbort = (): void => {
      finish();
      api.stopRunById(id).catch(() => {
        // Already finished.
      });
      reject(new DOMException('Stopped', 'AbortError'));
    };
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort);
    const handle = (event: RunEvent): void => {
      onEvent(event);
      if (event.type === 'result') {
        finish();
        resolve();
      }
    };
    runHandlers.set(id, handle);
    const held = early.get(id);
    early.delete(id);
    for (const e of held ?? []) handle(e);
  });
}

/**
 * The page's event stream reconnected: runs the server no longer knows (it restarted) can't
 * finish anymore, so they end with an error instead of spinning forever.
 */
export async function reconcileRuns(): Promise<void> {
  if (runHandlers.size === 0) return;
  let known: Set<string>;
  try {
    known = new Set((await api.getRuns()).runs.map((r) => r.id));
  } catch {
    return;
  }
  for (const [id, handle] of [...runHandlers]) {
    if (known.has(id)) continue;
    handle({ type: 'result', result: localResult('internal_error', 'The connection to milli was lost, so this run ended.') });
  }
}

/** Starting another run would exceed the per-page limit: says so and returns true. */
function atLimit(): boolean {
  if (runningCount() < MAX_RUNS_PER_TAB) return false;
  showToast(`${MAX_RUNS_PER_TAB} programs are already running in this tab. Stop one to run another.`);
  return true;
}

function begin(path: string): InFlight {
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
}

/** A rejected start (too many programs running) reads as "Cannot run" with the reason. */
function failure(err: unknown): RunResult {
  if (api.isApiError(err, ErrorCode.TooManyRuns)) return localResult('invalid_request', api.errorMessage(err));
  return localResult('internal_error', api.errorMessage(err));
}

/**
 * Saves the active tab and runs its current editor content. The save runs alongside the run
 * (the run sends the editor text, so it never waits for the disk); a failed save is reported
 * but doesn't stop the run.
 */
export async function runActive(): Promise<void> {
  const tab = activeTab();
  if (!tab || tab.status !== 'ready' || runOf(tab.path).running) return;
  if (isUnsaved(tab)) void saveFile(tab.path);

  const mode = store.get().layout.ioMode;
  const testCases = mode === 'io' && store.get().layout.testCases;
  const language = effectiveLanguage(tab.path);
  if (!language) {
    if (!testCases) emitConsole({ kind: 'reset', path: tab.path, mode });
    setRun(tab.path, { needsLanguage: true, result: null, mode, cases: testCases });
    return;
  }
  if (atLimit()) return;
  if (testCases) {
    await runCases(tab.path, language.id, null);
    return;
  }

  const run = begin(tab.path);
  const interactive = mode === 'console';
  const stdin = interactive ? '' : stdinOf(tab.path);
  emitConsole({ kind: 'reset', path: tab.path, mode });
  setRun(tab.path, {
    mode,
    running: true,
    result: null,
    startedAt: performance.now(),
    needsLanguage: false,
    runId: null,
    phase: null,
    interactive,
    stdinOpen: interactive,
    cases: false,
  });

  // Output is streamed to the file's console; the final result carries the totals.
  const collected: Record<OutputStream, string> = { compile: '', stdout: '', stderr: '' };
  let result: RunResult | null = null;
  const finish = (final: RunResult): void => {
    setRun(run.ref.path, { running: false, result: final, runId: null, stdinOpen: false });
    outputOf(run.ref.path, mode).last = runOf(run.ref.path);
    if (final.status === 'toolchain_missing') void refreshLanguages();
  };
  try {
    await streamRun(
      {
        fileName: basename(tab.path),
        language: language.id,
        content: getContent(tab.path) ?? '',
        stdin,
        interactive,
        path: tab.path,
      },
      run.ctrl.signal,
      (event) => {
        if (!current(run)) return;
        const path = run.ref.path;
        switch (event.type) {
          case 'started':
            setRun(path, { runId: event.id });
            break;
          case 'phase':
            setRun(path, { phase: event.phase });
            break;
          case 'output':
            collected[event.stream] += event.data;
            emitConsole({ kind: 'output', path, mode, stream: event.stream, data: event.data });
            break;
          case 'result':
            result = { ...event.result, compileOutput: collected.compile, stdout: collected.stdout, stderr: collected.stderr };
            break;
        }
      },
    );
    if (!current(run)) return;
    finish(result ?? localResult('internal_error', 'The run ended unexpectedly.'));
  } catch (err) {
    if (!current(run)) return; // stopped: the UI already shows "Stopped"
    finish(failure(err));
  } finally {
    end(run);
  }
}

/** Runs one test case of the active file (the ▶ on a case). */
export async function runOneCase(id: string): Promise<void> {
  const tab = activeTab();
  if (!tab || tab.status !== 'ready' || runOf(tab.path).running) return;
  if (isUnsaved(tab)) void saveFile(tab.path);
  const language = effectiveLanguage(tab.path);
  if (!language) {
    setRun(tab.path, { needsLanguage: true, result: null, mode: 'io', cases: true });
    return;
  }
  if (atLimit()) return;
  await runCases(tab.path, language.id, [id]);
}

/**
 * Compiles once and runs the program per test case (all, or only `only`). Each case's
 * output and result go to its outcome in the test case state.
 */
async function runCases(path: string, language: string, only: string[] | null): Promise<void> {
  const entry = await ensureCases(path);
  if (runOf(path).running) return;
  const cases = entry.cases.filter((c) => !only || only.includes(c.id));
  if (cases.length === 0) return;
  const big = cases.findIndex((c) => new TextEncoder().encode(c.input).length > MAX_TEST_CASE_BYTES);
  if (big >= 0) {
    showToast(`Case ${entry.cases.indexOf(cases[big]) + 1} is larger than ${MAX_TEST_CASE_BYTES / 1024} KB; shorten it to run.`);
    return;
  }
  const ids = cases.map((c) => c.id);

  const run = begin(path);
  caseRunStarted(path, ids);
  setRun(path, {
    mode: 'io',
    running: true,
    result: null,
    startedAt: performance.now(),
    needsLanguage: false,
    runId: null,
    phase: null,
    interactive: false,
    stdinOpen: false,
    cases: true,
  });

  let result: RunResult | null = null;
  const finish = (final: RunResult): void => {
    caseRunFinished(run.ref.path, final);
    setRun(run.ref.path, { running: false, result: final, runId: null });
    if (final.status === 'toolchain_missing') void refreshLanguages();
  };
  try {
    await streamRun(
      { fileName: basename(path), language, content: getContent(path) ?? '', stdin: '', cases: cases.map((c) => c.input), path },
      run.ctrl.signal,
      (event) => {
        if (!current(run)) return;
        const p = run.ref.path;
        switch (event.type) {
          case 'started':
            setRun(p, { runId: event.id });
            break;
          case 'phase':
            setRun(p, { phase: event.phase });
            break;
          case 'output':
            if (event.case === undefined) {
              if (event.stream === 'compile') caseCompileOutput(p, event.data);
            } else if (ids[event.case]) {
              caseOutput(p, ids[event.case], event.stream, event.data);
            }
            break;
          case 'caseStart':
            if (ids[event.case]) caseStarted(p, ids[event.case]);
            break;
          case 'caseResult':
            if (ids[event.case]) caseFinished(p, ids[event.case], event.result);
            break;
          case 'result':
            result = event.result;
            break;
        }
      },
    );
    if (!current(run)) return;
    finish(result ?? localResult('internal_error', 'The run ended unexpectedly.'));
  } catch (err) {
    if (!current(run)) {
      caseRunFinished(run.ref.path, localResult('stopped', 'Stopped')); // stopped by the user
      return;
    }
    finish(failure(err));
  } finally {
    end(run);
  }
}

/** Sends typed input to a file's running program (and echoes it in its console). */
export function sendInput(path: string, text: string): void {
  const { runId, stdinOpen, running, mode } = runOf(path);
  if (!running || !runId || !stdinOpen || text === '') return;
  emitConsole({ kind: 'output', path, mode, stream: 'input', data: text });
  api.sendStdin(runId, { data: text }).catch(reportStdinError);
}

/** Closes a file's program's stdin (end of input), sending `pending` text first. */
export function sendEOF(path: string, pending = ''): void {
  const { runId, stdinOpen, running, mode } = runOf(path);
  if (!running || !runId || !stdinOpen) return;
  if (pending) emitConsole({ kind: 'output', path, mode, stream: 'input', data: pending });
  setRun(path, { stdinOpen: false });
  api.sendStdin(runId, { data: pending, eof: true }).catch(reportStdinError);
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
export function forgetRuns(path: string): void {
  for (const p of [...inFlight.keys()]) if (isWithin(p, path)) stopRun(p);
  for (const p of [...outputs.keys()]) if (isWithin(p, path)) outputs.delete(p);
  store.update((s) => ({
    runs: Object.fromEntries(Object.entries(s.runs).filter(([p]) => !isWithin(p, path))),
    stdin: Object.fromEntries(Object.entries(s.stdin).filter(([p]) => !isWithin(p, path))),
  }));
}

/** A file or folder was renamed: runs, output and STDIN follow it. */
export function renameRuns(from: string, to: string): void {
  const moved = (p: string): string => (isWithin(p, from) ? replacePrefix(p, from, to) : p);
  for (const [p, run] of [...inFlight.entries()]) {
    if (!isWithin(p, from)) continue;
    inFlight.delete(p);
    run.ref.path = moved(p);
    inFlight.set(run.ref.path, run);
  }
  for (const [p, o] of [...outputs.entries()]) {
    if (!isWithin(p, from)) continue;
    outputs.delete(p);
    outputs.set(moved(p), o);
  }
  store.update((s) => ({
    runs: Object.fromEntries(Object.entries(s.runs).map(([p, r]) => [moved(p), { ...r, path: moved(p) }])),
    stdin: Object.fromEntries(Object.entries(s.stdin).map(([p, v]) => [moved(p), v])),
  }));
}
