// Which panels are on screen: what a run fills depends on it (runFills.ts).
import type { PanelId } from '../dock/panels';
import { store } from './appState';

/** The run panels in view. A folded run panel counts as open: a run unfolds it. */
export function visiblePanels(): ReadonlySet<PanelId> {
  const { ioMode, testCases } = store.get().layout;
  if (ioMode === 'console') return new Set(['console']);
  return new Set(testCases ? ['tests', 'result'] : ['input', 'output']);
}
