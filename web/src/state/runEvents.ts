// Run events: a run is started with a short request; its events arrive on the page's one
// event stream (see pageEvents) and are handed to the run here by id.
import * as api from '../api/client';
import type { PageRunEvent, RunEvent, RunRequest, RunResult } from '../api/types';

export function localResult(status: RunResult['status'], message: string): RunResult {
  return {
    status,
    compileOutput: '',
    stdout: '',
    stderr: '',
    exitCode: null,
    compileTimeMs: null,
    buildReused: false,
    runTimeMs: null,
    peakMemoryBytes: null,
    peakMemoryAtMost: false,
    truncated: false,
    message,
  };
}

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
export async function streamRun(req: RunRequest, signal: AbortSignal, onEvent: (event: RunEvent) => void): Promise<void> {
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
