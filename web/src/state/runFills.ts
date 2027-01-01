// What a run fills: decided by what's on screen, so one Run button is enough.
import type { PanelId } from '../dock/panels';

/** The Console alone; or Input, the test cases, or both in one run. */
export interface RunFills {
  console: boolean;
  input: boolean;
  cases: boolean;
}

export const NOTHING: RunFills = { console: false, input: false, cases: false };

/**
 * What Run fills. `only` is the panel with the keyboard (null: the code or the top bar), which
 * then runs alone. An empty Input is left out beside cases: a program that waits for input in a
 * loop would use up its time limit before the first case.
 */
export function fillsFor(visible: ReadonlySet<PanelId>, file: { hasInput: boolean; hasCases: boolean }, only: PanelId | null): RunFills {
  const inTests = only === 'tests' || only === 'result';
  if (only === 'console') return { ...NOTHING, console: true };
  if (only === 'input' || only === 'output') return { ...NOTHING, input: true };
  if (inTests && file.hasCases) return { ...NOTHING, cases: true };

  const seesConsole = visible.has('console');
  const seesInput = visible.has('input') || visible.has('output');
  const seesTests = visible.has('tests') || visible.has('result');
  // (Tests by itself runs its one empty case: its result is all there is to see.)
  const cases = seesTests && (file.hasCases || (!seesInput && !seesConsole));
  const input = seesInput && (file.hasInput || (!cases && !seesConsole));
  if (cases || input) return { ...NOTHING, cases, input };
  // Nothing on screen has anything to run: what opens for it.
  return !seesConsole && file.hasCases ? { ...NOTHING, cases: true } : { ...NOTHING, console: true };
}
