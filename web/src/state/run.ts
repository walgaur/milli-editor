// Running the active file: one run at a time, Stop aborts the request.
import * as api from '../api/client';
import type { RunResult } from '../api/types';
import { basename } from '../util/paths';
import { activeTab, setRun, store } from './appState';
import { getContent } from './documents';
import { effectiveLanguage } from './languages';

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

/** Runs the active tab's current editor content (unsaved changes included; never saves). */
export async function runActive(): Promise<void> {
  if (store.get().run.running) return;
  const tab = activeTab();
  if (!tab || tab.status !== 'ready') return;

  const language = effectiveLanguage(tab.path);
  if (!language) {
    setRun({ needsLanguage: true, path: tab.path, result: null });
    return;
  }

  const ctrl = new AbortController();
  controller = ctrl;
  setRun({ running: true, path: tab.path, result: null, startedAt: performance.now(), needsLanguage: false });

  try {
    const result = await api.run(
      {
        fileName: basename(tab.path),
        language: language.id,
        content: getContent(tab.path) ?? '',
        stdin: store.get().stdin,
      },
      ctrl.signal,
    );
    if (controller !== ctrl) return;
    setRun({ running: false, result });
  } catch (err) {
    if (controller !== ctrl) return; // stopped: the UI already shows "Stopped"
    setRun({ running: false, result: localResult('internal_error', api.errorMessage(err)) });
  } finally {
    if (controller === ctrl) controller = null;
  }
}

/** Aborts the running request; the server kills the process tree. */
export function stopRun(): void {
  const ctrl = controller;
  if (!ctrl) return;
  controller = null;
  ctrl.abort();
  setRun({ running: false, result: localResult('stopped', 'Stopped') });
}

export function toggleRun(): void {
  if (store.get().run.running) stopRun();
  else void runActive();
}
