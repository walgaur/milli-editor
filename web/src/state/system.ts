// Live system usage for the status bar: subscribed only while it's shown (setting on) and
// the page is visible, so the server samples nothing otherwise. Keeps a short CPU history
// for the sparkline.
import * as api from '../api/client';
import type { SystemStats } from '../api/types';
import { store } from './appState';

/** CPU history length: 30 samples ≈ the last minute. */
export const HISTORY = 30;

export interface SystemState {
  latest: SystemStats | null;
  cpuHistory: number[];
  /** The stream failed (server too old, or gone); shown as unavailable. */
  unavailable: boolean;
}

const state: SystemState = { latest: null, cpuHistory: [], unavailable: false };
const listeners = new Set<(s: SystemState) => void>();
let close: (() => void) | null = null;
let errors = 0;

export function onSystem(listener: (s: SystemState) => void): () => void {
  listeners.add(listener);
  listener(state);
  return () => listeners.delete(listener);
}

function emit(): void {
  for (const l of listeners) l(state);
}

function wanted(): boolean {
  return store.get().settings.editor.showSystemUsage && document.visibilityState === 'visible';
}

function update(): void {
  if (wanted() && !close) {
    close = api.subscribeSystem(
      (stats) => {
        errors = 0;
        state.latest = stats;
        state.unavailable = false;
        state.cpuHistory = [...state.cpuHistory, stats.cpu.percent].slice(-HISTORY);
        emit();
      },
      () => {
        // EventSource retries on its own; after a few failures in a row, say so.
        if (++errors >= 3 && !state.unavailable) {
          state.unavailable = true;
          emit();
        }
      },
    );
  } else if (!wanted() && close) {
    close();
    close = null;
    state.cpuHistory = []; // a gap would make the sparkline lie
    emit();
  }
}

/** Starts following the setting and page visibility. */
export function initSystemUsage(): void {
  store.select(
    (s) => s.settings.editor.showSystemUsage,
    () => update(),
  );
  document.addEventListener('visibilitychange', update);
}
