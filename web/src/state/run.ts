// Running the active file with live output. One run at a time; Stop aborts the request (the
// server kills the process tree). The right panel's tab decides the input: I/O sends the STDIN
// box up front and closes input; Console keeps input open so it can be typed while it runs.
import * as api from '../api/client';
import { ErrorCode, type IOMode, MAX_TEST_CASE_BYTES, type OutputStream, type RunResult } from '../api/types';
import { basename } from '../util/paths';
import { activeTab, setRun, showToast, store } from './appState';
import { getContent } from './documents';
import { effectiveLanguage } from './languages';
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

/** A piece of run output for the tab the run belongs to: program output, or typed input (echoed). */
export type ConsoleChunk =
  | { kind: 'reset'; mode: IOMode }
  | { kind: 'output'; mode: IOMode; stream: OutputStream | 'input'; data: string };

const consoleListeners = new Set<(chunk: ConsoleChunk) => void>();

/** Subscribes to live console output (streamed chunks arrive here, not through the store). */
export function onConsole(listener: (chunk: ConsoleChunk) => void): () => void {
  consoleListeners.add(listener);
  return () => consoleListeners.delete(listener);
}

function emitConsole(chunk: ConsoleChunk): void {
  for (const listener of consoleListeners) listener(chunk);
}

let controller: AbortController | null = null;

function localResult(status: RunResult['status'], message: string): RunResult {
  return {
    status,
    compileOutput: '',
    stdout: '',
    stderr: '',
    exitCode: null,
    compileTimeMs: null,
    runTimeMs: null,
    truncated: false,
    message,
  };
}

/**
 * Saves the active tab and runs its current editor content. The save runs alongside the run
 * (the run sends the editor text, so it never waits for the disk); a failed save is reported
 * but doesn't stop the run.
 */
export async function runActive(): Promise<void> {
  if (store.get().run.running) return;
  const tab = activeTab();
  if (!tab || tab.status !== 'ready') return;
  if (isUnsaved(tab)) void saveFile(tab.path);

  const mode = store.get().layout.ioMode;
  const language = effectiveLanguage(tab.path);
  if (!language) {
    emitConsole({ kind: 'reset', mode });
    setRun({ needsLanguage: true, path: tab.path, result: null, mode, cases: mode === 'io' && store.get().layout.testCases });
    return;
  }
  if (mode === 'io' && store.get().layout.testCases) {
    await runCases(tab.path, language.id, null);
    return;
  }

  const ctrl = new AbortController();
  controller = ctrl;
  const interactive = mode === 'console';
  const stdin = interactive ? '' : store.get().stdin;
  emitConsole({ kind: 'reset', mode });
  setRun({
    mode,
    running: true,
    path: tab.path,
    result: null,
    startedAt: performance.now(),
    needsLanguage: false,
    runId: null,
    phase: null,
    interactive,
    stdinOpen: interactive,
    cases: false,
  });

  // Output is streamed to the console; the final result carries the totals.
  const collected: Record<OutputStream, string> = { compile: '', stdout: '', stderr: '' };
  let result: RunResult | null = null;
  try {
    await api.runStream(
      {
        fileName: basename(tab.path),
        language: language.id,
        content: getContent(tab.path) ?? '',
        stdin,
        interactive,
      },
      ctrl.signal,
      (event) => {
        if (controller !== ctrl) return;
        switch (event.type) {
          case 'started':
            setRun({ runId: event.id });
            break;
          case 'phase':
            setRun({ phase: event.phase });
            break;
          case 'output':
            collected[event.stream] += event.data;
            emitConsole({ kind: 'output', mode, stream: event.stream, data: event.data });
            break;
          case 'result':
            result = {
              ...event.result,
              compileOutput: collected.compile,
              stdout: collected.stdout,
              stderr: collected.stderr,
            };
            break;
        }
      },
    );
    if (controller !== ctrl) return;
    setRun({
      running: false,
      result: result ?? localResult('internal_error', 'The run ended unexpectedly.'),
      runId: null,
      stdinOpen: false,
    });
  } catch (err) {
    if (controller !== ctrl) return; // stopped: the UI already shows "Stopped"
    setRun({ running: false, result: localResult('internal_error', api.errorMessage(err)), runId: null, stdinOpen: false });
  } finally {
    if (controller === ctrl) controller = null;
  }
}

/** Runs one test case of the active file (the ▶ on a case). */
export async function runOneCase(id: string): Promise<void> {
  if (store.get().run.running) return;
  const tab = activeTab();
  if (!tab || tab.status !== 'ready') return;
  if (isUnsaved(tab)) void saveFile(tab.path);
  const language = effectiveLanguage(tab.path);
  if (!language) {
    setRun({ needsLanguage: true, path: tab.path, result: null, mode: 'io', cases: true });
    return;
  }
  await runCases(tab.path, language.id, [id]);
}

/**
 * Compiles once and runs the program per test case (all, or only `only`). Each case's
 * output and result go to its outcome in the test case state.
 */
async function runCases(path: string, language: string, only: string[] | null): Promise<void> {
  const entry = await ensureCases(path);
  if (store.get().run.running) return;
  const cases = entry.cases.filter((c) => !only || only.includes(c.id));
  if (cases.length === 0) return;
  const big = cases.findIndex((c) => new TextEncoder().encode(c.input).length > MAX_TEST_CASE_BYTES);
  if (big >= 0) {
    showToast(`Case ${entry.cases.indexOf(cases[big]) + 1} is larger than ${MAX_TEST_CASE_BYTES / 1024} KB; shorten it to run.`);
    return;
  }
  const ids = cases.map((c) => c.id);

  const ctrl = new AbortController();
  controller = ctrl;
  caseRunStarted(path, ids);
  setRun({
    mode: 'io',
    running: true,
    path,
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
  try {
    await api.runStream(
      { fileName: basename(path), language, content: getContent(path) ?? '', stdin: '', cases: cases.map((c) => c.input) },
      ctrl.signal,
      (event) => {
        if (controller !== ctrl) return;
        switch (event.type) {
          case 'started':
            setRun({ runId: event.id });
            break;
          case 'phase':
            setRun({ phase: event.phase });
            break;
          case 'output':
            if (event.case === undefined) {
              if (event.stream === 'compile') caseCompileOutput(path, event.data);
            } else if (ids[event.case]) {
              caseOutput(path, ids[event.case], event.stream, event.data);
            }
            break;
          case 'caseStart':
            if (ids[event.case]) caseStarted(path, ids[event.case]);
            break;
          case 'caseResult':
            if (ids[event.case]) caseFinished(path, ids[event.case], event.result);
            break;
          case 'result':
            result = event.result;
            break;
        }
      },
    );
    if (controller !== ctrl) return;
    const final = result ?? localResult('internal_error', 'The run ended unexpectedly.');
    caseRunFinished(path, final);
    setRun({ running: false, result: final, runId: null });
  } catch (err) {
    if (controller !== ctrl) {
      caseRunFinished(path, localResult('stopped', 'Stopped')); // stopped by the user
      return;
    }
    const final = localResult('internal_error', api.errorMessage(err));
    caseRunFinished(path, final);
    setRun({ running: false, result: final, runId: null });
  } finally {
    if (controller === ctrl) controller = null;
  }
}

/** Sends typed input to the running program (and echoes it in the console). */
export function sendInput(text: string): void {
  const { runId, stdinOpen, running, mode } = store.get().run;
  if (!running || !runId || !stdinOpen || text === '') return;
  emitConsole({ kind: 'output', mode, stream: 'input', data: text });
  api.sendStdin(runId, { data: text }).catch(reportStdinError);
}

/** Closes the program's stdin (end of input), sending `pending` text first. */
export function sendEOF(pending = ''): void {
  const { runId, stdinOpen, running, mode } = store.get().run;
  if (!running || !runId || !stdinOpen) return;
  if (pending) emitConsole({ kind: 'output', mode, stream: 'input', data: pending });
  setRun({ stdinOpen: false });
  api.sendStdin(runId, { data: pending, eof: true }).catch(reportStdinError);
}

function reportStdinError(err: unknown): void {
  // The program finishing while input is in flight is normal, not an error.
  if (api.isApiError(err, ErrorCode.RunNotFound) || api.isApiError(err, ErrorCode.StdinClosed)) return;
  showToast(`Couldn't send input: ${api.errorMessage(err)}`);
}

/** Aborts the running request; the server kills the process tree. */
export function stopRun(): void {
  const ctrl = controller;
  if (!ctrl) return;
  controller = null;
  ctrl.abort();
  setRun({ running: false, result: localResult('stopped', 'Stopped'), runId: null, stdinOpen: false });
}

export function toggleRun(): void {
  if (store.get().run.running) stopRun();
  else void runActive();
}
