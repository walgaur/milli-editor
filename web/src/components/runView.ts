// What the active file's program printed, as the Console and Output show it. Every file keeps
// its own output for each of them; switching files redraws it from that file's buffer.
// Streamed output is appended once per screen frame (plain text nodes); run-state changes only
// touch the chrome.
import type { RunResult, RunStatus } from '../api/types';
import { type AppState, idleRun, type RunState, runOf, showToast, store } from '../state/appState';
import { bindingFor, formatCombo } from '../state/keybindings';
import { sendEOF, sendInput } from '../state/run';
import { type OutputChunk, type OutputPanel, onConsole, outputOf } from '../state/runOutput';
import { copyText } from '../state/workspace';
import { clearChildren, h } from '../util/dom';
import { formatMs, formatPeak } from '../util/format';
import { icon } from '../util/icons';
import { basename } from '../util/paths';
import { perFrame } from '../util/perFrame';

export type Tone = 'ok' | 'error' | 'warn' | 'muted' | 'running';

const STATUS_LABELS: Record<RunStatus, { label: string; tone: Tone }> = {
  success: { label: 'Success', tone: 'ok' },
  compile_error: { label: 'Compilation error', tone: 'error' },
  runtime_error: { label: 'Runtime error', tone: 'error' },
  stopped: { label: 'Stopped', tone: 'muted' },
  memory_limit_exceeded: { label: 'Memory limit exceeded', tone: 'error' },
  time_limit_exceeded: { label: 'Time limit exceeded', tone: 'error' },
  output_limit_exceeded: { label: 'Output limit exceeded', tone: 'warn' },
  toolchain_missing: { label: 'Not found', tone: 'warn' },
  invalid_request: { label: 'Cannot run', tone: 'warn' },
  internal_error: { label: 'Error', tone: 'error' },
};

/** Label and tone of a run status. */
export function statusLabel(status: RunStatus): { label: string; tone: Tone } {
  return STATUS_LABELS[status] ?? { label: status, tone: 'error' };
}

/** Status label and tone for a run state ("" when idle). */
export function runStatus(run: RunState): { text: string; tone: Tone } {
  if (run.running) return { text: run.phase === 'compiling' ? 'Compiling…' : 'Running…', tone: 'running' };
  if (run.needsLanguage) return { text: 'Choose a language', tone: 'warn' };
  if (!run.result) return { text: '', tone: 'muted' };
  const s = STATUS_LABELS[run.result.status] ?? { label: run.result.status, tone: 'error' as const };
  return { text: s.label, tone: s.tone };
}

export interface RunView {
  /** Scrollable output area. */
  body: HTMLElement;
  /** Status label and timing for the panel's heading. */
  status: HTMLElement;
  meta: HTMLElement;
  /** The program's output as shown (stdout and stderr together), for Copy. */
  outputText(): string;
  /** Puts the keyboard in the line for input, or in the output. */
  focus(): void;
}

/** The output header's Copy button: copies what `text` gives (the output as shown). */
export function copyOutputButton(text: () => string): HTMLButtonElement {
  const button = h(
    'button',
    {
      class: 'icon-btn output-copy',
      title: 'Copy the output',
      attrs: { type: 'button', 'aria-label': 'Copy the output' },
      on: {
        click: () => {
          const t = text();
          if (t) void copyText(t, 'Output');
          else showToast('Nothing to copy yet: run the file first.', 'info');
        },
      },
    },
    [icon('copy')],
  );
  return button;
}

export function createRunView(panel: OutputPanel): RunView {
  const status = h('span', { class: 'run-status' });
  const meta = h('span', { class: 'run-meta' });
  const body = h('div', { class: `output-body ${panel === 'console' ? 'console-body' : ''}`, attrs: { tabindex: '-1' } });

  const messages = h('div', { class: 'output-messages' });
  const compilePre = h('pre', { class: 'output-pre warn' });
  const compileBlock = h('div', { class: 'output-block' }, [h('div', { class: 'output-label', text: 'Compiler output' }), compilePre]);
  const consolePre = h('pre', { class: 'output-pre console' });
  const inputField = h('input', {
    class: 'console-input',
    attrs: {
      type: 'text',
      spellcheck: 'false',
      autocomplete: 'off',
      placeholder: 'Type input, Enter to send · Ctrl+D ends input',
      'aria-label': 'Input for the running program',
    },
  });
  const eofButton = h('button', {
    class: 'btn btn-small console-eof',
    text: 'EOF',
    title: 'End of input (Ctrl+D): close the program’s stdin',
    attrs: { type: 'button' },
    on: { click: () => endInput() },
  });
  const inputRow = h('div', { class: 'console-input-row' }, [inputField, eofButton]);
  const hint = h('div', { class: 'output-hint' });
  // Ended without printing anything: a hatched strip (words there would read as output).
  const noOutput = h('div', { class: 'case-box-empty output-none', attrs: { 'aria-label': 'No output' } });
  // The console before anything ran: what it is, and how to start.
  const idle = h('div', { class: 'panel-empty console-idle' });
  if (panel === 'console') {
    const run = formatCombo(bindingFor('run'));
    idle.append(
      h('div', { class: 'panel-empty-icon' }, [icon('prompt', 30)]),
      h('strong', { text: 'Console' }),
      ...(run ? [h('span', { class: 'panel-empty-hint' }, [h('kbd', { text: run }), ' run'])] : []),
    );
  }
  body.append(messages, compileBlock, consolePre, inputRow, noOutput, hint, idle);
  noOutput.hidden = true;
  compileBlock.hidden = true;
  consolePre.hidden = true;
  inputRow.hidden = true;
  let consoleEmpty = true;
  setIdle(true);

  /** Before anything ran: the console's empty state (Output stays blank). */
  function setIdle(on: boolean): void {
    idle.hidden = !on || panel !== 'console';
    body.classList.toggle('idle', on && panel === 'console');
  }

  function endInput(): void {
    const path = store.get().activePath;
    if (path !== null) sendEOF(path, inputField.value);
    inputField.value = '';
  }

  inputField.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      const path = store.get().activePath;
      if (path !== null) sendInput(path, `${inputField.value}\n`);
      inputField.value = '';
    } else if ((e.ctrlKey || e.metaKey) && (e.key === 'd' || e.key === 'D')) {
      e.preventDefault();
      endInput();
    }
  });

  // Several lines pasted: a one-line field would join them. The whole lines are sent, as if
  // typed; what comes after the last line break stays in the field.
  inputField.addEventListener('paste', (e) => {
    const pasted = (e.clipboardData?.getData('text/plain') ?? '').replace(/\r\n?/g, '\n');
    const path = store.get().activePath;
    if (path === null || !pasted.includes('\n')) return;
    e.preventDefault();
    const { value, selectionStart, selectionEnd } = inputField;
    const after = value.slice(selectionEnd ?? value.length);
    const text = value.slice(0, selectionStart ?? value.length) + pasted + after;
    const end = text.lastIndexOf('\n') + 1;
    sendInput(path, text.slice(0, end));
    inputField.value = text.slice(end);
    const caret = inputField.value.length - after.length;
    inputField.setSelectionRange(caret, caret);
  });

  // A program that starts takes the keyboard, and gives it back when it ends. Not from
  // someone who typed on after pressing Run (while it compiled): that would go to the program.
  let typedAt = 0;
  let focusBefore: HTMLElement | null = null;
  if (panel === 'console') {
    document.addEventListener(
      'keydown',
      (e) => {
        const typing = e.key.length === 1 || e.key === 'Enter' || e.key === 'Backspace' || e.key === 'Delete' || e.key === 'Tab';
        if (typing && !e.ctrlKey && !e.metaKey && !e.altKey) typedAt = performance.now();
      },
      true,
    );
  }

  function showInput(run: RunState, on: boolean): void {
    if (on !== inputRow.hidden) return; // as it is already
    const hadFocus = inputRow.contains(document.activeElement);
    inputRow.hidden = !on;
    if (on) {
      focusBefore = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      if (typedAt <= run.startedAt) inputField.focus({ preventScroll: true });
    } else if (hadFocus && inputField.value === '') {
      // (Half a line typed: more may be coming, which mustn't land in the code.)
      focusBefore?.focus({ preventScroll: true });
    }
  }

  // Like a terminal: clicking anywhere in the console types into the program (unless the
  // user is selecting text to copy).
  body.addEventListener('mouseup', () => {
    if (!inputRow.hidden && !window.getSelection()?.toString()) inputField.focus({ preventScroll: true });
  });

  function clearOutput(): void {
    output.clear();
    compilePre.textContent = '';
    consolePre.textContent = '';
    compileBlock.hidden = true;
    consoleEmpty = true;
  }

  function append(chunk: OutputChunk): void {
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
  }

  // Measuring and scrolling lay out all the output so far: once per frame, not per chunk (a
  // program switching between stdout and stderr sends one for every switch).
  const output = perFrame<OutputChunk>((chunks) => {
    const stick = isScrolledToBottom(body);
    for (const c of chunks) append(c);
    hint.hidden = true;
    if (stick) body.scrollTop = body.scrollHeight;
  });

  onConsole((chunk) => {
    if (chunk.panel !== panel || chunk.path !== store.get().activePath) return; // buffered for later
    if (chunk.kind === 'reset') clearOutput();
    else if (chunk.kind === 'ended') render(chunk.run);
    else output.push(chunk);
  });

  /** What's shown for the active file: the last run here once it ended, else the one that fills this. */
  function shown(s: AppState): RunState {
    const run = runOf(s.activePath, s);
    if (s.activePath === null) return run;
    return outputOf(s.activePath, panel).last ?? (run.fills[panel] ? run : idleRun(s.activePath));
  }

  // Elapsed-time ticker while the shown run is going (declared before the first render below).
  let ticker: ReturnType<typeof setInterval> | undefined;
  let tickingFor = -1;

  // Another file became active: redraw its output.
  store.select(
    (s) => s.activePath,
    (path) => {
      clearOutput();
      if (path !== null) for (const c of outputOf(path, panel).chunks) append(c);
      render(shown(store.get()));
      body.scrollTop = body.scrollHeight;
    },
  );

  store.select(
    (s) => s.runs[s.activePath ?? ''],
    () => render(shown(store.get())),
  );

  function render(run: RunState): void {
    output.flush(); // what's shown below depends on it (whether anything was printed)
    clearChildren(messages);
    meta.textContent = '';
    noOutput.hidden = true;
    setIdle(false);
    if (!run.running && ticker !== undefined) {
      clearInterval(ticker);
      ticker = undefined;
      tickingFor = -1;
    }
    const s = runStatus(run);
    status.textContent = s.text;
    status.className = `run-status ${s.tone}`;

    const acceptsInput = run.running && run.interactive && run.stdinOpen && run.phase === 'running';
    showInput(run, acceptsInput);
    consolePre.hidden = consoleEmpty && !acceptsInput;

    if (run.running) {
      const elapsed = (): string => `${((performance.now() - run.startedAt) / 1000).toFixed(1)} s`;
      meta.textContent = elapsed();
      if (tickingFor !== run.startedAt) {
        clearInterval(ticker);
        tickingFor = run.startedAt;
        ticker = setInterval(() => (meta.textContent = elapsed()), 100);
      }
      setHint(consoleEmpty && compileBlock.hidden && !acceptsInput ? (run.path ? `Running ${basename(run.path)}…` : 'Running…') : '');
      return;
    }
    if (run.needsLanguage) {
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
      setHint('');
      setIdle(consoleEmpty && compileBlock.hidden === true);
      return;
    }
    renderResult(run.result, s.tone);
  }

  function setHint(text: string): void {
    hint.textContent = text;
    hint.hidden = text === '';
  }

  /** Final timings and notices; the output itself is already in the console. */
  function renderResult(r: RunResult, tone: Tone): void {
    // Short in the header (time, memory, a failing exit code); everything in its tooltip.
    const peak = formatPeak(r);
    const short: string[] = [];
    if (r.runTimeMs !== null) short.push(formatMs(r.runTimeMs));
    if (peak) short.push(peak);
    if (r.exitCode !== null && r.exitCode !== 0) short.push(`exit ${r.exitCode}`);
    meta.textContent = short.join(' · ');
    const full: string[] = [];
    if (r.compileTimeMs !== null) full.push(`compiled in ${formatMs(r.compileTimeMs)}`);
    else if (r.buildReused) full.push("same build as before (this file didn't change)");
    if (r.runTimeMs !== null) full.push(`ran in ${formatMs(r.runTimeMs)}`);
    if (peak) full.push(`peak memory ${peak}`);
    if (r.exitCode !== null) full.push(`exit code ${r.exitCode}`);
    meta.title = full.length ? `${full.join(', ')[0].toUpperCase()}${full.join(', ').slice(1)}.` : '';

    // The truncation notice already explains an output-limit stop.
    if (r.message && !r.truncated) {
      messages.append(h('div', { class: `output-message ${tone}`, text: r.message }));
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
    // The console has every chunk of output: empty there means none at all.
    const ended = r.status === 'success' || r.status === 'runtime_error';
    noOutput.hidden = !(ended && consoleEmpty);
    setHint('');
  }

  function outputText(): string {
    output.flush();
    return consolePre.textContent ?? '';
  }

  const focus = (): void => (inputRow.hidden ? body : inputField).focus({ preventScroll: true });

  return { body, status, meta, outputText, focus };
}

function isScrolledToBottom(el: HTMLElement): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight < 24;
}
