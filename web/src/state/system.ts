// Live system usage for the status bar. Samples come on the page's event stream, requested
// only while shown (setting on) and the page is visible, so the server samples nothing
// otherwise. Keeps a short CPU history for the sparkline.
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
let errors = 0;

export function onSystem(listener: (s: SystemState) => void): () => void {
  listeners.add(listener);
  listener(state);
  return () => listeners.delete(listener);
}

function emit(): void {
  for (const l of listeners) l(state);
}

/** System samples are wanted: the setting is on and the page is visible. */
export function systemWanted(): boolean {
  return store.get().settings.editor.showSystemUsage && document.visibilityState === 'visible';
}

/** A sample from the page's event stream. */
export function applySystemSample(stats: SystemStats): void {
  errors = 0;
  state.latest = stats;
  state.unavailable = false;
  state.cpuHistory = [...state.cpuHistory, stats.cpu.percent].slice(-HISTORY);
  emit();
}

/** The event stream failed; after a few failures in a row, say so. */
export function systemStreamError(): void {
  if (++errors >= 3 && !state.unavailable) {
    state.unavailable = true;
    emit();
  }
}

/** Samples stopped (setting off or page hidden): a gap would make the sparkline lie. */
export function systemPaused(): void {
  state.cpuHistory = [];
  emit();
}
