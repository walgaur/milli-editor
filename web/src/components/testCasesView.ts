// Tests mode of the run panel: a row of numbered pills (one per case, dotted with its last
// result), the selected case as one card (its note, input and expected output, then its ⋯
// and Run), and under the card the result of its last run: a verdict banner, then stdout
// (compared with the expected output line by line) and stderr. With a result shown, a handle
// between the two shares the panel's height (the result fills the rest and scrolls inside);
// either folds (the card to one line, the result to its verdict). Too short a panel for
// both scrolls as a whole. The pills stay on one row that scrolls sideways, or, once their
// count is clicked, all show at once, wrapped onto rows.
import type { CaseHeights, CasePanel, RunResult, TestCase } from '../api/types';
import { MAX_TEST_BYTES, MAX_TEST_CASES } from '../api/types';
import { activeTab, runOf, store } from '../state/appState';
import { bindingFor, formatCombo } from '../state/keybindings';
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
import { copyText } from '../state/workspace';
import { h, scrollIntoRow, wheelScrollsSideways } from '../util/dom';
import { formatMs, formatPeak } from '../util/format';
import { type IconName, icon } from '../util/icons';
import { basename } from '../util/paths';
import { perFrame } from '../util/perFrame';
import { clamp, makeResizable } from '../util/resize';
import { kilobytes, overTestLimit } from '../util/size';
import { appendSegment, diffLines, lineCount, MAX_LINES_VIEW, scrollToFirst } from './caseLines';
import { caseMark, summaryDetail, type Verdict, verdictOf } from './caseVerdicts';
import { type MenuEntry, showMenu } from './menu';
import { statusLabel } from './runView';

export interface CasesView {
  /** The Tests tab's whole content. */
  view: HTMLElement;
  /** Call when Tests mode is switched on or another file becomes active. */
  refresh(): void;
}

export function createCasesView(): CasesView {
  // --- The pills: one per case, then +, then the count (which shows them all) ---
  const pills = h('div', { class: 'case-pills', attrs: { role: 'tablist', 'aria-label': 'Test cases' } });
  wheelScrollsSideways(pills);
  pills.addEventListener('scroll', () => fadeEdges());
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
  const countText = h('span', { class: 'case-count' });
  const chevron = h('span', { class: 'case-chevron' });
  const summary = h(
    'button',
    {
      class: 'case-summary',
      attrs: { type: 'button' },
      on: { click: () => resizeLayout({ casesAllShown: !store.get().layout.casesAllShown }) },
    },
    [countText, chevron],
  );
  const pillRow = h('div', { class: 'case-pill-row' }, [pills, addBtn, summary]);
  new ResizeObserver(() => fitPills()).observe(pills);

  // --- The selected case: one card ---
  /** Each field's Copy button (disabled while the field is empty). */
  const copyButtons = new Map<HTMLTextAreaElement, HTMLButtonElement>();
  /** A field: its name and Copy over the box. */
  const field = (label: string, input: HTMLTextAreaElement): HTMLElement => {
    const copy = h(
      'button',
      {
        class: 'icon-btn case-copy',
        title: `Copy the ${label.toLowerCase()}`,
        attrs: { type: 'button', 'aria-label': `Copy the ${label.toLowerCase()}` },
        on: { click: () => void copyText(input.value, label) },
      },
      [icon('copy', 13)],
    );
    copyButtons.set(input, copy);
    return h('div', { class: 'case-field' }, [
      h('div', { class: 'case-field-head' }, [h('label', { class: 'case-field-label', text: label, attrs: { for: input.id } }), copy]),
      input,
    ]);
  };
  const syncCopy = (box: HTMLTextAreaElement): void => {
    const copy = copyButtons.get(box);
    if (copy) copy.disabled = box.value === '';
  };
  const noteBox = h('textarea', {
    class: 'case-field-input case-note-input',
    attrs: { id: 'case-note', rows: '1', spellcheck: 'true', 'aria-label': 'Note' },
  });
  const inputBox = h('textarea', {
    class: 'case-field-input case-code case-input',
    attrs: { id: 'case-input', rows: '1', spellcheck: 'false', 'aria-label': 'Input' },
  });
  const expectedBox = h('textarea', {
    class: 'case-field-input case-code case-expected',
    attrs: { id: 'case-expected', rows: '1', spellcheck: 'false', 'aria-label': 'Expected output' },
  });
  const boxKeys = new Map<HTMLTextAreaElement, keyof CaseHeights>([
    [noteBox, 'note'],
    [inputBox, 'input'],
    [expectedBox, 'expected'],
  ]);
  // Dragging a box's grip sets its height for every case (and after a reload); it still
  // grows past it with its text.
  for (const [box, key] of boxKeys) {
    box.addEventListener('pointerdown', () => {
      const start = box.offsetHeight;
      window.addEventListener(
        'pointerup',
        () => {
          const height = box.offsetHeight;
          if (height === start) return;
          resizeLayout({ caseHeights: { ...store.get().layout.caseHeights, [key]: height } });
          fitHeight(box);
        },
        { once: true },
      );
    });
  }
  const runBtn = h(
    'button',
    {
      class: 'btn btn-small case-run',
      attrs: { type: 'button' },
      on: { click: () => selected() && void runOneCase(selected()!.id) },
    },
    [icon('play', 11), h('span', { text: 'Run' })],
  );
  store.select(
    (s) => s.settings.keybindings,
    () => {
      const all = formatCombo(bindingFor('run'));
      runBtn.title = all ? `Run this case (${all} runs them all)` : 'Run this case';
    },
  );
  const moreBtn = h(
    'button',
    {
      class: 'icon-btn case-more',
      title: 'Duplicate, delete, where it’s saved',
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
  const tooBig = h('div', { class: 'case-too-big', attrs: { role: 'status' } });
  // A note only when the case has one: otherwise a small "+ Note" at the end of the card.
  const noteField = field('Note', noteBox);
  const addNote = h(
    'button',
    {
      class: 'case-add-note',
      attrs: { type: 'button', 'aria-label': 'Add a note' },
      on: {
        click: () => {
          noteOpenFor = selected()?.id ?? null;
          syncNote();
          noteBox.focus();
        },
      },
    },
    [icon('plus', 12), h('span', { text: 'Note' })],
  );
  const fields = h('div', { class: 'case-fields' }, [
    field('Input', inputBox),
    field('Expected output', expectedBox),
    noteField,
    addNote,
    tooBig,
  ]);
  const cardFold = h('button', {
    class: 'icon-btn case-fold',
    attrs: { type: 'button' },
    on: { click: () => setPanel({ cardFolded: !store.get().layout.casePanel.cardFolded }) },
  });
  // The case's own row, on top: fold, its number (and, folded, its note), ⋯ and Run.
  const foldedTitle = h('span', { class: 'case-folded-title' });
  const card = h('div', { class: 'case-card' }, [
    h('div', { class: 'case-card-head' }, [cardFold, foldedTitle, h('span', { class: 'case-card-gap' }), moreBtn, runBtn]),
    fields,
  ]);

  // --- Its last result, under the card ---
  const result = h('div', { class: 'case-result' });
  const resultFold = h('button', {
    class: 'icon-btn case-fold case-result-fold',
    attrs: { type: 'button' },
    on: { click: () => setPanel({ resultFolded: !store.get().layout.casePanel.resultFolded }) },
  });
  // Between the card and its result: drag it (or arrow keys) to share the height; a
  // double-click gives the card back the height its boxes make.
  const splitter = h('div', {
    class: 'case-split',
    title: 'Drag to share the height; double-click to reset',
    attrs: { role: 'separator', 'aria-orientation': 'horizontal', 'aria-label': 'Resize the case and its result', tabindex: '0' },
  });
  const compilePre = h('pre', { class: 'case-box-pre' });

  // The saved cases changed on disk, or can't be read: what to do.
  const notice = h('div', { class: 'notice-bar case-notice', attrs: { role: 'status' } });
  notice.hidden = true;
  const scroller = h('div', { class: 'cases-scroll' }, [card, splitter, result]);
  const empty = h('div', { class: 'panel-empty cases-empty' });
  const view = h('div', { class: 'io-view cases-view', attrs: { role: 'tabpanel', 'data-mode': 'tests' } }, [
    notice,
    pillRow,
    scroller,
    empty,
  ]);

  let path: string | null = null;
  let resultKey = '';
  /** The case whose empty note was opened with "+ Note" (it shows until left empty). */
  let noteOpenFor: string | null = null;
  /** Where the selected case's live output goes while it runs. */
  let livePre: HTMLElement | null = null;
  let liveHatch: HTMLElement | null = null;
  // Drawn once per frame, as in runView.ts.
  const liveOutput = perFrame<OutputSegment>((segments) => {
    if (!livePre) return;
    const body = livePre.closest<HTMLElement>('.case-box-body');
    const stick = !!body && body.scrollHeight - body.scrollTop - body.clientHeight < 24;
    for (const s of segments) appendSegment(livePre, s);
    if (liveHatch) liveHatch.hidden = true;
    if (body && stick) body.scrollTop = body.scrollHeight;
  });
  /** The case and state last drawn: a run that just ended brings its result into view. */
  let shownState = '';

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
    const items: MenuEntry[] = [];
    if (!runOf(p).running) items.push({ label: 'Run This Case', run: () => void runOneCase(id) });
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
      resultKey = '';
      shownState = '';
    }
    if (path && store.get().layout.testCases) void ensureCases(path);
    renderAll();
  }

  function renderAll(): void {
    renderEmpty();
    renderPills();
    renderNotice();
    syncCard();
    renderResult(false);
  }

  /** No file (or one still opening): a quiet empty state instead of the case. */
  function renderEmpty(): void {
    const e = entry();
    const none = !path;
    empty.hidden = !none;
    pillRow.hidden = none || e?.status !== 'ready';
    scroller.hidden = none || e?.status !== 'ready';
    if (!none || empty.childElementCount > 0) return;
    const open = formatCombo(bindingFor('quickOpen'));
    empty.append(
      h('div', { class: 'panel-empty-icon' }, [icon('tests', 20)]),
      h('strong', { text: 'Test cases' }),
      ...(open ? [h('span', { class: 'panel-empty-hint' }, [h('kbd', { text: open }), ' open a file'])] : []),
    );
  }

  let noticeKey = '';
  function renderNotice(): void {
    const e = entry();
    const p = path;
    const kind = e?.status === 'unreadable' || e?.status === 'failed' ? e.status : (e?.notice ?? '');
    const key = `${p}|${kind}|${e?.status}|${e?.problem?.message ?? ''}`;
    if (key === noticeKey) return;
    noticeKey = key;
    notice.replaceChildren();
    notice.dataset.kind = kind; // what it's about, apart from its wording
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
    if (e.status === 'failed') {
      message = `Couldn't load the test cases: ${e.problem?.message ?? ''}`;
      actions = [button('Try Again', () => void reloadCases(p, true), true)];
    } else if (e.status === 'unreadable') {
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

  let pillsKey = '';
  let scrolledTo = '';
  /** The pills shown, by case id. A case keeps its button: one replaced while it's pressed gets no click. */
  const pillOf = new Map<string, HTMLButtonElement>();
  let pillsPath: string | null = null;
  function renderPills(): void {
    const e = entry();
    const run = runOf(path);
    // Drawn again only when something shown changed.
    const key =
      e?.status === 'ready'
        ? [
            path,
            e.selected,
            run.running,
            run.phase,
            e.compile?.failure?.status ?? '',
            ...e.cases.map((c) => {
              const r = e.outcomes.get(c.id)?.result;
              return `${c.id}:${c.note ?? ''}:${verdictOf(e.outcomes.get(c.id)).kind}:${r?.runTimeMs ?? ''}:${r?.peakMemoryBytes ?? ''}`;
            }),
          ].join('|')
        : `${path}|${e?.status}`;
    if (key !== pillsKey) {
      pillsKey = key;
      drawPills(e);
    }
  }

  function drawPills(e: FileCases | undefined): void {
    const focused = pills.contains(document.activeElement);
    const ids = new Set(e?.status === 'ready' && pillsPath === path ? e.cases.map((c) => c.id) : []);
    for (const [id, pill] of pillOf) {
      if (ids.has(id)) continue;
      pill.remove();
      pillOf.delete(id);
    }
    pillsPath = path;
    addBtn.disabled = e?.status !== 'ready' || e.cases.length >= MAX_TEST_CASES;
    addBtn.title = e && e.cases.length >= MAX_TEST_CASES ? `At most ${MAX_TEST_CASES} cases per file` : 'Add a test case';
    if (e?.status !== 'ready') {
      countText.replaceChildren();
      fitPills();
      return;
    }
    e.cases.forEach((c, i) => {
      const o = e.outcomes.get(c.id);
      const v = verdictOf(o);
      const active = c.id === e.selected;
      const r = o?.result;
      const peak = r ? formatPeak(r) : null;
      const pill = pillOf.get(c.id) ?? newPill(c.id);
      pill.className = `case-pill${active ? ' active' : ''}`;
      pill.title = `Case ${i + 1}: ${v.label}${r?.runTimeMs != null ? ` · ${formatMs(r.runTimeMs)}` : ''}${peak ? ` · ${peak}` : ''}${c.note ? `\n${c.note}` : ''}`;
      if (pill.dataset.verdict !== v.kind || pill.textContent !== String(i + 1)) {
        pill.dataset.verdict = v.kind;
        pill.replaceChildren(
          caseMark(v.kind) ?? h('span', { class: 'case-dot', attrs: { 'aria-hidden': 'true' } }),
          h('span', { text: String(i + 1) }),
        );
      }
      pill.setAttribute('aria-selected', String(active));
      pill.tabIndex = active ? 0 : -1;
      if (pills.children[i] !== pill) pills.insertBefore(pill, pills.children[i] ?? null);
      if (active) {
        if (focused && document.activeElement !== pill) queueMicrotask(() => pill.focus({ preventScroll: true }));
        if (scrolledTo !== `${path}|${c.id}`) {
          scrolledTo = `${path}|${c.id}`;
          // Scroll only the row of pills (scrollIntoView could scroll other containers too).
          queueMicrotask(() => scrollIntoRow(pills, pill));
        }
      }
    });
    const { text, tone } = count(e);
    countText.replaceChildren(...text);
    countText.className = `case-count ${tone}`;
    summary.title = summaryDetail(e);
    queueMicrotask(fitPills);
  }

  function newPill(id: string): HTMLButtonElement {
    const pill = h('button', {
      dataset: { case: id },
      attrs: { type: 'button', role: 'tab' },
      on: {
        click: () => path && selectCase(path, id),
        contextmenu: (ev) => {
          ev.preventDefault();
          if (path) selectCase(path, id);
          showMenu(caseMenu(id), ev.clientX, ev.clientY);
        },
      },
    });
    pillOf.set(id, pill);
    return pill;
  }

  /** The count after the pills: "2 / 3" passed, a run's progress, or a compile failure. */
  function count(e: FileCases): { text: (string | Node)[]; tone: string } {
    const run = runOf(path);
    if (run.running && run.cases) {
      const all = e.cases.filter((c) => e.outcomes.has(c.id));
      const at = all.findIndex((c) => e.outcomes.get(c.id)?.state === 'running');
      if (run.phase === 'compiling' || at < 0) return { text: [run.phase === 'compiling' ? 'Compiling…' : 'Running…'], tone: '' };
      return { text: [`${at + 1} / ${all.length}`], tone: 'running' };
    }
    if (e.compile?.failure) return { text: [statusLabel(e.compile.failure.status).label], tone: 'error' };
    let checked = 0;
    let passed = 0;
    for (const c of e.cases) {
      const k = verdictOf(e.outcomes.get(c.id)).kind;
      if (k === 'pass' || k === 'fail' || k === 'error') checked++;
      if (k === 'pass') passed++;
    }
    if (checked === 0) return { text: [], tone: '' };
    // The passed number in green; failures show on their pills (and on the Tests tab).
    return {
      text: [h('span', { class: 'case-count-passed', text: String(passed) }), ` / ${e.cases.length}`],
      tone: passed > 0 ? 'ok' : '',
    };
  }

  /** One row that scrolls, or all of them; the count opens and folds them when they don't fit. */
  function fitPills(): void {
    const all = store.get().layout.casesAllShown;
    pillRow.classList.toggle('all', all);
    const first = pills.firstElementChild as HTMLElement | null;
    // All shown: more than one row of them. One row: more than fit.
    const toggles = all ? !!first && pills.scrollHeight > first.offsetHeight + 8 : pills.scrollWidth > pills.clientWidth + 1;
    summary.disabled = !toggles;
    summary.classList.toggle('toggles', toggles);
    chevron.replaceChildren(...(toggles ? [icon(all ? 'chevronUp' : 'chevronDown', 13)] : []));
    summary.setAttribute(
      'aria-label',
      toggles ? (all ? 'Show the cases on one row' : 'Show all the cases') : countText.textContent || 'Test cases',
    );
    summary.hidden = !toggles && countText.childNodes.length === 0;
    fadeEdges();
  }

  /** Marks the row's ends that have more pills out of sight. */
  function fadeEdges(): void {
    const one = !store.get().layout.casesAllShown;
    pills.classList.toggle('more-left', one && pills.scrollLeft > 1);
    pills.classList.toggle('more-right', one && pills.scrollLeft + pills.clientWidth < pills.scrollWidth - 1);
  }

  // Arrow keys move between the cases (the selected pill is the row's one tab stop).
  pills.addEventListener('keydown', (ev) => {
    const e = entry();
    if (!path || e?.status !== 'ready' || (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight')) return;
    const i = e.cases.findIndex((c) => c.id === e.selected);
    const next = e.cases[i + (ev.key === 'ArrowLeft' ? -1 : 1)];
    if (!next) return;
    ev.preventDefault();
    selectCase(path, next.id);
  });

  function syncCard(): void {
    const c = selected();
    for (const box of [noteBox, inputBox, expectedBox]) box.disabled = !c;
    runBtn.disabled = !c || runOf(path).running;
    moreBtn.disabled = !c;
    const show = (box: HTMLTextAreaElement, value: string): void => {
      if (!c) {
        box.value = '';
        box.dataset.case = '';
      } else if (box.dataset.case !== c.id || (document.activeElement !== box && box.value !== value)) {
        box.value = value;
        box.dataset.case = c.id;
      }
      fitHeight(box);
      markSize(box);
      syncCopy(box);
    };
    show(noteBox, c?.note ?? '');
    syncNote();
    show(inputBox, c?.input ?? '');
    show(expectedBox, c?.expected ?? '');
    const big = c && path ? caseTooLarge(path, c.id) : false;
    tooBig.hidden = big === false;
    tooBig.textContent =
      big === true
        ? `Over ${kilobytes(MAX_TEST_BYTES)}: not run, and none of this file's cases are saved, until it's shorter.`
        : big
          ? `Not saved: case ${big} is over ${kilobytes(MAX_TEST_BYTES)}.`
          : '';
    const n = c ? (entry()?.cases.findIndex((x) => x.id === c.id) ?? -1) + 1 : 0;
    const note = (c?.note ?? '').split('\n')[0].trim();
    foldedTitle.replaceChildren(
      h('span', { class: 'case-folded-number', text: n ? `Case ${n}` : '' }),
      ...(note ? [h('span', { class: 'case-folded-note', text: note })] : []),
    );
    placeSplit();
  }

  /** The note's box when the case has a note (or one is being written); else "+ Note". */
  function syncNote(): void {
    const c = selected();
    const shown = !!c && ((c.note ?? '') !== '' || noteOpenFor === c.id || document.activeElement === noteBox);
    const was = !noteField.hidden;
    noteField.hidden = !shown;
    addNote.hidden = !c || shown;
    if (shown && !was) fitHeight(noteBox);
  }

  // --- How the card and the result share the panel ---

  /** Neither the card nor the result gets less than this, or the panel scrolls as a whole. */
  const MIN_PART = 96;

  function setPanel(patch: Partial<CasePanel>): void {
    resizeLayout({ casePanel: { ...store.get().layout.casePanel, ...patch } });
  }

  /** The height the card and the result share, below the pills. */
  function room(): number {
    const css = getComputedStyle(scroller);
    return scroller.clientHeight - Number.parseFloat(css.paddingBottom) - splitter.offsetHeight;
  }

  /**
   * Folds the card and the result as set, and with both shown splits the height: the card
   * as dragged (or as its boxes make it, up to most of the panel), the result the rest.
   */
  function placeSplit(): void {
    const { cardHeight, cardFolded, resultFolded } = store.get().layout.casePanel;
    const wasFolded = fields.hidden;
    card.classList.toggle('folded', cardFolded);
    fields.hidden = cardFolded;
    if (wasFolded && !cardFolded) for (const box of boxKeys.keys()) fitHeight(box);
    cardFold.replaceChildren(icon(cardFolded ? 'chevronRight' : 'chevronDown', 14));
    const cardLabel = cardFolded ? 'Show the case' : 'Fold the case to one line';
    cardFold.title = cardLabel;
    cardFold.setAttribute('aria-label', cardLabel);
    cardFold.setAttribute('aria-expanded', String(!cardFolded));
    result.classList.toggle('folded', resultFolded);
    resultFold.replaceChildren(icon(resultFolded ? 'chevronRight' : 'chevronDown', 14));
    const resultLabel = resultFolded ? 'Show the output' : 'Fold the output';
    resultFold.title = resultLabel;
    resultFold.setAttribute('aria-label', resultLabel);
    resultFold.setAttribute('aria-expanded', String(!resultFolded));

    card.style.height = '';
    const shown = result.childElementCount > 0 && !resultFolded;
    const space = room();
    const split = shown && !cardFolded && space >= 2 * MIN_PART;
    splitter.hidden = !split;
    scroller.classList.toggle('split', split);
    // The result fills what's left: beside the dragged card, or under the folded one.
    scroller.classList.toggle('fills', split || (shown && cardFolded && space >= MIN_PART));
    if (!split) return;
    const want = cardHeight > 0 ? cardHeight : Math.min(card.offsetHeight, Math.round(space * 0.6));
    card.style.height = `${clamp(want, MIN_PART, space - MIN_PART)}px`;
  }

  let dragFrom = 0;
  makeResizable(splitter, {
    axis: 'y',
    onStart: () => (dragFrom = card.offsetHeight),
    onDrag: (delta) => (card.style.height = `${clamp(dragFrom + delta, MIN_PART, room() - MIN_PART)}px`),
    onEnd: () => setPanel({ cardHeight: card.offsetHeight }),
  });
  splitter.addEventListener('dblclick', () => setPanel({ cardHeight: 0 }));
  splitter.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    const step = e.key === 'ArrowUp' ? -24 : 24;
    setPanel({ cardHeight: clamp(card.offsetHeight + step, MIN_PART, room() - MIN_PART) });
  });
  new ResizeObserver(() => placeSplit()).observe(scroller);
  // A result shown, or gone: split again.
  new MutationObserver(() => placeSplit()).observe(result, { childList: true });

  /** An input or expected output over the size limit is red (not kept or run until shorter). */
  function markSize(box: HTMLTextAreaElement): void {
    if (box !== noteBox) box.classList.toggle('over-limit', overTestLimit(box.value));
  }

  /**
   * A field grows with its text, up to a few lines (the note) or a dozen (then it scrolls),
   * and is never shorter than the height it was dragged to (its grip).
   */
  function fitHeight(box: HTMLTextAreaElement): void {
    const key = boxKeys.get(box);
    if (!key) return;
    box.style.height = 'auto';
    if (box.scrollHeight === 0) return; // not shown: measured when it is
    const css = getComputedStyle(box);
    const borders = box.offsetHeight - box.clientHeight;
    const padding = Number.parseFloat(css.paddingTop) + Number.parseFloat(css.paddingBottom);
    const lines = (key === 'note' ? 4 : 12) * (Number.parseFloat(css.lineHeight) || 20);
    const fits = Math.min(box.scrollHeight + borders, lines + padding + borders);
    box.style.height = `${Math.max(store.get().layout.caseHeights[key], fits)}px`;
  }

  /** Re-renders the result unless nothing it shows changed (`force` always does). */
  function renderResult(force: boolean): void {
    const e = entry();
    const c = selected();
    const o = c ? e?.outcomes.get(c.id) : undefined;
    const run = runOf(path);
    // Edited since it ran: the result is the run's, judged against the case as it was then.
    const outdated = !!c && o?.state === 'done' && (c.input !== o.ranWith.input || c.expected !== o.ranWith.expected);
    const key = [
      path,
      c?.id,
      o?.state,
      o?.result?.status,
      outdated,
      e?.compile ? `${!!e.compile.failure}:${!!e.compile.output}` : '-',
      run.needsLanguage && run.cases,
      run.phase,
    ].join('|');
    if (!force && key === resultKey) return;
    resultKey = key;
    liveOutput.clear(); // drawn from the stored output below
    livePre = null;
    liveHatch = null;
    result.replaceChildren();
    compilePre.textContent = e?.compile?.output ?? '';
    if (!c || !e) return;

    const parts: HTMLElement[] = [];
    const compileBox = (): HTMLElement =>
      box('compiler', path ? basename(path) : 'compiler', compilePre, () => e.compile?.output ?? '', 'compile');
    if (run.needsLanguage && run.cases) {
      parts.push(
        banner(
          'warn',
          'warning',
          'Choose a language',
          "Milli can't tell which language this file is: pick one in the language menu, then run again.",
          null,
        ),
      );
    }
    const failure = e.compile?.failure;
    if (!o) {
      if (failure) {
        const s = statusLabel(failure.status);
        parts.push(banner('bad', 'error', s.label, failure.status === 'compile_error' ? '' : (failure.message ?? ''), null));
        if (e.compile?.output) parts.push(compileBox());
      }
    } else if (o.state === 'queued') {
      parts.push(banner('muted', 'spinner', run.phase === 'compiling' ? 'Compiling…' : 'Waiting…', '', null));
    } else if (o.state === 'running') {
      parts.push(banner('running', 'spinner', 'Running…', '', null));
      const pre = h('pre', { class: 'case-box-pre' });
      for (const s of o.segments) appendSegment(pre, s);
      const hatch = h('div', { class: 'case-box-empty', attrs: { 'aria-label': 'No output yet' } });
      hatch.hidden = o.segments.length > 0;
      livePre = pre;
      liveHatch = hatch;
      parts.push(box('stdout', 'stdout', h('div', {}, [pre, hatch]), () => o.stdout));
    } else {
      parts.push(...doneParts(o, verdictOf(o), outdated));
      if (e.compile?.output && !failure) parts.push(compileBox());
    }
    result.append(...parts);
    // The verdict folds what's under it (when there's something).
    const head = result.firstElementChild;
    if (head?.classList.contains('case-verdict') && result.childElementCount > 1) head.append(resultFold);

    // A run that just ended: its result comes into view, if the case pushed it out of sight.
    const state = `${path}|${c.id}|${o?.state ?? ''}`;
    const ended = o?.state === 'done' && shownState !== '' && shownState !== state && shownState.startsWith(`${path}|${c.id}|`);
    shownState = state;
    if (ended || (!o && failure)) queueMicrotask(revealResult);
  }

  function doneParts(o: CaseOutcome, v: Verdict, outdated: boolean): HTMLElement[] {
    const r = o.result;
    const parts: HTMLElement[] = [];
    const stderr = o.segments
      .filter((s) => s.stream === 'stderr')
      .map((s) => s.data)
      .join('');
    const tone = v.kind === 'pass' ? 'ok' : v.kind === 'stopped' ? 'muted' : 'bad';
    const glyph: IconName | 'error' | 'ok' = v.kind === 'pass' ? 'ok' : v.kind === 'stopped' ? 'stop' : 'error';
    let detail = '';
    if (v.kind === 'error' && r) detail = errorDetail(r);
    const tooLong =
      v.kind === 'fail' && !!v.cmp && (lineCount(o.stdout) > MAX_LINES_VIEW || lineCount(o.ranWith.expected) > MAX_LINES_VIEW);
    if (tooLong && v.cmp) detail = v.cmp.summary;
    const b = banner(tone, glyph, v.label, detail, r);
    if (outdated) {
      b.classList.add('outdated');
      b.append(h('span', { class: 'case-outdated', text: 'Outdated', title: 'Edited since this run: run it again' }));
    }
    parts.push(b);

    // stdout: compared line by line after a wrong answer; as it is otherwise.
    if (v.kind === 'fail' && v.cmp && !tooLong) {
      const diff = diffLines(o.stdout, o.ranWith.expected, v.cmp);
      const legend = h('span', { class: 'case-legend' }, [
        h('span', { class: 'exp', text: '−' }),
        ' expected  ',
        h('span', { class: 'got', text: '+' }),
        ' yours',
      ]);
      const b2 = box('stdout', 'stdout', diff, () => o.stdout, '', legend);
      parts.push(b2);
      const body = b2.querySelector<HTMLElement>('.case-box-body');
      if (body) queueMicrotask(() => scrollToFirst(body, diff));
    } else {
      parts.push(box('stdout', 'stdout', textOrEmpty(o.stdout), () => o.stdout));
    }
    // stderr: always after a crash (even empty); otherwise only when there is some.
    if (stderr || v.kind === 'error') parts.push(box('stderr', 'stderr', textOrEmpty(stderr, 'stderr'), () => stderr));
    return parts;
  }

  /** What went wrong, from the result: the signal or message, and the exit code. */
  function errorDetail(r: RunResult): string {
    const parts: string[] = [];
    if (r.message) parts.push(r.message.replace(/[.\s]+$/, ''));
    if (r.exitCode !== null && r.exitCode !== 0) parts.push(parts.length ? `(exit ${r.exitCode})` : `Exit code ${r.exitCode}`);
    return parts.join(' ');
  }

  /** Brings the result's banner into view inside the panel (only the panel's own scroll). */
  function revealResult(): void {
    const top = result.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    const banner = result.firstElementChild as HTMLElement | null;
    if (!banner) return;
    const bottom = top + banner.offsetHeight + 8;
    if (bottom > scroller.scrollTop + scroller.clientHeight) scroller.scrollTop = Math.max(0, bottom - scroller.clientHeight);
  }

  // --- Pieces of a result ---

  function banner(
    tone: string,
    glyph: IconName | 'spinner' | 'error' | 'ok',
    title: string,
    sub: string,
    r: RunResult | null,
  ): HTMLElement {
    const mark =
      glyph === 'spinner'
        ? h('span', { class: 'runs-spinner' })
        : glyph === 'ok'
          ? icon('check', 14)
          : glyph === 'error'
            ? icon('close', 14)
            : icon(glyph, 14);
    const meta: string[] = [];
    if (r?.runTimeMs != null) meta.push(formatMs(r.runTimeMs));
    const peak = r ? formatPeak(r) : null;
    if (peak) meta.push(peak);
    return h('div', { class: `case-verdict ${tone}`, attrs: { role: 'status' } }, [
      h('span', { class: 'case-verdict-mark', attrs: { 'aria-hidden': 'true' } }, [mark]),
      h('div', { class: 'case-verdict-text' }, [
        h('span', { class: 'case-verdict-title', text: title }),
        ...(sub ? [h('span', { class: 'case-verdict-sub', text: sub })] : []),
      ]),
      ...(meta.length ? [h('span', { class: 'case-verdict-meta', text: meta.join(' · ') })] : []),
    ]);
  }

  /** An output box: its name (stdout, stderr, the compiler's file), Copy, and what it holds. */
  function box(kind: string, title: string, content: HTMLElement, text: () => string, extra = '', head?: HTMLElement): HTMLElement {
    const copy = h(
      'button',
      {
        class: 'icon-btn case-copy output-copy',
        title: `Copy ${title}`,
        attrs: { type: 'button', 'aria-label': `Copy ${title}` },
        on: { click: () => void copyText(text(), title) },
      },
      [icon('copy', 13)],
    );
    return h('section', { class: `case-box ${kind} ${extra}`, attrs: { 'aria-label': title } }, [
      h('div', { class: 'case-box-head' }, [
        h('span', { class: 'case-box-name', text: title }),
        h('span', { class: 'spacer' }),
        ...(head ? [head] : []),
        copy,
      ]),
      h('div', { class: 'case-box-body' }, [content]),
    ]);
  }

  /** A stream's text, or, when there's none, a hatched strip (nothing printed). */
  function textOrEmpty(text: string, stream = 'stdout'): HTMLElement {
    if (text === '') return h('div', { class: 'case-box-empty', attrs: { 'aria-label': `No ${stream}` } });
    return h('pre', { class: `case-box-pre ${stream}`, text });
  }

  // --- Events ---

  const edit = (box: HTMLTextAreaElement, key: 'note' | 'input' | 'expected'): void => {
    box.addEventListener('input', () => {
      fitHeight(box);
      markSize(box);
      syncCopy(box);
      if (store.get().layout.casePanel.cardHeight === 0) placeSplit();
      const c = selected();
      if (c && path) updateCase(path, c.id, { [key]: box.value });
    });
  };
  edit(noteBox, 'note');
  // Left empty: back to "+ Note".
  noteBox.addEventListener('blur', () => {
    if (noteBox.value !== '') return;
    noteOpenFor = null;
    syncNote();
    placeSplit();
  });
  edit(inputBox, 'input');
  edit(expectedBox, 'expected');

  onCasesChange((change) => {
    if (change.path !== path) return;
    if (change.kind === 'cases') {
      renderEmpty();
      renderNotice();
      renderPills();
      syncCard();
      renderResult(false);
    } else if (change.kind === 'compile') {
      compilePre.append(change.data);
    } else if (change.id === selected()?.id && livePre) {
      liveOutput.push(change.segment);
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
      renderPills();
      syncCard();
      renderResult(false);
    },
  );
  store.select(
    (s) => s.layout.casesAllShown,
    () => fitPills(),
  );
  store.select(
    (s) => s.layout.casePanel,
    () => placeSplit(),
  );
  store.select(
    (s) => s.layout.caseHeights,
    () => {
      for (const box of boxKeys.keys()) fitHeight(box);
    },
  );

  return { view, refresh };
}
