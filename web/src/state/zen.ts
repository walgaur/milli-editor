// Zen mode: only the island and the code. Files, the run panel and the status bar step
// away; a run brings the run panel back (its result is what you're waiting for). The same
// shortcut, or the button in the top bar, leaves it. Not saved: a reload starts normal.

import { createEmitter } from '../util/emitter';

let on = false;
const changes = createEmitter<boolean>();

export function isZen(): boolean {
  return on;
}

export function toggleZen(): void {
  on = !on;
  changes.emit(on);
}

/** Calls `listener` when Zen mode is entered or left (components/zen.ts shows it). */
export function onZen(listener: (on: boolean) => void): () => void {
  return changes.on(listener);
}
