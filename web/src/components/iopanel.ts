// Right panel: STDIN on top, STDOUT below (resizable), plus the editor/panel resize handle.
// The whole panel folds into a thin rail (horizontal), and each section folds to its header
// (vertical). Collapse states persist with the other layout state.
import type { RunResult, RunStatus } from '../api/types';
import { type Layout, type RunState, store } from '../state/appState';
import { resizeLayout } from '../state/layout';
import { onConsole, sendEOF, sendInput } from '../state/run';
import { clearChildren, h } from '../util/dom';
import { icon } from '../util/icons';
import { basename } from '../util/paths';
import { clamp, makeResizable } from '../util/resize';

const MIN_PANEL_WIDTH = 260;
const MIN_EDITOR_WIDTH = 320;
const MIN_STDIN_HEIGHT = 60;
const MIN_OUTPUT_HEIGHT = 100;

const STATUS_LABELS: Record<RunStatus, { label: string; tone: 'ok' | 'error' | 'warn' | 'muted' }> = {
  success: { label: 'Success', tone: 'ok' },
  compile_error: { label: 'Compilation error', tone: 'error' },
  runtime_error: { label: 'Runtime error', tone: 'error' },
  stopped: { label: 'Stopped', tone: 'muted' },
  memory_limit_exceeded: { label: 'Memory limit exceeded', tone: 'error' },
  output_limit_exceeded: { label: 'Output limit exceeded', tone: 'warn' },
  toolchain_missing: { label: 'Toolchain not installed', tone: 'warn' },
  invalid_request: { label: 'Cannot run', tone: 'warn' },
  internal_error: { label: 'Error', tone: 'error' },
};

/**
 * Mounts the panel-resize handle and the panel into `parent` (the main row),
 * to the right of the editor area.
 */
export function mountIOPanel(parent: HTMLElement): void {
  const handle = h('div', { class: 'resize-handle resize-x', attrs: { 'aria-hidden': 'true' } });

  const stdin = h('textarea', {
    class: 'stdin-input',
    attrs: {
      placeholder: 'Input for the program (optional). Leave empty to type input while it runs.',
      spellcheck: 'false',
      'aria-label': 'Standard input',
    },
  });
  const hidePanel = h('button', {
    class: 'icon-btn io-hide-panel',
    title: 'Hide STDIN / STDOUT',
    attrs: { 'aria-label': 'Hide the input and output panel' },
    on: { click: () => resizeLayout({ ioPanelCollapsed: true }) },
  });
  hidePanel.append(icon('panelHide', 14));
  const stdinToggle = sectionToggle('STDIN', 'stdinCollapsed');
  const stdinSection = h('section', { class: 'io-section stdin-section' }, [
    h('div', { class: 'io-header' }, [stdinToggle, h('div', { class: 'spacer' }), hidePanel]),
    stdin,
  ]);
  const splitHandle = h('div', { class: 'resize-handle resize-y', attrs: { 'aria-hidden': 'true' } });

  const statusLabel = h('span', { class: 'run-status' });
  const meta = h('span', { class: 'run-meta' });
  const body = h('div', { class: 'output-body' });
  const outputToggle = sectionToggle('STDOUT', 'outputCollapsed');
  const outputSection = h('section', { class: 'io-section output-section' }, [
    h('div', { class: 'io-header' }, [outputToggle, statusLabel, meta]),
    body,
  ]);

  // Shown instead of the panel when it is collapsed; the dot mirrors the run status.
  const railDot = h('span', { class: 'io-rail-dot' });
  const rail = h(
    'button',
    {
      class: 'io-rail',
      title: 'Show STDIN / STDOUT',
      attrs: { 'aria-label': 'Show the input and output panel' },
      on: { click: () => resizeLayout({ ioPanelCollapsed: false }) },
    },
    [icon('panelShow', 14), railDot, h('span', { class: 'io-rail-label', text: 'STDIN · STDOUT' })],
  );

  const panel = h('aside', { class: 'iopanel' }, [rail, stdinSection, splitHandle, outputSection]);
  parent.append(handle, panel);

  // --- STDIN ---
  stdin.addEventListener('input', () => store.set({ stdin: stdin.value }));

  // --- Sizes and collapse states ---
  store.select(
    (s) => s.layout,
    (layout) => applyLayout(layout),
  );

  function applyLayout(l: Layout): void {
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
  }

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
      const max = Math.max(MIN_STDIN_HEIGHT, panel.clientHeight - MIN_OUTPUT_HEIGHT);
      resizeLayout({ stdinHeight: clamp(startHeight + delta, MIN_STDIN_HEIGHT, max) });
    },
  });

  // --- Output: live console ---
  // Persistent elements, updated in place: streamed output is appended as it arrives
  // (plain text nodes, never re-rendered), and run-state changes only touch the chrome.
  const messages = h('div', { class: 'output-messages' });
  const compilePre = h('pre', { class: 'output-pre warn' });
  const compileBlock = h('div', { class: 'output-block' }, [h('div', { class: 'output-label', text: 'Compiler output' }), compilePre]);
  const consolePre = h('pre', { class: 'output-pre console', attrs: { 'aria-live': 'polite' } });
  const inputField = h('input', {
    class: 'console-input',
    attrs: {
      type: 'text',
      spellcheck: 'false',
      autocomplete: 'off',
      placeholder: 'Type input for the program, Enter to send',
      'aria-label': 'Input for the running program',
    },
  });
  const eofButton = h('button', {
    class: 'btn btn-small',
    text: 'EOF',
    title: 'End of input (Ctrl+D): close the program’s stdin',
    attrs: { type: 'button' },
    on: { click: () => endInput() },
  });
  const inputRow = h('div', { class: 'console-input-row' }, [h('span', { class: 'console-prompt', text: '›' }), inputField, eofButton]);
  const hint = h('div', { class: 'output-hint' });
  body.append(messages, compileBlock, consolePre, inputRow, hint);
  compileBlock.hidden = true;
  consolePre.hidden = true;
  inputRow.hidden = true;
  let consoleEmpty = true;

  function endInput(): void {
    sendEOF(inputField.value);
    inputField.value = '';
  }

  inputField.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      sendInput(`${inputField.value}\n`);
      inputField.value = '';
    } else if ((e.ctrlKey || e.metaKey) && (e.key === 'd' || e.key === 'D')) {
      e.preventDefault();
      endInput();
    }
  });

  onConsole((chunk) => {
    if (chunk.kind === 'reset') {
      compilePre.textContent = '';
      consolePre.textContent = '';
      compileBlock.hidden = true;
      consoleEmpty = true;
      return;
    }
    const stick = isScrolledToBottom(body);
    if (chunk.stream === 'compile') {
      compilePre.append(chunk.data);
      compileBlock.hidden = false;
    } else if (chunk.stream === 'stdout') {
      consolePre.append(chunk.data);
    } else {
      // stderr in red; typed input echoed like a terminal would.
      const cls = chunk.stream === 'stderr' ? 'console-stderr' : 'console-echo';
      const last = consolePre.lastChild;
      if (last instanceof HTMLElement && last.className === cls) last.append(chunk.data);
      else consolePre.append(h('span', { class: cls, text: chunk.data }));
    }
    if (chunk.stream !== 'compile') {
      consoleEmpty = false;
      consolePre.hidden = false;
    }
    hint.hidden = true;
    if (stick) body.scrollTop = body.scrollHeight;
  });

  let ticker: ReturnType<typeof setInterval> | undefined;
  let tickingFor = -1;
  store.select(
    (s) => s.run,
    (run) => renderRun(run),
  );

  function renderRun(run: RunState): void {
    clearChildren(messages);
    meta.textContent = '';
    if (!run.running && ticker !== undefined) {
      clearInterval(ticker);
      ticker = undefined;
      tickingFor = -1;
    }
    const acceptsInput = run.running && run.interactive && run.stdinOpen && run.phase === 'running';
    const wasHidden = inputRow.hidden;
    inputRow.hidden = !acceptsInput;
    if (acceptsInput && wasHidden && document.activeElement === document.body) inputField.focus();
    consolePre.hidden = consoleEmpty && !acceptsInput;

    if (run.running) {
      revealOutput();
      setStatus(run.phase === 'compiling' ? 'Compiling…' : 'Running…', 'running');
      const elapsed = (): string => `${((performance.now() - run.startedAt) / 1000).toFixed(1)} s`;
      meta.textContent = elapsed();
      if (tickingFor !== run.startedAt) {
        clearInterval(ticker);
        tickingFor = run.startedAt;
        ticker = setInterval(() => (meta.textContent = elapsed()), 100);
      }
      setHint(consoleEmpty && compileBlock.hidden ? (run.path ? `Running ${basename(run.path)}…` : 'Running…') : '');
      return;
    }
    if (run.needsLanguage) {
      setStatus('Choose a language', 'warn');
      messages.append(
        h('div', {
          class: 'output-message warn',
          text: "milli can't tell which language this file is. Pick one in the language dropdown, then run again.",
        }),
      );
      setHint('');
      return;
    }
    if (!run.result) {
      setStatus('', 'muted');
      setHint('Run the file to see its output here.');
      return;
    }
    renderResult(run.result);
  }

  function setHint(text: string): void {
    hint.textContent = text;
    hint.hidden = text === '';
  }

  function setStatus(text: string, tone: string): void {
    statusLabel.textContent = text;
    statusLabel.className = `run-status ${tone}`;
    railDot.className = `io-rail-dot ${tone}`;
    railDot.hidden = text === '';
    rail.title = text ? `Show STDIN / STDOUT (${text})` : 'Show STDIN / STDOUT';
  }

  /** A run's result is useless unseen: unfold the panel and STDOUT when a run starts. */
  function revealOutput(): void {
    const l = store.get().layout;
    if (l.ioPanelCollapsed || l.outputCollapsed) {
      queueMicrotask(() => resizeLayout({ ioPanelCollapsed: false, outputCollapsed: false }));
    }
  }

  /** Final status, timings and notices; the output itself is already in the console. */
  function renderResult(r: RunResult): void {
    const status = STATUS_LABELS[r.status] ?? { label: r.status, tone: 'error' as const };
    setStatus(status.label, status.tone);

    const parts: string[] = [];
    if (r.compileTimeMs !== null) parts.push(`compiled ${formatMs(r.compileTimeMs)}`);
    if (r.runTimeMs !== null) parts.push(`ran ${formatMs(r.runTimeMs)}`);
    if (r.exitCode !== null) parts.push(`exit code ${r.exitCode}`);
    meta.textContent = parts.join(' · ');

    // The truncation notice already explains an output-limit stop.
    if (r.message && !r.truncated) {
      messages.append(h('div', { class: `output-message ${status.tone}`, text: r.message }));
    }
    if (r.truncated) {
      const limit = store.get().settings.limits.outputLimitMB;
      messages.append(
        h('div', {
          class: 'output-message warn',
          text: `Output truncated: the ${limit} MB output limit was reached and the program was stopped.`,
        }),
      );
    }
    const noOutput = !r.stdout && !r.stderr && (r.status === 'success' || r.status === 'runtime_error');
    setHint(noOutput && consoleEmpty ? 'The program produced no output.' : '');
  }
}

function isScrolledToBottom(el: HTMLElement): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight < 24;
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

function formatMs(ms: number): string {
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(2)} s`;
}
