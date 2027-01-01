// The run panel, in one of three modes:
//   - Console: output streams in and input is typed while the program runs.
//   - Input: the program's entire input is given up front; the output is read-only.
//   - Tests: several inputs per file, each with its own output and expected output.
// The mode it is in when you press Run decides how the program runs. The panel folds into a thin
// rail. What each mode shows is a part of its own (panels.ts).
import { activeFile, activeRun, type Layout, store } from '../state/appState';
import { resizeLayout } from '../state/layout';
import { fileCases, onCasesChange } from '../state/testcases';
import { arrowKeys, h } from '../util/dom';
import { type IconName, icon } from '../util/icons';
import { clamp, makeResizable } from '../util/resize';
import { summaryTone } from './caseVerdicts';
import { panelPart } from './panels';
import type { PartView } from './part';
import { runStatus } from './runView';

const MIN_PANEL_WIDTH = 260;
const MIN_EDITOR_WIDTH = 320;

/** The panel's three ways to run: Console, Input (all at once), Tests (several inputs). */
type PanelMode = 'console' | 'input' | 'tests';

const MODES: { mode: PanelMode; label: string; icon: IconName; title: string }[] = [
  { mode: 'console', label: 'Console', icon: 'prompt', title: 'Interactive: type input while the program runs' },
  { mode: 'input', label: 'Input', icon: 'stdin', title: 'Give all the input up front; the output is read-only' },
  {
    mode: 'tests',
    label: 'Tests',
    icon: 'tests',
    title: 'Several inputs per file, each with its own output and an optional expected output',
  },
];

function panelMode(l: Layout): PanelMode {
  return l.ioMode === 'console' ? 'console' : l.testCases ? 'tests' : 'input';
}

function setPanelMode(mode: PanelMode): void {
  resizeLayout(mode === 'console' ? { ioMode: 'console' } : { ioMode: 'io', testCases: mode === 'tests' });
}

/**
 * Mounts the panel-resize handle and the panel into `parent` (the main row),
 * to the right of the editor area.
 */
export function mountIOPanel(parent: HTMLElement): void {
  const handle = h('div', { class: 'resize-handle resize-x', attrs: { 'aria-hidden': 'true' } });

  // --- Header: the mode (its icon and name; Tests with a dot of how they did), and hide ---
  const testsDot = h('span', { class: 'io-mode-dot', attrs: { 'aria-hidden': 'true' } });
  const modeButtons = MODES.map((m) =>
    h(
      'button',
      {
        class: 'segment io-mode-btn',
        title: m.title,
        dataset: { mode: m.mode },
        attrs: { type: 'button', role: 'tab' },
        on: { click: () => setPanelMode(m.mode) },
      },
      [icon(m.icon), h('span', { class: 'io-mode-label', text: m.label }), ...(m.mode === 'tests' ? [testsDot] : [])],
    ),
  );
  const hidePanel = h('button', {
    class: 'icon-btn io-hide-panel',
    title: 'Hide panel',
    attrs: { type: 'button', 'aria-label': 'Hide the run panel' },
    on: { click: () => resizeLayout({ ioPanelCollapsed: true }) },
  });
  hidePanel.append(icon('panelHide'));
  const modes = h('div', { class: 'segmented io-modes', attrs: { role: 'tablist', 'aria-label': 'How to run' } }, modeButtons);
  arrowKeys(modes);
  const tabBar = h('div', { class: 'io-tabs card-head' }, [modes, hidePanel]);

  const views: Record<PanelMode, PartView> = { console: panelPart('console'), input: panelPart('input'), tests: panelPart('tests') };
  for (const { mode } of MODES) views[mode].el.setAttribute('role', 'tabpanel');

  // --- Rail: shown instead of the panel when it is collapsed ---
  const railDot = h('span', { class: 'io-rail-dot' });
  const railLabel = h('span', { class: 'io-rail-label' });
  const rail = h(
    'button',
    {
      class: 'io-rail',
      attrs: { 'aria-label': 'Show the input and output panel' },
      on: { click: () => resizeLayout({ ioPanelCollapsed: false }) },
    },
    [icon('panelShow'), railDot, railLabel],
  );

  const panel = h('aside', { class: 'iopanel card' }, [rail, tabBar, views.input.el, views.tests.el, views.console.el]);
  parent.append(handle, panel);

  let shown: PanelMode | null = null; // before the first applyLayout (select runs it at once)
  // --- Layout: tab, sizes and collapse states ---
  store.select(
    (s) => s.layout,
    (layout) => applyLayout(layout),
  );

  function applyLayout(l: Layout): void {
    const mode = panelMode(l);
    panel.classList.toggle('test-cases', mode === 'tests');
    if (mode !== shown) {
      if (shown) views[shown].shown?.(false);
      shown = mode;
      views[mode].shown?.(true);
    }
    for (const b of modeButtons) {
      const active = b.dataset.mode === mode;
      b.classList.toggle('active', active);
      b.setAttribute('aria-selected', String(active));
    }
    for (const m of MODES) views[m.mode].el.hidden = m.mode !== mode;
    railLabel.textContent = MODES.find((m) => m.mode === mode)?.label ?? '';

    panel.classList.toggle('collapsed', l.ioPanelCollapsed);
    // Variables, not inline sizes: the CSS for narrow widths can override them.
    panel.style.setProperty('--io-w', l.ioPanelCollapsed ? 'auto' : `${l.ioPanelWidth}px`);
    handle.hidden = l.ioPanelCollapsed;
    rail.hidden = !l.ioPanelCollapsed;
    updateRail();
  }

  // --- Run status on the rail; unfold the output when a run starts ---
  let revealedFor = -1;
  store.select(
    (s) => s.runs[s.activePath ?? ''],
    () => {
      const run = activeRun();
      updateRail();
      if (run.running && revealedFor !== run.startedAt) {
        revealedFor = run.startedAt;
        // A run's result is useless unseen: unfold the panel (and STDOUT in I/O).
        const l = store.get().layout;
        const patch: Partial<Layout> = {};
        if (l.ioPanelCollapsed) patch.ioPanelCollapsed = false;
        if (run.fills.input && l.outputCollapsed) patch.outputCollapsed = false;
        if (Object.keys(patch).length > 0) queueMicrotask(() => resizeLayout(patch));
      }
    },
  );

  // The dot on Tests: how the active file's cases did on their last run (red: one failed).
  function updateTestsDot(): void {
    const file = activeFile();
    const e = file?.status === 'ready' ? fileCases(file.path) : undefined;
    const tone = e?.status === 'ready' ? summaryTone(e) : '';
    testsDot.className = `io-mode-dot ${tone}`;
    testsDot.hidden = tone === '';
  }
  updateTestsDot();
  onCasesChange((c) => {
    if (c.kind === 'cases') updateTestsDot();
  });
  store.select((s) => s.activePath, updateTestsDot);

  function updateRail(): void {
    const s = runStatus(activeRun());
    railDot.className = `io-rail-dot ${s.tone}`;
    railDot.hidden = s.text === '';
    const l = store.get().layout;
    const what = MODES.find((m) => m.mode === panelMode(l))?.label ?? '';
    rail.title = s.text ? `Show ${what} (${s.text})` : `Show ${what}`;
  }

  // --- Resizing ---
  let startWidth = 0;
  makeResizable(handle, {
    axis: 'x',
    onStart: () => (startWidth = store.get().layout.ioPanelWidth),
    onDrag: (delta) => {
      const style = getComputedStyle(parent);
      const room = parent.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight);
      const max = Math.max(MIN_PANEL_WIDTH, room - MIN_EDITOR_WIDTH - otherWidths());
      resizeLayout({ ioPanelWidth: clamp(startWidth - delta, MIN_PANEL_WIDTH, max) });
    },
  });
  function otherWidths(): number {
    // Width taken by everything in the row except the editor and this panel. Overlays (the
    // drop-down terminal spans the whole row on top of it) take no room in the row.
    let w = 0;
    for (const child of Array.from(parent.children)) {
      if (child === panel || child.classList.contains('center')) continue;
      const position = getComputedStyle(child).position;
      if (position === 'absolute' || position === 'fixed') continue;
      w += (child as HTMLElement).offsetWidth;
    }
    return w;
  }
}
