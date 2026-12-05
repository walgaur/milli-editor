// Right panel with two tabs, like OneCompiler:
//   - Console: a simple terminal. Output streams in and input is typed while the program runs.
//   - I/O: STDIN is given up front (the program's entire input) and STDOUT is read-only.
// The tab you are on when you press Run decides the mode. The panel folds into a thin rail
// (horizontal), and in I/O each section folds to its header (vertical). Layout persists.
import type { IOMode } from '../api/types';
import { activeRun, type Layout, stdinOf, store } from '../state/appState';
import { resizeLayout } from '../state/layout';
import { h } from '../util/dom';
import { icon } from '../util/icons';
import { clamp, makeResizable } from '../util/resize';
import { createRunView, runStatus } from './runView';
import { createCasesView } from './testCasesView';

const MIN_PANEL_WIDTH = 260;
const MIN_EDITOR_WIDTH = 320;
const MIN_STDIN_HEIGHT = 60;
const MIN_OUTPUT_HEIGHT = 100;

const TABS: { mode: IOMode; label: string; icon: 'terminal' | 'inout'; title: string }[] = [
  { mode: 'console', label: 'Console', icon: 'terminal', title: 'Interactive: type input while the program runs' },
  { mode: 'io', label: 'I/O', icon: 'inout', title: 'Give all input up front in STDIN; output is read-only' },
];

/**
 * Mounts the panel-resize handle and the panel into `parent` (the main row),
 * to the right of the editor area.
 */
export function mountIOPanel(parent: HTMLElement): void {
  const handle = h('div', { class: 'resize-handle resize-x', attrs: { 'aria-hidden': 'true' } });

  // --- Tab bar ---
  const tabButtons = TABS.map((t) => {
    const b = h(
      'button',
      {
        class: 'io-tab',
        title: t.title,
        attrs: { role: 'tab', 'data-mode': t.mode },
        on: { click: () => resizeLayout({ ioMode: t.mode }) },
      },
      [h('span', { class: 'io-tab-icon' }), h('span', { text: t.label })],
    );
    b.firstElementChild?.append(icon(t.icon, 14));
    return b;
  });
  const hidePanel = h('button', {
    class: 'icon-btn io-hide-panel',
    title: 'Hide panel',
    attrs: { 'aria-label': 'Hide the input and output panel' },
    on: { click: () => resizeLayout({ ioPanelCollapsed: true }) },
  });
  hidePanel.append(icon('panelHide', 14));
  // Test case mode switch (I/O tab only).
  const casesSwitch = h(
    'button',
    {
      class: 'io-switch',
      title: 'Test cases: several inputs per file, each with its own output and an optional expected output',
      attrs: { type: 'button', role: 'switch', 'aria-checked': 'false' },
      on: { click: () => resizeLayout({ testCases: !store.get().layout.testCases }) },
    },
    [
      h('span', { class: 'io-switch-label', text: 'Test cases' }),
      h('span', { class: 'io-switch-track', attrs: { 'aria-hidden': 'true' } }),
    ],
  );
  const tabBar = h('div', { class: 'io-tabs', attrs: { role: 'tablist' } }, [
    ...tabButtons,
    h('div', { class: 'spacer' }),
    casesSwitch,
    hidePanel,
  ]);

  // --- I/O tab: STDIN over STDOUT ---
  const stdin = h('textarea', {
    class: 'stdin-input',
    attrs: { placeholder: 'Input for the program (optional)', spellcheck: 'false', 'aria-label': 'Standard input' },
  });
  const stdinToggle = sectionToggle('STDIN', 'stdinCollapsed');
  const cases = createCasesView();
  const stdinSection = h('section', { class: 'io-section stdin-section' }, [
    h('div', { class: 'io-header' }, [stdinToggle, h('div', { class: 'spacer' }), cases.inputActions]),
    stdin,
    cases.input,
  ]);
  const splitHandle = h('div', { class: 'resize-handle resize-y', attrs: { 'aria-hidden': 'true' } });
  const ioRun = createRunView('io');
  const outputToggle = sectionToggle('STDOUT', 'outputCollapsed');
  const outputSection = h('section', { class: 'io-section output-section' }, [
    h('div', { class: 'io-header' }, [outputToggle, ioRun.status, ioRun.meta, cases.status, cases.meta]),
    ioRun.body,
    cases.body,
  ]);
  const ioView = h('div', { class: 'io-view', attrs: { role: 'tabpanel', 'data-mode': 'io' } }, [
    cases.bar,
    stdinSection,
    splitHandle,
    outputSection,
  ]);

  // --- Console tab ---
  const consoleRun = createRunView('console');
  const consoleView = h('div', { class: 'io-view', attrs: { role: 'tabpanel', 'data-mode': 'console' } }, [
    h('section', { class: 'io-section output-section console-section' }, [
      h('div', { class: 'io-header' }, [consoleRun.status, consoleRun.meta]),
      consoleRun.body,
    ]),
  ]);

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
    [icon('panelShow', 14), railDot, railLabel],
  );

  const panel = h('aside', { class: 'iopanel' }, [rail, tabBar, ioView, consoleView]);
  parent.append(handle, panel);

  // STDIN belongs to the active file (kept while the page is open).
  stdin.addEventListener('input', () => {
    const path = store.get().activePath;
    if (path !== null) store.update((s) => ({ stdin: { ...s.stdin, [path]: stdin.value } }));
  });
  store.select(
    (s) => s.activePath,
    (path) => {
      stdin.value = stdinOf(path);
      stdin.disabled = path === null;
    },
  );

  let casesShown: boolean | null = null; // before the first applyLayout (select runs it at once)
  // --- Layout: tab, sizes and collapse states ---
  store.select(
    (s) => s.layout,
    (layout) => applyLayout(layout),
  );

  function applyLayout(l: Layout): void {
    panel.dataset.mode = l.ioMode;
    // Test case mode swaps STDIN/STDOUT for the selected case's input and output.
    const on = l.testCases;
    casesSwitch.hidden = l.ioMode !== 'io';
    casesSwitch.setAttribute('aria-checked', String(on));
    casesSwitch.classList.toggle('on', on);
    panel.classList.toggle('test-cases', on);
    for (const el of [cases.bar, cases.inputActions, cases.input, cases.status, cases.meta, cases.body]) el.hidden = !on;
    for (const el of [stdin, ioRun.status, ioRun.meta, ioRun.body]) el.hidden = on;
    setTitle(stdinToggle, on ? 'TEST CASE' : 'STDIN');
    setTitle(outputToggle, on ? 'OUTPUT' : 'STDOUT');
    if (on !== casesShown) {
      casesShown = on;
      if (on) cases.refresh();
    }
    for (const b of tabButtons) {
      const active = b.dataset.mode === l.ioMode;
      b.classList.toggle('active', active);
      b.setAttribute('aria-selected', String(active));
    }
    ioView.hidden = l.ioMode !== 'io';
    consoleView.hidden = l.ioMode !== 'console';
    railLabel.textContent = l.ioMode === 'console' ? 'CONSOLE' : on ? 'TEST CASES' : 'STDIN · STDOUT';

    panel.classList.toggle('collapsed', l.ioPanelCollapsed);
    panel.style.width = l.ioPanelCollapsed ? '' : `${l.ioPanelWidth}px`;
    handle.hidden = l.ioPanelCollapsed;
    rail.hidden = !l.ioPanelCollapsed;

    panel.classList.toggle('stdin-collapsed', l.stdinCollapsed);
    panel.classList.toggle('output-collapsed', l.outputCollapsed);
    stdinToggle.setAttribute('aria-expanded', String(!l.stdinCollapsed));
    outputToggle.setAttribute('aria-expanded', String(!l.outputCollapsed));
    // The fixed STDIN height and the split handle only apply while both sections are open.
    const bothOpen = !l.stdinCollapsed && !l.outputCollapsed;
    splitHandle.hidden = !bothOpen;
    stdinSection.style.height = bothOpen ? `${l.stdinHeight}px` : '';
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
        if (run.mode === 'io' && l.outputCollapsed) patch.outputCollapsed = false;
        if (Object.keys(patch).length > 0) queueMicrotask(() => resizeLayout(patch));
      }
    },
  );

  function updateRail(): void {
    const s = runStatus(activeRun());
    railDot.className = `io-rail-dot ${s.tone}`;
    railDot.hidden = s.text === '';
    const l = store.get().layout;
    const what = l.ioMode === 'console' ? 'Console' : l.testCases ? 'Test cases' : 'STDIN / STDOUT';
    rail.title = s.text ? `Show ${what} (${s.text})` : `Show ${what}`;
  }

  // --- Resizing ---
  let startWidth = 0;
  makeResizable(handle, {
    axis: 'x',
    onStart: () => (startWidth = store.get().layout.ioPanelWidth),
    onDrag: (delta) => {
      const max = Math.max(MIN_PANEL_WIDTH, parent.clientWidth - MIN_EDITOR_WIDTH - otherWidths());
      resizeLayout({ ioPanelWidth: clamp(startWidth - delta, MIN_PANEL_WIDTH, max) });
    },
  });
  function otherWidths(): number {
    // Width taken by everything in the row except the editor and this panel.
    let w = 0;
    for (const child of Array.from(parent.children)) {
      if (child === panel || child.classList.contains('editor-area')) continue;
      w += (child as HTMLElement).offsetWidth;
    }
    return w;
  }

  let startHeight = 0;
  makeResizable(splitHandle, {
    axis: 'y',
    onStart: () => (startHeight = store.get().layout.stdinHeight),
    onDrag: (delta) => {
      const max = Math.max(MIN_STDIN_HEIGHT, ioView.clientHeight - MIN_OUTPUT_HEIGHT);
      resizeLayout({ stdinHeight: clamp(startHeight + delta, MIN_STDIN_HEIGHT, max) });
    },
  });
}

function setTitle(toggle: HTMLButtonElement, title: string): void {
  const el = toggle.querySelector('.io-title');
  if (el && el.textContent !== title) el.textContent = title;
  toggle.title = `Collapse or expand ${title}`;
}

/** A section header button (chevron + title) that folds the section to its header. */
function sectionToggle(title: string, key: 'stdinCollapsed' | 'outputCollapsed'): HTMLButtonElement {
  const chevron = h('span', { class: 'io-chevron' });
  chevron.append(icon('chevronDown', 12));
  return h(
    'button',
    {
      class: 'io-toggle',
      title: `Collapse or expand ${title}`,
      attrs: { 'aria-expanded': 'true' },
      on: {
        click: () => {
          const patch: Partial<Layout> = {};
          patch[key] = !store.get().layout[key];
          resizeLayout(patch);
        },
      },
    },
    [chevron, h('span', { class: 'io-title', text: title })],
  );
}
