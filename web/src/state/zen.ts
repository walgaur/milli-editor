// Zen mode: only the island and the code. Files, the run panel and the status bar step
// away; a run brings the run panel back (its result is what you're waiting for). The same
// shortcut, or the button in the top bar, leaves it. Not saved: a reload starts normal.
import { store } from './appState';

let on = false;
const listeners = new Set<(on: boolean) => void>();

export function isZen(): boolean {
  return on;
}

export function toggleZen(): void {
  setZen(!on);
}

export function setZen(next: boolean): void {
  if (next === on) return;
  on = next;
  document.body.classList.toggle('zen', on);
  document.body.classList.remove('zen-run');
  for (const l of [...listeners]) l(on);
}

export function onZen(listener: (on: boolean) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// A run in Zen shows the run panel until Zen is left (or entered again).
store.select(
  (s) => s.runs[s.activePath ?? '']?.running ?? false,
  (running) => {
    if (on && running) document.body.classList.add('zen-run');
  },
);
