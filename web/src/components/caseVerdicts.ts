// A test case's verdict from its last run (passed, wrong answer, an error…), and the summary
// of a file's cases shown next to their tabs.
import type { RunResult } from '../api/types';
import type { RunState } from '../state/appState';
import type { CaseOutcome, FileCases } from '../state/testcases';
import { type Comparison, compareOutput } from '../util/compare';
import { h } from '../util/dom';
import { formatMs, formatPeak } from '../util/format';
import { statusLabel, type Tone } from './runView';

export type VerdictKind = 'none' | 'queued' | 'running' | 'pass' | 'fail' | 'error' | 'stopped';

export interface Verdict {
  kind: VerdictKind;
  label: string;
  tone: Tone;
  cmp: Comparison | null;
}

const comparisons = new WeakMap<CaseOutcome, Comparison>();

/** A case's verdict from its last run (judged against the case as it was then). */
export function verdictOf(o: CaseOutcome | undefined): Verdict {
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
  // Judged against the expected output the case had when it ran, not what's typed since. An
  // empty one expects no output: printing anything is a wrong answer.
  let cmp = comparisons.get(o);
  if (!cmp) {
    cmp = compareOutput(o.stdout, o.ranWith.expected);
    comparisons.set(o, cmp);
  }
  return cmp.pass ? { kind: 'pass', label: 'Passed', tone: 'ok', cmp } : { kind: 'fail', label: 'Wrong answer', tone: 'error', cmp };
}

/** While a case runs or waits its turn, a small spinner after its name; its result colours the tab. */
export function caseMark(kind: VerdictKind): HTMLElement | null {
  return kind === 'running'
    ? h('span', { class: 'case-mark', attrs: { 'aria-hidden': 'true' } }, [h('span', { class: 'runs-spinner' })])
    : null;
}

/** The pass summary next to the case tabs ("3/4 passed · 1 not run", or the run's progress). */
export function summaryText(e: FileCases, run: RunState): string {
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
  return parts.join(' · ');
}

/** The summary's tooltip: the slowest time and the most memory of the last results. */
export function summaryDetail(e: FileCases): string {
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

export function summaryTone(e: FileCases): string {
  if (e.compile?.failure) return 'error';
  const vs = e.cases.map((c) => verdictOf(e.outcomes.get(c.id)).kind);
  if (vs.some((k) => k === 'fail' || k === 'error')) return 'error';
  if (vs.some((k) => k === 'pass')) return 'ok';
  return '';
}
