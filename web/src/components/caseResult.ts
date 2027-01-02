// The last result of the case picked in Tests: a verdict, then what it printed (after a wrong
// answer compared with the expected output, line by line) and its stderr. It's the lower part of
// Tests until it gets a place of its own.
import type { RunResult, TestCase } from '../api/types';
import { activeFile, runOf, store } from '../state/appState';
import { resizeLayout } from '../state/layout';
import { type CaseOutcome, ensureCases, type FileCases, fileCases, type OutputSegment, onCasesChange } from '../state/testcases';
import { h } from '../util/dom';
import { formatMs, formatPeak } from '../util/format';
import { type IconName, icon } from '../util/icons';
import { animate, slideRest } from '../util/motion';
import { basename } from '../util/paths';
import { perFrame } from '../util/perFrame';
import { appendSegment, diffLines, lineCount, MAX_LINES_VIEW, scrollToFirst } from './caseLines';
import { type Verdict, verdictOf } from './caseVerdicts';
import { copyButton } from './copyButton';
import { takesOut } from './panelHandle';
import type { PartView } from './part';
import { statusLabel } from './runView';

/** The verdict of a run that just ended comes up, its mark with a small bounce, its tick drawn. */
function arrives(head: HTMLElement | null): void {
  if (!head) return;
  animate(head, { opacity: ['0.35', '1'] }, 160);
  const mark = head.querySelector('.case-verdict-mark');
  if (mark) animate(mark, { scale: ['0.7', '1.08', '1'] }, 240);
  const tick = head.classList.contains('ok') ? mark?.querySelector('path') : null;
  if (!tick) return;
  tick.setAttribute('pathLength', '1');
  animate(tick, { strokeDasharray: ['0 1', '1 1'] }, 260);
}

export function createResult(): PartView {
  const el = h('div', { class: 'case-result', attrs: { tabindex: '-1' } });
  const fold = h('button', {
    class: 'icon-btn case-fold case-result-fold',
    attrs: { type: 'button' },
    on: { click: () => slideRest(el.closest('.cases-scroll'), () => setFolded(!store.get().layout.casePanel.resultFolded)) },
  });
  const compilePre = h('pre', { class: 'case-box-pre' });

  let visible = false;
  let path: string | null = null;
  let resultKey = '';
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

  function setFolded(resultFolded: boolean): void {
    resizeLayout({ casePanel: { ...store.get().layout.casePanel, resultFolded } });
  }
  function entry(): FileCases | undefined {
    return path ? fileCases(path) : undefined;
  }
  function selected(): TestCase | undefined {
    const e = entry();
    return e?.status === 'ready' ? e.cases.find((c) => c.id === e.selected) : undefined;
  }

  /** Another file, or seen again. */
  function refresh(): void {
    if (!visible) return;
    const file = activeFile();
    const next = file?.status === 'ready' ? file.path : null;
    if (next !== path) {
      path = next;
      resultKey = '';
      shownState = '';
    }
    if (path) void ensureCases(path);
    renderResult(false);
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
      run.needsLanguage && run.fills.cases,
      run.phase,
    ].join('|');
    if (!force && key === resultKey) return;
    resultKey = key;
    liveOutput.clear(); // drawn from the stored output below
    livePre = null;
    liveHatch = null;
    el.replaceChildren();
    compilePre.textContent = e?.compile?.output ?? '';
    if (!c || !e) return;

    const parts: HTMLElement[] = [];
    const compileBox = (): HTMLElement =>
      box('compiler', path ? basename(path) : 'compiler', compilePre, () => e.compile?.output ?? '', 'compile');
    if (run.needsLanguage && run.fills.cases) {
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
    el.append(...parts);
    // The verdict folds what's under it (when there's something).
    const head = el.firstElementChild;
    if (head?.classList.contains('case-verdict') && el.childElementCount > 1) head.append(fold);

    // A run that just ended: its result comes into view, if the case pushed it out of sight.
    const state = `${path}|${c.id}|${o?.state ?? ''}`;
    const ended = o?.state === 'done' && shownState !== '' && shownState !== state && shownState.startsWith(`${path}|${c.id}|`);
    shownState = state;
    if (ended) arrives(el.querySelector('.case-verdict'));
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
    const scroller = el.closest<HTMLElement>('.cases-scroll');
    if (!scroller) return;
    const top = el.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    const banner = el.firstElementChild as HTMLElement | null;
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
          ? icon('check')
          : glyph === 'error'
            ? icon('close')
            : icon(glyph);
    const meta: string[] = [];
    if (r?.runTimeMs != null) meta.push(formatMs(r.runTimeMs));
    const peak = r ? formatPeak(r) : null;
    if (peak) meta.push(peak);
    const head = h('div', { class: `case-verdict ${tone}` }, [
      h('span', { class: 'case-verdict-mark', attrs: { 'aria-hidden': 'true' } }, [mark]),
      h('div', { class: 'case-verdict-text' }, [
        h('span', { class: 'case-verdict-title', text: title }),
        ...(sub ? [h('span', { class: 'case-verdict-sub selectable', text: sub })] : []),
      ]),
      ...(meta.length ? [h('span', { class: 'case-verdict-meta', text: meta.join(' · ') })] : []),
    ]);
    takesOut(head, ':result');
    return head;
  }

  /** An output box: its name (stdout, stderr, the compiler's file), Copy, and what it holds. */
  function box(kind: string, title: string, content: HTMLElement, text: () => string, extra = '', head?: HTMLElement): HTMLElement {
    const copy = copyButton({ label: `Copy ${title}`, what: title, text, class: 'case-copy output-copy', size: 13 });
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

  onCasesChange((change) => {
    if (!visible || change.path !== path) return;
    if (change.kind === 'cases') renderResult(false);
    else if (change.kind === 'compile') compilePre.append(change.data);
    else if (change.id === selected()?.id && livePre) liveOutput.push(change.segment);
  });
  store.select((s) => s.activePath, refresh);
  store.select((s) => s.files.find((f) => f.path === s.activePath)?.status, refresh);
  store.select(
    (s) => s.runs[s.activePath ?? ''],
    () => visible && renderResult(false),
  );
  store.select(
    (s) => s.layout.casePanel.resultFolded,
    (folded) => {
      el.classList.toggle('folded', folded);
      fold.replaceChildren(icon(folded ? 'chevronRight' : 'chevronDown'));
      fold.title = folded ? 'Show the output' : 'Fold the output';
      fold.setAttribute('aria-label', fold.title);
      fold.setAttribute('aria-expanded', String(!folded));
    },
  );

  return {
    el,
    focus: () => el.focus({ preventScroll: true }),
    shown(on) {
      visible = on;
      refresh();
    },
  };
}
