// The run panel, in one of three modes:
//   - Console: output streams in and input is typed while the program runs.
//   - Input: the program's entire input is given up front; the output is read-only.
//   - Tests: several inputs per file, each with its own output and expected output.
// The mode it is in when you press Run decides how the program runs. The panel folds into a thin rail
// (horizontal), and in Input mode each section folds to its header (vertical). Layout persists.
import { MAX_TEST_BYTES } from '../api/types';
import { activeFile, activeRun, type Layout, store } from '../state/appState';
import { resizeLayout } from '../state/layout';
import { onStdinTaken, setStdin, stdinOf } from '../state/stdin';
import { fileCases, onCasesChange } from '../state/testcases';
import { arrowKeys, h } from '../util/dom';
import { type IconName, icon } from '../util/icons';
import { clamp, makeResizable } from '../util/resize';
import { kilobytes, overTestLimit } from '../util/size';
import { summaryTone } from './caseVerdicts';
import { copyOutputButton, createRunView, runStatus } from './runView';
import { createCasesView } from './testCasesView';

const MIN_PANEL_WIDTH = 260;
const MIN_EDITOR_WIDTH = 320;
const MIN_STDIN_HEIGHT = 60;
const MIN_OUTPUT_HEIGHT = 100;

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

  // --- Input tab: STDIN over STDOUT ---
  const stdin = h('textarea', {
    class: 'stdin-input',
    attrs: { placeholder: 'Input for the program (optional)', spellcheck: 'false', 'aria-label': 'Standard input' },
  });
  const stdinToggle = sectionToggle('Input', 'stdinCollapsed');
  // Over the size limit: the box turns red and its size shows (it isn't kept or run until shorter).
  const stdinSize = h('span', { class: 'over-limit-size', attrs: { role: 'status' } });
  const stdinSection = h('section', { class: 'io-section stdin-section' }, [
    h('div', { class: 'io-header' }, [stdinToggle, stdinSize]),
    stdin,
  ]);
  const splitHandle = h('div', { class: 'resize-handle resize-y', attrs: { 'aria-hidden': 'true' } });
  const ioRun = createRunView('io');
  const outputToggle = sectionToggle('Output', 'outputCollapsed');
  const outputSection = h('section', { class: 'io-section output-section' }, [
    h('div', { class: 'io-header' }, [outputToggle, ioRun.status, ioRun.meta, copyOutputButton(ioRun.outputText)]),
    ioRun.body,
  ]);
  const ioView = h('div', { class: 'io-view', attrs: { role: 'tabpanel', 'data-mode': 'io' } }, [stdinSection, splitHandle, outputSection]);

  // --- Tests tab ---
  const cases = createCasesView();

  // --- Console tab ---
  const consoleRun = createRunView('console');
  const consoleView = h('div', { class: 'io-view', attrs: { role: 'tabpanel', 'data-mode': 'console' } }, [
    h('section', { class: 'io-section output-section console-section' }, [
      h('div', { class: 'io-header' }, [consoleRun.status, consoleRun.meta, copyOutputButton(consoleRun.outputText)]),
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
    [icon('panelShow'), railDot, railLabel],
  );

  const panel = h('aside', { class: 'iopanel card' }, [rail, tabBar, ioView, cases.view, consoleView]);
  parent.append(handle, panel);

  // STDIN belongs to the active file (kept while the page is open).
  const markSize = (): void => {
    const over = overTestLimit(stdin.value);
    stdin.classList.toggle('over-limit', over);
    stdinSize.textContent = over ? `${kilobytes(new TextEncoder().encode(stdin.value).length)} / ${kilobytes(MAX_TEST_BYTES)}` : '';
  };
  stdin.addEventListener('input', () => {
    const path = store.get().activePath;
    if (path !== null) setStdin(path, stdin.value);
    markSize();
  });
  const showStdin = (path: string | null): void => {
    stdin.value = stdinOf(path);
    stdin.disabled = path === null;
    markSize();
  };
  store.select((s) => s.activePath, showStdin);
  onStdinTaken(() => showStdin(store.get().activePath));

  let casesShown: boolean | null = null; // before the first applyLayout (select runs it at once)
  // --- Layout: tab, sizes and collapse states ---
  store.select(
    (s) => s.layout,
    (layout) => applyLayout(layout),
  );

  function applyLayout(l: Layout): void {
    panel.dataset.mode = l.ioMode;
    const on = l.testCases && l.ioMode === 'io';
    panel.classList.toggle('test-cases', on);
    if (on !== casesShown) {
      casesShown = on;
      if (on) cases.refresh();
    }
    const mode = panelMode(l);
    for (const b of modeButtons) {
      const active = b.dataset.mode === mode;
      b.classList.toggle('active', active);
      b.setAttribute('aria-selected', String(active));
    }
    ioView.hidden = mode !== 'input';
    cases.view.hidden = mode !== 'tests';
    consoleView.hidden = mode !== 'console';
    railLabel.textContent = MODES.find((m) => m.mode === mode)?.label ?? '';

    panel.classList.toggle('collapsed', l.ioPanelCollapsed);
    // Variables, not inline sizes: the CSS for narrow widths can override them.
    panel.style.setProperty('--io-w', l.ioPanelCollapsed ? 'auto' : `${l.ioPanelWidth}px`);
    handle.hidden = l.ioPanelCollapsed;
    rail.hidden = !l.ioPanelCollapsed;

    panel.classList.toggle('stdin-collapsed', l.stdinCollapsed);
    panel.classList.toggle('output-collapsed', l.outputCollapsed);
    stdinToggle.setAttribute('aria-expanded', String(!l.stdinCollapsed));
    outputToggle.setAttribute('aria-expanded', String(!l.outputCollapsed));
    // The fixed STDIN height and the split handle only apply while both sections are open.
    const bothOpen = !l.stdinCollapsed && !l.outputCollapsed;
    splitHandle.hidden = !bothOpen;
    if (bothOpen) stdinSection.style.setProperty('--stdin-h', `${l.stdinHeight}px`);
    else stdinSection.style.removeProperty('--stdin-h');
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

/** A section header button (chevron + title) that folds the section to its header. */
function sectionToggle(title: string, key: 'stdinCollapsed' | 'outputCollapsed'): HTMLButtonElement {
  const chevron = h('span', { class: 'io-chevron' });
  chevron.append(icon('chevronDown', 11));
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
