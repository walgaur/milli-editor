// Tests: a row of numbered pills (one per case, dotted with its last result), the selected case
// as one card (its note, input and expected output, then its ⋯ and Run), and under the card the
// result of its last run (caseResult.ts). With a result shown, a handle between the two shares
// the panel's height (the result fills the rest and scrolls inside); either folds (the card to
// one line, the result to its verdict). Too short a panel for both scrolls as a whole. The pills
// stay on one row that scrolls sideways, or, once their count is clicked, all show at once,
// wrapped onto rows.
import type { CaseHeights, CasePanel, TestCase } from '../api/types';
import { MAX_TEST_BYTES, MAX_TEST_CASES } from '../api/types';
import { activeFile, runOf, store } from '../state/appState';
import { openFile } from '../state/codeFiles';
import { bindingFor, formatCombo } from '../state/keybindings';
import { resizeLayout } from '../state/layout';
import { runOneCase } from '../state/run';
import {
  addCase,
  caseTooLarge,
  deleteCase,
  ensureCases,
  type FileCases,
  fileCases,
  keepMyCases,
  onCasesChange,
  reloadCases,
  selectCase,
  updateCase,
  useSavedCases,
} from '../state/testcases';
import { h, scrollIntoRow, wheelScrollsSideways } from '../util/dom';
import { formatMs, formatPeak } from '../util/format';
import { icon } from '../util/icons';
import { animate, slideRest } from '../util/motion';
import { clamp, makeResizable } from '../util/resize';
import { kilobytes, overTestLimit } from '../util/size';
import { caseMark, summaryDetail, verdictOf } from './caseVerdicts';
import { copyButton } from './copyButton';
import { type MenuEntry, showMenu } from './menu';
import type { PartView } from './part';
import { statusLabel } from './runView';

/** The verdicts whose dot has a colour. */
const HAS_RESULT = new Set(['pass', 'fail', 'error', 'stopped']);

export function createTests(resultPart: PartView): PartView {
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
    const copy = copyButton({
      label: `Copy the ${label.toLowerCase()}`,
      what: label,
      text: () => input.value,
      class: 'case-copy',
      size: 13,
    });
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
    [icon('more')],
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
    [icon('plus', 11), h('span', { text: 'Note' })],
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
    on: { click: () => slideRest(scroller, () => setPanel({ cardFolded: !store.get().layout.casePanel.cardFolded })) },
  });
  // The case's own row, on top: fold, its number (and, folded, its note), ⋯ and Run.
  const foldedTitle = h('span', { class: 'case-folded-title' });
  const card = h('div', { class: 'case-card' }, [
    h('div', { class: 'case-card-head' }, [cardFold, foldedTitle, h('span', { class: 'case-card-gap' }), moreBtn, runBtn]),
    fields,
  ]);

  // --- Its last result, under the card ---
  const result = resultPart.el;
  // Between the card and its result: drag it (or arrow keys) to share the height; a
  // double-click gives the card back the height its boxes make.
  const splitter = h('div', {
    class: 'case-split',
    title: 'Drag to share the height; double-click to reset',
    attrs: { role: 'separator', 'aria-orientation': 'horizontal', 'aria-label': 'Resize the case and its result', tabindex: '0' },
  });

  // The saved cases changed on disk, or can't be read: what to do.
  const notice = h('div', { class: 'notice-bar case-notice', attrs: { role: 'status' } });
  notice.hidden = true;
  const scroller = h('div', { class: 'cases-scroll' }, [card, splitter]);
  const empty = h('div', { class: 'panel-empty cases-empty' });
  const view = h('div', { class: 'io-view cases-view', attrs: { tabindex: '-1' } }, [notice, pillRow, scroller, empty]);

  let path: string | null = null;
  let visible = false;
  /** The case whose empty note was opened with "+ Note" (it shows until left empty). */
  let noteOpenFor: string | null = null;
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

  /** Another file, or seen again. */
  /** The keyboard came before the cases were read: it goes on to the input when they are. */
  let waiting = false;
  function focus(): void {
    waiting = !selected();
    (waiting ? view : inputBox).focus({ preventScroll: true });
  }

  function refresh(): void {
    if (!visible) return;
    const file = activeFile();
    path = file?.status === 'ready' ? file.path : null;
    if (path) void ensureCases(path);
    renderAll();
  }

  function renderAll(): void {
    renderEmpty();
    renderPills();
    renderNotice();
    syncCard();
    if (!waiting || !selected()) return;
    waiting = false;
    if (document.activeElement === view) focus();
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
      h('div', { class: 'panel-empty-icon' }, [icon('tests', 30)]),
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
    notice.append(icon('warning'), h('span', { class: 'notice-text', text: message }), h('div', { class: 'notice-actions' }, actions));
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
    const addAt = pillsPath === path && pillOf.size > 0 ? addBtn.getBoundingClientRect().x : 0;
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
      const added = !pillOf.has(c.id);
      const pill = pillOf.get(c.id) ?? newPill(c.id);
      pill.className = `case-pill${active ? ' active' : ''}`;
      pill.title = `Case ${i + 1}: ${v.label}${r?.runTimeMs != null ? ` · ${formatMs(r.runTimeMs)}` : ''}${peak ? ` · ${peak}` : ''}${c.note ? `\n${c.note}` : ''}`;
      const before = pill.dataset.verdict;
      if (before !== v.kind || pill.textContent !== String(i + 1)) {
        pill.dataset.verdict = v.kind;
        pill.replaceChildren(
          caseMark(v.kind) ?? h('span', { class: 'case-dot', attrs: { 'aria-hidden': 'true' } }),
          h('span', { text: String(i + 1) }),
        );
        if (before && before !== v.kind && HAS_RESULT.has(v.kind)) animate(pill.children[0], { scale: ['1.9', '1'] }, 220);
      }
      pill.setAttribute('aria-selected', String(active));
      pill.tabIndex = active ? 0 : -1;
      if (pills.children[i] !== pill) pills.insertBefore(pill, pills.children[i] ?? null);
      if (added && addAt) animate(pill, { opacity: ['0', '1'], scale: ['0.8', '1'] }, 150);
      if (active) {
        if (focused && document.activeElement !== pill) queueMicrotask(() => pill.focus({ preventScroll: true }));
        if (scrolledTo !== `${path}|${c.id}`) {
          scrolledTo = `${path}|${c.id}`;
          // Scroll only the row of pills (scrollIntoView could scroll other containers too).
          queueMicrotask(() => scrollIntoRow(pills, pill));
        }
      }
    });
    const moved = addAt && addAt - addBtn.getBoundingClientRect().x;
    if (moved) animate(addBtn, { translate: [`${moved}px`, '0'] }, 150);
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
    if (run.running && run.fills.cases) {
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

  /** The height the card and the result share, below the pills (less the line between them, shown or not). */
  function room(): number {
    const css = getComputedStyle(scroller);
    const line = Number.parseFloat(getComputedStyle(splitter).height);
    return scroller.clientHeight - Number.parseFloat(css.paddingBottom) - line;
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
    cardFold.replaceChildren(icon(cardFolded ? 'chevronRight' : 'chevronDown'));
    const cardLabel = cardFolded ? 'Show the case' : 'Fold the case to one line';
    cardFold.title = cardLabel;
    cardFold.setAttribute('aria-label', cardLabel);
    cardFold.setAttribute('aria-expanded', String(!cardFolded));

    card.style.height = '';
    const across = getComputedStyle(scroller).flexDirection === 'row'; // side by side: nothing to share
    const here = result.parentElement === scroller; // (else it has a place of its own)
    const shown = here && result.childElementCount > 0 && !resultFolded;
    const space = room();
    const split = shown && !cardFolded && !across && space >= 2 * MIN_PART;
    splitter.hidden = !split;
    scroller.classList.toggle('split', split);
    // The result fills what's left: beside the dragged card, or under the folded one.
    scroller.classList.toggle('fills', split || (shown && (cardFolded || across) && space >= MIN_PART));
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
  const resultChanges = new MutationObserver(() => placeSplit());
  for (const one of [result, scroller]) resultChanges.observe(one, { childList: true });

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
    if (visible && change.path === path && change.kind === 'cases') renderAll();
  });
  store.select((s) => s.activePath, refresh);
  store.select((s) => s.files.find((f) => f.path === s.activePath)?.status, refresh);
  store.select(
    (s) => s.runs[s.activePath ?? ''],
    () => {
      if (!visible) return;
      renderPills();
      syncCard();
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

  return {
    el: view,
    slot: scroller,
    focus,
    shown(on) {
      visible = on;
      refresh();
    },
  };
}
