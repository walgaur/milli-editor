// Which panels are on screen: what a run fills depends on it (runFills.ts).
import type { PanelKey } from '../dock/layout';
import { type Dock, paneOf, seenTabs } from '../dock/moves';
import { PANELS, type PanelId } from '../dock/panels';
import { store } from './appState';
import { revealPanel } from './dock';
import { resizeLayout } from './layout';
import type { RunFills } from './runFills';

const RUN_PANELS: readonly PanelId[] = ['console', 'input', 'output', 'tests', 'result'];

/** The run panels among these tabs, with the parts they hold (Output in Input). */
function runPanels(d: Dock, tabs: readonly string[]): PanelId[] {
  const has = RUN_PANELS.filter((id) => tabs.includes(`:${id}`));
  const held = RUN_PANELS.filter((id) => {
    const panel = PANELS[id];
    return 'partOf' in panel && has.includes(panel.partOf) && !paneOf(d, `:${id}`);
  });
  return [...has, ...held];
}

/**
 * The run panels in view. With none in view (folded, or behind a pane that fills the window),
 * the ones in front there count: a run brings them back.
 */
export function visiblePanels(): ReadonlySet<PanelId> {
  const { dock } = store.get();
  const seen = runPanels(dock, seenTabs(dock));
  if (seen.length > 0) return new Set(seen);
  return new Set(
    runPanels(
      dock,
      Object.values(dock.panes).map((p) => p.front),
    ),
  );
}

/** The run panel the keyboard is in, or null (the code, Files, the top bar). */
export function focusedPanel(): PanelId | null {
  const { dock } = store.get();
  return RUN_PANELS.find((id) => `:${id}` === dock.panes[dock.focus]?.front) ?? null;
}

/** Brings what a run fills into view. The keyboard stays where it is. */
export function revealFills(fills: RunFills): void {
  const seen = visiblePanels();
  const show = (id: PanelId, or: PanelId): void => {
    const { dock } = store.get();
    const inView = (one: PanelId): boolean => seenTabs(dock).includes(`:${one}` as PanelKey);
    if (!inView(id) && !(inView(or) && seen.has(or))) revealPanel(`:${id}`);
  };
  if (fills.console) show('console', 'console');
  if (fills.input) show('input', 'output');
  if (fills.cases) show('tests', 'result');
  if (fills.input && store.get().layout.outputCollapsed) resizeLayout({ outputCollapsed: false });
}
