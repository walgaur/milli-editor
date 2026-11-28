// Right panel: STDIN on top, Output below (resizable), plus the editor/panel resize handle.
import type { RunResult, RunStatus } from '../api/types';
import { type RunState, store } from '../state/appState';
import { resizeLayout } from '../state/layout';
import { clearChildren, h } from '../util/dom';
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
    attrs: { placeholder: 'Input for the program (optional)', spellcheck: 'false', 'aria-label': 'Standard input' },
  });
  const stdinSection = h('section', { class: 'io-section stdin-section' }, [
    h('div', { class: 'io-header' }, [h('span', { class: 'io-title', text: 'STDIN' })]),
    stdin,
  ]);
  const splitHandle = h('div', { class: 'resize-handle resize-y', attrs: { 'aria-hidden': 'true' } });

  const statusLabel = h('span', { class: 'run-status' });
  const meta = h('span', { class: 'run-meta' });
  const body = h('div', { class: 'output-body' });
  const outputSection = h('section', { class: 'io-section output-section' }, [
    h('div', { class: 'io-header' }, [h('span', { class: 'io-title', text: 'Output' }), statusLabel, meta]),
    body,
  ]);
  const panel = h('aside', { class: 'iopanel' }, [stdinSection, splitHandle, outputSection]);
  parent.append(handle, panel);

  // --- STDIN ---
  stdin.addEventListener('input', () => store.set({ stdin: stdin.value }));

  // --- Sizes ---
  store.select(
    (s) => s.layout.ioPanelWidth,
    (w) => (panel.style.width = `${w}px`),
  );
  store.select(
    (s) => s.layout.stdinHeight,
    (hgt) => (stdinSection.style.height = `${hgt}px`),
  );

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

  // --- Output ---
  let ticker: ReturnType<typeof setInterval> | undefined;
  store.select(
    (s) => s.run,
    (run) => renderRun(run),
  );

  function renderRun(run: RunState): void {
    if (ticker !== undefined) {
      clearInterval(ticker);
      ticker = undefined;
    }
    clearChildren(body);
    meta.textContent = '';

    if (run.running) {
      setStatus('Running…', 'running');
      const elapsed = (): string => `${((performance.now() - run.startedAt) / 1000).toFixed(1)} s`;
      meta.textContent = elapsed();
      ticker = setInterval(() => (meta.textContent = elapsed()), 100);
      body.append(h('div', { class: 'output-hint', text: run.path ? `Running ${basename(run.path)}…` : 'Running…' }));
      return;
    }
    if (run.needsLanguage) {
      setStatus('Choose a language', 'warn');
      body.append(
        h('div', {
          class: 'output-message warn',
          text: "milli can't tell which language this file is. Pick one in the language dropdown, then run again.",
        }),
      );
      return;
    }
    if (!run.result) {
      setStatus('', 'muted');
      body.append(h('div', { class: 'output-hint', text: 'Run the file to see its output here.' }));
      return;
    }
    renderResult(run.result);
  }

  function setStatus(text: string, tone: string): void {
    statusLabel.textContent = text;
    statusLabel.className = `run-status ${tone}`;
  }

  function renderResult(r: RunResult): void {
    const status = STATUS_LABELS[r.status] ?? { label: r.status, tone: 'error' as const };
    setStatus(status.label, status.tone);

    const parts: string[] = [];
    if (r.compileTimeMs !== null) parts.push(`compiled ${formatMs(r.compileTimeMs)}`);
    if (r.runTimeMs !== null) parts.push(`ran ${formatMs(r.runTimeMs)}`);
    if (r.exitCode !== null) parts.push(`exit code ${r.exitCode}`);
    meta.textContent = parts.join(' · ');

    // The truncation notice below already explains an output-limit stop.
    if (r.message && !r.truncated) {
      body.append(h('div', { class: `output-message ${status.tone}`, text: r.message }));
    }
    if (r.compileOutput) {
      body.append(outputBlock('Compiler output', r.compileOutput, r.status === 'compile_error' ? 'error' : 'warn'));
    }
    if (r.truncated) {
      const limit = store.get().settings.limits.outputLimitMB;
      body.append(
        h('div', {
          class: 'output-message warn',
          text: `Output truncated: the ${limit} MB output limit was reached and the program was stopped.`,
        }),
      );
    }
    if (r.stdout) body.append(outputBlock(r.stderr ? 'stdout' : null, r.stdout, 'plain'));
    if (r.stderr) body.append(outputBlock('stderr', r.stderr, 'error'));
    if (!r.stdout && !r.stderr && (r.status === 'success' || r.status === 'runtime_error')) {
      body.append(h('div', { class: 'output-hint', text: 'The program produced no output.' }));
    }
  }
}

/** One labelled <pre> block; text is set via textContent (no per-line DOM). */
function outputBlock(label: string | null, text: string, tone: 'plain' | 'error' | 'warn'): HTMLElement {
  const pre = h('pre', { class: `output-pre ${tone}` });
  pre.textContent = text;
  return h('div', { class: 'output-block' }, [label ? h('div', { class: 'output-label', text: label }) : null, pre]);
}

function formatMs(ms: number): string {
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(2)} s`;
}
