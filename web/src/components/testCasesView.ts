// I/O tab in test case mode: one scrolling row of case tabs (green once a case passed, red
// once it failed), then the selected case as one framed card: its note on top, its input and
// expected output side by side (stacked when narrow) below it (top section), and its
// output, compared with the expected output (bottom section). The panel layout (section
// sizes, folding) is the same as plain STDIN/STDOUT; iopanel swaps the contents.
import type { RunResult, TestCase } from '../api/types';
import { MAX_TEST_CASE_BYTES, MAX_TEST_CASES } from '../api/types';
import { activeTab, DEFAULT_LAYOUT, runOf, store } from '../state/appState';
import { resizeLayout } from '../state/layout';
import { runOneCase } from '../state/run';
import { openFile } from '../state/tabs';
import {
  addCase,
  type CaseOutcome,
  caseTooLarge,
  deleteCase,
  ensureCases,
  type FileCases,
  fileCases,
  keepMyCases,
  type OutputSegment,
  onCasesChange,
  reloadCases,
  selectCase,
  updateCase,
  useSavedCases,
} from '../state/testcases';
import { type Comparison, compareOutput, normalizedLines } from '../util/compare';
import { h } from '../util/dom';
import { formatMs, formatPeak } from '../util/format';
import { icon } from '../util/icons';
import { clamp, makeResizable } from '../util/resize';
import { type MenuEntry, showMenu } from './menu';
import { statusLabel, type Tone } from './runView';

/** Output longer than this many lines is shown as plain text (the summary still says where it differs). */
const MAX_LINES_VIEW = 5000;

/** The input's width next to the expected output can be dragged between these (percent). */
const MIN_CASE_SPLIT = 20;
const MAX_CASE_SPLIT = 80;

export interface CasesView {
  /** Case tabs and the pass summary (above the input section). */
  bar: HTMLElement;
  /** Run and ⋯ for the input section header. */
  inputActions: HTMLElement;
  /** The input section's title: the selected case ("Case 3"). */
  title(): string;
  /** The selected case's output as shown (stdout and stderr together), for Copy. */
  outputText(): string;
  /** The selected case's input (input section body). */
  input: HTMLElement;
  /** Output section header parts and body. */
  status: HTMLElement;
  meta: HTMLElement;
  body: HTMLElement;
  /** Call when test case mode is switched on or the panel becomes visible. */
  refresh(): void;
}

export type VerdictKind = 'none' | 'queued' | 'running' | 'pass' | 'fail' | 'error' | 'ran' | 'stopped';

export interface Verdict {
  kind: VerdictKind;
  label: string;
  tone: Tone;
  cmp: Comparison | null;
}

const comparisons = new WeakMap<CaseOutcome, { expected: string; cmp: Comparison }>();

/** A case's verdict from its last run (judged against the case as it was then). */
function verdictOf(o: CaseOutcome | undefined): Verdict {
  if (!o) return { kind: 'none', label: 'Not run', tone: 'muted', cmp: null };
  if (o.state === 'queued') return { kind: 'queued', label: 'Waiting…', tone: 'muted', cmp: null };
  if (o.state === 'running') return { kind: 'running', label: 'Running…', tone: 'running', cmp: null };
  const r = o.result;
  if (!r) return { kind: 'none', label: 'Not run', tone: 'muted', cmp: null };
  if (r.status === 'stopped') return { kind: 'stopped', label: 'Stopped', tone: 'muted', cmp: null };
  if (r.status !== 'success') {
    const s = statusLabel(r.status);
    return { kind: 'error', label: s.label, tone: s.tone === 'ok' ? 'error' : s.tone, cmp: null };
  }
  // Judged against the expected output the case had when it ran, not what's typed since.
  const expected = o.ranWith.expected;
  if (normalizedLines(expected).length === 0) return { kind: 'ran', label: 'Success', tone: 'ok', cmp: null };
  let memo = comparisons.get(o);
  if (!memo) {
    memo = { expected, cmp: compareOutput(o.stdout, expected) };
    comparisons.set(o, memo);
  }
  return memo.cmp.pass
    ? { kind: 'pass', label: 'Passed', tone: 'ok', cmp: memo.cmp }
    : { kind: 'fail', label: 'Wrong answer', tone: 'error', cmp: memo.cmp };
}

/** While a case runs or waits its turn, a small spinner after its name; its result colours the tab. */
function caseMark(kind: VerdictKind): HTMLElement | null {
  return kind === 'running'
    ? h('span', { class: 'case-mark', attrs: { 'aria-hidden': 'true' } }, [h('span', { class: 'runs-spinner' })])
    : null;
}

/** `onTitle` is called when the input section's title (the selected case) changes. */
export function createCasesView(onTitle: () => void): CasesView {
  // --- Case tabs ---
  // One row of tabs that scrolls sideways (never wraps); + stays in reach after it.
  const tabs = h('div', { class: 'case-tabs', attrs: { role: 'tablist', 'aria-label': 'Test cases' } });
  tabs.addEventListener(
    'wheel',
    (e) => {
      // A mouse wheel scrolls the row sideways.
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && tabs.scrollWidth > tabs.clientWidth) {
        tabs.scrollLeft += e.deltaY;
        e.preventDefault();
      }
    },
    { passive: false },
  );
  tabs.addEventListener('scroll', () => fadeEdges());
  const addBtn = h(
    'button',
    {
      class: 'case-add',
      title: 'Add a test case',
      attrs: { type: 'button', 'aria-label': 'Add a test case' },
      on: { click: () => path && addCase(path) },
    },
    [icon('plus', 13)],
  );
  const summary = h('span', { class: 'case-summary' });
  const bar = h('div', { class: 'case-bar' }, [tabs, addBtn, summary]);
  /** Marks the row's ends that have more tabs out of sight (room for its scrollbar). */
  function fadeEdges(): void {
    tabs.classList.toggle('more-left', tabs.scrollLeft > 1);
    tabs.classList.toggle('more-right', tabs.scrollLeft + tabs.clientWidth < tabs.scrollWidth - 1);
  }
  new ResizeObserver(fadeEdges).observe(tabs);

  // --- Input ---
  const runBtn = h(
    'button',
    {
      class: 'btn btn-small case-run',
      title: 'Run only this case (Run all: Ctrl+Enter)',
      attrs: { type: 'button' },
      on: { click: () => selected() && void runOneCase(selected()!.id) },
    },
    [icon('play', 11), h('span', { text: 'Run' })],
  );
  const moreBtn = h(
    'button',
    {
      class: 'icon-btn case-more',
      title: 'More',
      attrs: { type: 'button', 'aria-label': 'Case actions', 'aria-haspopup': 'menu' },
      on: {
        click: () => {
          const c = selected();
          const r = moreBtn.getBoundingClientRect();
          if (c) showMenu(caseMenu(c.id), r.left, r.bottom + 2);
        },
      },
    },
    [icon('more', 14)],
  );
  const inputActions = h('div', { class: 'case-actions' }, [runBtn, moreBtn]);
  const inputBox = h('textarea', {
    class: 'stdin-input case-input',
    attrs: { placeholder: 'Input for this case', spellcheck: 'false', 'aria-label': 'Test case input' },
  });
  const expectedBox = h('textarea', {
    class: 'stdin-input case-expected',
    attrs: {
      placeholder: 'Optional: checks the output',
      spellcheck: 'false',
      'aria-label': 'Expected output',
    },
  });
  // After a wrong answer: the expected output with the differences marked; click to edit.
  const expectedView = h('div', { class: 'case-expected-view', title: 'Click to edit the expected output', attrs: { tabindex: '0' } });
  const inputNote = h('div', { class: 'case-note' });
  // What the case checks: the card's top pane, one line when empty, growing with the text.
  const noteBox = h('textarea', {
    class: 'case-note-input',
    attrs: { placeholder: 'What does this case check?', rows: '1', spellcheck: 'true', 'aria-label': 'Note: what this case checks' },
  });
  const notePane = h('label', { class: 'case-pane case-note-pane' }, [h('span', { class: 'case-col-label', text: 'Note' }), noteBox]);
  // The saved cases changed on disk, or can't be read: what to do.
  const notice = h('div', { class: 'notice-bar case-notice', attrs: { role: 'status' } });
  notice.hidden = true;
  // Drag the line between Input and Expected output to share the width differently; a
  // double-click shares it equally again.
  const splitHandle = h('div', {
    class: 'resize-handle resize-x case-split',
    title: 'Drag to resize · double-click to share equally',
    attrs: { 'aria-hidden': 'true' },
  });
  const io = h('div', { class: 'case-io' }, [
    h('div', { class: 'case-col' }, [h('div', { class: 'case-col-label', text: 'Input' }), inputBox]),
    splitHandle,
    h('div', { class: 'case-col expected' }, [h('div', { class: 'case-col-label', text: 'Expected output' }), expectedView, expectedBox]),
  ]);
  const card = h('div', { class: 'case-card' }, [notePane, io]);
  const input = h('div', { class: 'case-input-wrap' }, [notice, card, inputNote]);
  const applySplit = (): void => io.style.setProperty('--case-split', `${store.get().layout.caseSplit}%`);
  applySplit();
  store.select((s) => s.layout.caseSplit, applySplit);
  let startSplit = 0;
  makeResizable(splitHandle, {
    axis: 'x',
    onStart: () => (startSplit = store.get().layout.caseSplit),
    onDrag: (delta) => {
      const width = io.clientWidth;
      if (width > 0) resizeLayout({ caseSplit: Math.round(clamp(startSplit + (delta / width) * 100, MIN_CASE_SPLIT, MAX_CASE_SPLIT)) });
    },
  });
  splitHandle.addEventListener('dblclick', () => resizeLayout({ caseSplit: DEFAULT_LAYOUT.caseSplit }));

  // --- Output ---
  const status = h('span', { class: 'run-status' });
  const meta = h('span', { class: 'run-meta' });
  const messages = h('div', { class: 'output-messages' });
  const compilePre = h('pre', { class: 'output-pre warn' });
  const compileBlock = h('div', { class: 'output-block' }, [h('div', { class: 'output-label', text: 'Compiler output' }), compilePre]);
  const diffSummary = h('div', { class: 'case-diff-summary', attrs: { role: 'status' } });
  const outputArea = h('div', { class: 'case-output' });
  const hint = h('div', { class: 'output-hint' });

  const body = h('div', { class: 'output-body cases-body' }, [messages, compileBlock, diffSummary, outputArea, hint]);

  let path: string | null = null;
  let editingExpected = false;
  let outputKey = '';
  /** The pre receiving live output of the selected case while it runs. */
  let livePre: HTMLElement | null = null;

  function entry(): FileCases | undefined {
    return path ? fileCases(path) : undefined;
  }
  function selected(): TestCase | undefined {
    const e = entry();
    return e?.status === 'ready' ? e.cases.find((c) => c.id === e.selected) : undefined;
  }

  function caseMenu(id: string): MenuEntry[] {
    const e = entry();
    const p = path;
    if (!e || !p) return [];
    const running = runOf(path).running;
    const items: MenuEntry[] = [];
    if (!running) items.push({ label: 'Run This Case', run: () => void runOneCase(id) });
    items.push({ label: 'Duplicate', run: () => addCase(p, id) });
    if (e.cases.length < MAX_TEST_CASES) items.push({ label: 'New Case', run: () => addCase(p) });
    items.push(null, {
      label: e.cases.length === 1 ? 'Clear Case' : 'Delete Case',
      danger: true,
      run: () => deleteCase(p, id),
    });
    // Where the cases are kept: the folder's .milli/tests (open it), or Milli's data folder.
    const file = e.file;
    items.push(
      null,
      file ? { heading: `Saved in ${file}` } : { heading: 'Saved by Milli, with the temporary files' },
      ...(file ? [{ label: 'Open Test Case File', hint: 'Edit or review it like any file', run: () => void openFile(file) }] : []),
    );
    return items;
  }

  // --- Rendering ---

  function refresh(): void {
    const tab = activeTab();
    const next = tab && tab.status === 'ready' ? tab.path : null;
    if (next !== path) {
      path = next;
      editingExpected = false;
      outputKey = '';
    }
    if (path && store.get().layout.testCases && !fileCases(path)) void ensureCases(path);
    renderAll();
  }

  function renderAll(): void {
    renderBar();
    renderNotice();
    syncInput();
    renderOutput(false);
  }

  let noticeKey = '';
  function renderNotice(): void {
    const e = entry();
    const p = path;
    const kind = e?.status === 'unreadable' ? 'unreadable' : (e?.notice ?? '');
    const key = `${p}|${kind}|${e?.status}|${e?.problem?.message ?? ''}`;
    if (key === noticeKey) return;
    noticeKey = key;
    notice.replaceChildren();
    notice.hidden = !e || !p || kind === '';
    if (!e || !p || kind === '') return;
    const button = (label: string, action: () => void, primary = false): HTMLButtonElement =>
      h('button', {
        class: `btn btn-small${primary ? ' btn-primary' : ''}`,
        text: label,
        attrs: { type: 'button' },
        on: { click: action },
      });
    const file = e.problem?.file ?? '';
    const openIt = file ? [button('Open It', () => void openFile(file))] : [];
    let message: string;
    let actions: HTMLButtonElement[];
    if (e.status === 'unreadable') {
      message = `${e.problem?.message ?? "These test cases can't be read"}. Fix it, then try again.`;
      actions = [...openIt, button('Try Again', () => void reloadCases(p, true), true)];
    } else if (e.notice === 'changed') {
      message = "These test cases changed on disk (a git pull, or an edit outside Milli). Your edits aren't saved yet.";
      actions = [button('Keep Mine', () => void keepMyCases(p), true), button('Load from Disk', () => useSavedCases(p))];
    } else {
      message = `${e.problem?.message ?? "These test cases can't be read"}. Your edits aren't saved until it's fixed.`;
      actions = [...openIt, button('Keep Mine', () => void keepMyCases(p), true), button('Load from Disk', () => useSavedCases(p))];
    }
    notice.append(icon('warning', 14), h('span', { class: 'notice-text', text: message }), h('div', { class: 'notice-actions' }, actions));
  }

  let barKey = '';
  let scrolledTo = '';
  function renderBar(): void {
    const e = entry();
    // Rebuild only when something shown changed (keeps hover and open menus intact).
    const key =
      e?.status === 'ready'
        ? [
            path,
            e.selected,
            summaryText(e),
            summaryTone(e),
            ...e.cases.map(
              (c) =>
                `${c.id}:${c.note ?? ''}:${verdictOf(e.outcomes.get(c.id)).kind}:${e.outcomes.get(c.id)?.result?.runTimeMs ?? ''}:${e.outcomes.get(c.id)?.result?.peakMemoryBytes ?? ''}`,
            ),
          ].join('|')
        : `${path}|${e?.status}`;
    if (key === barKey) return;
    barKey = key;
    tabs.replaceChildren();
    addBtn.disabled = e?.status !== 'ready' || e.cases.length >= MAX_TEST_CASES;
    addBtn.title = e && e.cases.length >= MAX_TEST_CASES ? `At most ${MAX_TEST_CASES} cases per file` : 'Add a test case';
    summary.textContent = '';
    summary.title = '';
    if (e?.status !== 'ready') return;
    e.cases.forEach((c, i) => {
      const v = verdictOf(e.outcomes.get(c.id));
      const active = c.id === e.selected;
      const result = e.outcomes.get(c.id)?.result;
      const time = result?.runTimeMs;
      const peak = result ? formatPeak(result) : null;
      const tab = h(
        'button',
        {
          class: `case-tab${active ? ' active' : ''}`,
          title: `Case ${i + 1}: ${v.label}${time != null ? ` · ${formatMs(time)}` : ''}${peak ? ` · ${peak}` : ''}${c.note ? `\n${c.note}` : ''}`,
          dataset: { verdict: v.kind },
          attrs: { type: 'button', role: 'tab', 'aria-selected': String(active) },
          on: {
            click: () => path && selectCase(path, c.id),
            contextmenu: (ev) => {
              ev.preventDefault();
              if (path) selectCase(path, c.id);
              showMenu(caseMenu(c.id), ev.clientX, ev.clientY);
            },
          },
        },
        [h('span', { text: `Case ${i + 1}` }), caseMark(v.kind)],
      );
      tabs.append(tab);
      if (active && scrolledTo !== `${path}|${c.id}`) {
        scrolledTo = `${path}|${c.id}`;
        // Scroll only the tab row (scrollIntoView could scroll other containers too).
        queueMicrotask(() => {
          const left = tab.offsetLeft - tabs.offsetLeft;
          if (left < tabs.scrollLeft) tabs.scrollLeft = left - 12;
          else if (left + tab.offsetWidth > tabs.scrollLeft + tabs.clientWidth)
            tabs.scrollLeft = left + tab.offsetWidth - tabs.clientWidth + 12;
        });
      }
    });
    summary.textContent = summaryText(e);
    summary.title = summaryDetail(e);
    summary.className = `case-summary ${summaryTone(e)}`;
    queueMicrotask(fadeEdges);
    onTitle();
  }

  function summaryText(e: FileCases): string {
    const run = runOf(path);
    if (run.running && run.cases) {
      const all = e.cases.filter((c) => e.outcomes.has(c.id));
      const at = all.findIndex((c) => e.outcomes.get(c.id)?.state === 'running');
      if (run.phase === 'compiling' || at < 0) return run.phase === 'compiling' ? 'Compiling…' : 'Running…';
      return `Running ${at + 1} of ${all.length}…`;
    }
    if (e.compile?.failure) return statusLabel(e.compile.failure.status).label;
    let checked = 0;
    let passed = 0;
    let maxMs = -1;
    for (const c of e.cases) {
      const o = e.outcomes.get(c.id);
      const v = verdictOf(o);
      if (v.kind === 'pass' || v.kind === 'fail' || v.kind === 'error') checked++;
      if (v.kind === 'pass') passed++;
      if (o?.result?.runTimeMs != null) maxMs = Math.max(maxMs, o.result.runTimeMs);
    }
    const parts: string[] = [];
    if (checked > 0) parts.push(`${passed}/${checked} passed`);
    const notRun = e.cases.filter((c) => verdictOf(e.outcomes.get(c.id)).kind === 'none').length;
    if (notRun > 0 && (checked > 0 || maxMs >= 0)) parts.push(`${notRun} not run`);
    if (checked === 0 && maxMs >= 0) parts.push(formatMs(maxMs)); // ran, nothing to check: how long
    return parts.join(' · ');
  }

  /** The summary's tooltip: the slowest time and the most memory of the last results. */
  function summaryDetail(e: FileCases): string {
    let slowest: RunResult | null = null;
    let biggest: RunResult | null = null;
    for (const c of e.cases) {
      const r = e.outcomes.get(c.id)?.result;
      if (r?.runTimeMs != null && (slowest?.runTimeMs == null || r.runTimeMs > slowest.runTimeMs)) slowest = r;
      if (r?.peakMemoryBytes != null && (biggest?.peakMemoryBytes == null || r.peakMemoryBytes > biggest.peakMemoryBytes)) biggest = r;
    }
    const parts: string[] = [];
    if (slowest?.runTimeMs != null) parts.push(`Slowest: ${formatMs(slowest.runTimeMs)}`);
    const peak = biggest ? formatPeak(biggest) : null;
    if (peak) parts.push(`Most memory: ${peak}`);
    return parts.join(' · ');
  }

  function summaryTone(e: FileCases): string {
    if (e.compile?.failure) return 'error';
    const vs = e.cases.map((c) => verdictOf(e.outcomes.get(c.id)).kind);
    if (vs.some((k) => k === 'fail' || k === 'error')) return 'error';
    if (vs.some((k) => k === 'pass')) return 'ok';
    return '';
  }

  function syncInput(): void {
    const c = selected();
    inputBox.disabled = !c;
    runBtn.disabled = !c || runOf(path).running;
    moreBtn.disabled = !c;
    inputBox.placeholder = c
      ? 'Input for this case'
      : entry()?.status === 'unreadable'
        ? 'These test cases can’t be read'
        : path
          ? 'Loading test cases…'
          : 'Open a file to add test cases';
    if (!c) {
      inputBox.value = '';
      inputBox.dataset.case = '';
    } else if (inputBox.dataset.case !== c.id || (document.activeElement !== inputBox && inputBox.value !== c.input)) {
      inputBox.value = c.input;
      inputBox.dataset.case = c.id;
    }
    noteBox.disabled = !c;
    noteBox.hidden = !c;
    if (!c) {
      noteBox.value = '';
      noteBox.dataset.case = '';
    } else if (noteBox.dataset.case !== c.id || (document.activeElement !== noteBox && noteBox.value !== (c.note ?? ''))) {
      noteBox.value = c.note ?? '';
      noteBox.dataset.case = c.id;
    }
    fitNote();
    const big = !!(c && path && caseTooLarge(path, c.id));
    inputNote.hidden = !big;
    inputNote.textContent = big
      ? `This case is over ${MAX_TEST_CASE_BYTES / 1024} KB (input and expected output together), so it isn't kept. Shorten it to keep it.`
      : '';
  }

  /** Re-renders the output section unless nothing it shows changed (`force` always does). */
  function renderOutput(force: boolean): void {
    const e = entry();
    const c = selected();
    const o = c ? e?.outcomes.get(c.id) : undefined;
    const run = runOf(path);
    // Edited since it ran: the result is the run's, judged against the case as it was then.
    const changedSince = !!c && o?.state === 'done' && (c.input !== o.ranWith.input || c.expected !== o.ranWith.expected);
    const key = [
      path,
      c?.id,
      o?.state,
      o?.result?.status,
      changedSince,
      editingExpected ? '' : c?.expected, // while it's typed the output isn't compared with it
      e?.compile ? `${!!e.compile.failure}` : '-',
      run.needsLanguage && run.cases,
      run.phase,
      editingExpected,
    ].join('|');
    if (!force && key === outputKey) {
      updateStatus(c, o);
      return;
    }
    outputKey = key;
    livePre = null;
    messages.replaceChildren();
    outputArea.replaceChildren();
    diffSummary.hidden = true;
    setHint('');

    // Compiler output belongs to the whole run, so every case shows it.
    compilePre.textContent = e?.compile?.output ?? '';
    compileBlock.hidden = !e?.compile?.output;

    updateStatus(c, o);
    if (!c || !e) {
      setHint(e?.status === 'unreadable' ? '' : path ? 'Loading test cases…' : 'Open a file to use test cases.');
      renderExpected(undefined, null);
      return;
    }
    if (run.needsLanguage && run.cases) {
      messages.append(
        h('div', {
          class: 'output-message warn',
          text: "milli can't tell which language this file is. Pick one in the language dropdown, then run again.",
        }),
      );
    }
    if (e.compile?.failure?.message) {
      messages.append(h('div', { class: `output-message ${statusLabel(e.compile.failure.status).tone}`, text: e.compile.failure.message }));
    }

    const v = verdictOf(o);
    if (!o) {
      if (!e.compile?.failure) setHint('Not run yet. ▶ Run runs this case; Ctrl+Enter runs them all.');
    } else if (o.state === 'queued') {
      setHint(run.phase === 'compiling' ? 'Compiling…' : 'Waiting for the cases before it…');
    } else {
      if (changedSince) {
        messages.append(
          h('div', {
            class: 'output-message warn case-changed',
            text: 'This case changed since it ran: run it again to update the result.',
          }),
        );
      }
      renderCaseOutput(o, v);
    }
    renderExpected(c, v);
  }

  function updateStatus(c: TestCase | undefined, o: CaseOutcome | undefined): void {
    const e = entry();
    if (!c || !e) {
      status.textContent = '';
      meta.textContent = '';
      return;
    }
    const v = verdictOf(o);
    if (!o && e.compile?.failure) {
      const s = statusLabel(e.compile.failure.status);
      status.textContent = s.label;
      status.className = `run-status ${s.tone}`;
      meta.textContent = '';
      return;
    }
    status.textContent = o ? (v.kind === 'fail' && v.cmp?.first ? `${v.label} · line ${v.cmp.first.line + 1}` : v.label) : '';
    status.className = `run-status ${v.tone}`;
    meta.textContent = metaText(o?.result ?? null);
  }

  function renderCaseOutput(o: CaseOutcome, v: Verdict): void {
    const r = o.result;
    if (r?.message && r.status !== 'stopped') {
      messages.append(h('div', { class: `output-message ${v.tone}`, text: r.message }));
    }
    if (v.kind === 'fail' && v.cmp) {
      diffSummary.hidden = false;
      diffSummary.textContent = v.cmp.summary + (v.cmp.differing > 1 ? ` ${v.cmp.differing} lines differ in all.` : '');
    }
    const stderr = o.segments
      .filter((s) => s.stream === 'stderr')
      .map((s) => s.data)
      .join('');
    if (v.cmp && !v.cmp.pass && lineCount(o.stdout) <= MAX_LINES_VIEW) {
      outputArea.append(linesView(o.stdout, v.cmp, 'actual'));
      if (stderr) {
        outputArea.append(
          h('div', { class: 'output-label case-stderr-label', text: 'stderr' }),
          h('pre', { class: 'output-pre console case-stderr', text: stderr }),
        );
      }
    } else {
      const pre = h('pre', { class: 'output-pre console' });
      for (const s of o.segments) appendSegment(pre, s);
      outputArea.append(pre);
      if (o.state === 'running') livePre = pre;
    }
    if (o.state === 'done' && o.segments.length === 0 && r && (r.status === 'success' || r.status === 'runtime_error')) {
      setHint('The program produced no output.');
    }
  }

  function renderExpected(c: TestCase | undefined, v: Verdict | null): void {
    expectedBox.disabled = !c;
    if (!c) {
      expectedView.hidden = true;
      expectedBox.hidden = false;
      expectedBox.value = '';
      expectedBox.dataset.case = '';
      return;
    }
    // A failed comparison is shown with the differences marked (while the expected output is
    // still what was run); clicking it edits.
    const o = path ? fileCases(path)?.outcomes.get(c.id) : undefined;
    const showDiff =
      !editingExpected && v?.kind === 'fail' && !!v.cmp && o?.ranWith.expected === c.expected && lineCount(c.expected) <= MAX_LINES_VIEW;
    expectedView.hidden = !showDiff;
    expectedBox.hidden = showDiff;
    if (showDiff && v?.cmp) {
      const lines = linesView(c.expected, v.cmp, 'expected');
      expectedView.replaceChildren(lines);
      queueMicrotask(() => scrollToFirst(expectedView, lines));
    }
    if (document.activeElement !== expectedBox || expectedBox.dataset.case !== c.id) {
      expectedBox.value = c.expected;
      expectedBox.dataset.case = c.id;
    }
  }

  function setHint(text: string): void {
    hint.textContent = text;
    hint.hidden = text === '';
  }

  /** The note grows with its text, up to a few lines (then it scrolls). */
  function fitNote(): void {
    noteBox.style.height = 'auto';
    const borders = noteBox.offsetHeight - noteBox.clientHeight;
    if (noteBox.scrollHeight > 0) noteBox.style.height = `${noteBox.scrollHeight + borders}px`;
  }

  // --- Events ---

  noteBox.addEventListener('input', () => {
    fitNote();
    const c = selected();
    if (c && path) updateCase(path, c.id, { note: noteBox.value });
  });
  inputBox.addEventListener('input', () => {
    const c = selected();
    if (c && path) updateCase(path, c.id, { input: inputBox.value });
  });
  expectedBox.addEventListener('input', () => {
    const c = selected();
    if (c && path) updateCase(path, c.id, { expected: expectedBox.value });
  });
  expectedBox.addEventListener('focus', () => (editingExpected = true));
  expectedBox.addEventListener('blur', () => {
    editingExpected = false;
    renderAll(); // show the (re-checked) comparison
  });
  const editExpected = (): void => {
    editingExpected = true;
    renderOutput(true);
    expectedBox.focus();
  };
  expectedView.addEventListener('click', () => {
    if (!window.getSelection()?.toString()) editExpected();
  });
  expectedView.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      editExpected();
    }
  });

  /** Comparing again after a pause in typing an expected output (the output can be long). */
  let recheck: ReturnType<typeof setTimeout> | undefined;
  onCasesChange((change) => {
    if (change.path !== path) return;
    if (change.kind === 'cases') {
      clearTimeout(recheck);
      renderNotice();
      if (document.activeElement === expectedBox) {
        recheck = setTimeout(() => {
          renderBar();
          renderOutput(false);
        }, 200);
        return;
      }
      renderBar();
      syncInput();
      renderOutput(false);
    } else if (change.kind === 'compile') {
      const stick = isScrolledToBottom(body);
      compilePre.append(change.data);
      compileBlock.hidden = false;
      if (stick) body.scrollTop = body.scrollHeight;
    } else if (change.id === selected()?.id && livePre) {
      const stick = isScrolledToBottom(body);
      appendSegment(livePre, change.segment);
      setHint('');
      if (stick) body.scrollTop = body.scrollHeight;
    }
  });
  store.select(
    (s) => s.activePath,
    () => {
      if (store.get().layout.testCases) refresh();
    },
  );
  store.select(
    (s) => s.tabs.find((t) => t.path === s.activePath)?.status,
    () => {
      if (store.get().layout.testCases) refresh();
    },
  );
  store.select(
    (s) => s.runs[s.activePath ?? ''],
    () => {
      if (!store.get().layout.testCases) return;
      renderBar();
      syncInput();
      renderOutput(false);
    },
  );

  /** "Case 3": the selected case, as the input section's title. */
  function title(): string {
    const e = entry();
    const i = e?.status === 'ready' ? e.cases.findIndex((c) => c.id === e.selected) : -1;
    return i >= 0 ? `Case ${i + 1}` : 'Case';
  }

  function outputText(): string {
    const c = selected();
    const o = c ? entry()?.outcomes.get(c.id) : undefined;
    return o ? o.segments.map((s) => s.data).join('') : '';
  }

  return { bar, inputActions, input, title, outputText, status, meta, body, refresh };
}

// ---------------------------------------------------------------- helpers

function appendSegment(pre: HTMLElement, s: OutputSegment): void {
  if (s.stream === 'stdout') {
    pre.append(s.data);
    return;
  }
  const last = pre.lastChild;
  if (last instanceof HTMLElement && last.className === 'console-stderr') last.append(s.data);
  else pre.append(h('span', { class: 'console-stderr', text: s.data }));
}

/** Text as numbered lines, with differing lines marked and the first difference underlined. */
function linesView(text: string, cmp: Comparison, side: 'actual' | 'expected'): HTMLElement {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  const shown = normalizedLines(text).length;
  const view = h('div', { class: `case-lines ${side}` });
  lines.forEach((line, i) => {
    const marked = cmp.marked.has(i);
    const content = h('span', { class: 'case-line-text' });
    const span = cmp.first?.line === i ? (side === 'actual' ? cmp.first.actual : cmp.first.expected) : null;
    if (span && span.end > span.start) {
      content.append(
        line.slice(0, span.start),
        h('span', { class: 'case-char-diff', text: line.slice(span.start, span.end) }),
        line.slice(span.end),
      );
    } else if (span) {
      // Same text up to here, but one line is longer: mark where the shorter one ends.
      content.append(line.slice(0, span.start), h('span', { class: 'case-char-gap' }), line.slice(span.start));
    } else {
      content.textContent = line;
    }
    view.append(
      h('div', { class: `case-line${marked ? ' diff' : ''}${cmp.first?.line === i ? ' first' : ''}` }, [
        h('span', { class: 'case-line-no', text: String(i + 1) }),
        content,
      ]),
    );
  });
  // Where one side has fewer lines than the other, say so at the first missing line.
  const first = cmp.first?.line;
  if (first !== undefined && first >= shown) {
    view.append(
      h('div', { class: 'case-line diff first missing' }, [
        h('span', { class: 'case-line-no', text: String(first + 1) }),
        h('span', { class: 'case-line-text', text: side === 'actual' ? 'output ends here' : 'expected output ends here' }),
      ]),
    );
  }
  if (side === 'actual') queueMicrotask(() => view.querySelector('.case-line.first')?.scrollIntoView({ block: 'nearest' }));
  return view;
}

function lineCount(text: string): number {
  let n = 1;
  for (let i = text.indexOf('\n'); i >= 0 && n <= MAX_LINES_VIEW; i = text.indexOf('\n', i + 1)) n++;
  return n;
}

/** Scrolls a container (only it) so the first differing line of `lines` is in view. */
function scrollToFirst(container: HTMLElement, lines: HTMLElement): void {
  const first = lines.querySelector<HTMLElement>('.case-line.first');
  if (!first) return;
  const top = first.offsetTop; // the container is positioned, so this is relative to it
  if (top < container.scrollTop || top + first.offsetHeight > container.scrollTop + container.clientHeight) {
    container.scrollTop = Math.max(0, top - container.clientHeight / 3);
  }
}

function metaText(r: RunResult | null): string {
  if (!r) return '';
  const parts: string[] = [];
  if (r.runTimeMs !== null) parts.push(formatMs(r.runTimeMs));
  const peak = formatPeak(r);
  if (peak) parts.push(peak);
  if (r.exitCode !== null && r.exitCode !== 0) parts.push(`exit code ${r.exitCode}`);
  return parts.join(' · ');
}

function isScrolledToBottom(el: HTMLElement): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight < 24;
}
