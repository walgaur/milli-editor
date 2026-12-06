// Every run in progress on this milli server, from every browser tab. The server pushes the
// list on the page's event stream when a run starts or ends, and every ~2 s while something
// runs.
import type { RunInfo, RunList } from '../api/types';
import { createEmitter } from '../util/emitter';

export interface RunsState {
  runs: RunInfo[];
  /** serverTime - Date.now(), to compute run times with the server's clock. */
  clockOffset: number;
}

const state: RunsState = { runs: [], clockOffset: 0 };
const changes = createEmitter<RunsState>();

/** Calls `listener` now and on every change. */
export function onRuns(listener: (s: RunsState) => void): () => void {
  const off = changes.on(listener);
  listener(state);
  return off;
}

/** A run list from the page's event stream. */
export function applyRunList(list: RunList): void {
  state.runs = list.runs;
  state.clockOffset = list.now - Date.now();
  changes.emit(state);
}

/** How long a run has been going, in ms. */
export function elapsedMs(run: RunInfo, s: RunsState = state): number {
  return Math.max(0, Date.now() + s.clockOffset - run.startedAt);
}
