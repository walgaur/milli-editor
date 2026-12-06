// Per-file test cases (I/O tab, test case mode). Cases live in the server's data folder and
// are loaded when a file is shown, saved ~0.5 s after an edit. Run results (outputs) are
// kept here in memory only. Keys are workspace-relative paths, like tabs.
import * as api from '../api/client';
import { ErrorCode, MAX_TEST_CASE_BYTES, MAX_TEST_CASES, type OutputStream, type RunResult, type TestCase } from '../api/types';
import { isWithin, replacePrefix } from '../util/paths';
import { showToast } from './appState';
import { stdinOf } from './stdin';

export type OutputSegment = { stream: Exclude<OutputStream, 'compile'>; data: string };

/** One case's last run. */
export interface CaseOutcome {
  state: 'queued' | 'running' | 'done';
  result: RunResult | null;
  /** stdout and stderr in the order they arrived. */
  segments: OutputSegment[];
  stdout: string;
}

/** The compile step of a file's last case run. */
export interface CompileOutcome {
  output: string;
  /** compile_error, toolchain_missing, … ; null while running or when it compiled. */
  failure: RunResult | null;
}

export interface FileCases {
  status: 'loading' | 'ready';
  cases: TestCase[];
  selected: string;
  outcomes: Map<string, CaseOutcome>;
  compile: CompileOutcome | null;
  /** Ids of cases over the size limit (not saved until they fit). */
  tooLarge: Set<string>;
}

export type CasesChange =
  | { kind: 'cases'; path: string } // list, selection, content or outcome status changed
  | { kind: 'output'; path: string; id: string; segment: OutputSegment } // live output
  | { kind: 'compile'; path: string; data: string }; // live compiler output

const files = new Map<string, FileCases>();
const listeners = new Set<(change: CasesChange) => void>();
const pendingSaves = new Map<string, ReturnType<typeof setTimeout>>();
const SAVE_DELAY = 500;

export function onCasesChange(listener: (change: CasesChange) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function emit(change: CasesChange): void {
  for (const l of listeners) l(change);
}

function changed(path: string): void {
  emit({ kind: 'cases', path });
}

export function fileCases(path: string): FileCases | undefined {
  return files.get(path);
}

let idSeq = 0;
function newId(): string {
  return `${Date.now().toString(36)}${(++idSeq).toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

function emptyCase(input = ''): TestCase {
  return { id: newId(), input, expected: '' };
}

/**
 * Loads a file's cases (once). A file without cases starts with one case holding the
 * current STDIN text, so turning test cases on mid-problem keeps the input.
 */
export async function ensureCases(path: string): Promise<FileCases> {
  const existing = files.get(path);
  if (existing) return existing;
  const entry: FileCases = {
    status: 'loading',
    cases: [],
    selected: '',
    outcomes: new Map(),
    compile: null,
    tooLarge: new Set(),
  };
  files.set(path, entry);
  changed(path);
  let cases: TestCase[] = [];
  try {
    cases = (await api.getTestCases(path)).cases;
  } catch {
    // Unreadable means "no cases yet".
  }
  if (files.get(path) !== entry) return files.get(path) ?? entry; // dropped meanwhile
  if (cases.length === 0) {
    cases = [emptyCase(stdinOf(path))];
    if (cases[0].input) scheduleSave(path);
  }
  entry.cases = cases;
  entry.selected = cases[0].id;
  entry.status = 'ready';
  changed(path);
  return entry;
}

function ready(path: string): FileCases | undefined {
  const entry = files.get(path);
  return entry?.status === 'ready' ? entry : undefined;
}

export function selectCase(path: string, id: string): void {
  const entry = ready(path);
  if (!entry || entry.selected === id || !entry.cases.some((c) => c.id === id)) return;
  entry.selected = id;
  changed(path);
}

/** Adds an empty case (or a copy of `copyOf`) after the selected one and selects it. */
export function addCase(path: string, copyOf?: string): void {
  const entry = ready(path);
  if (!entry) return;
  if (entry.cases.length >= MAX_TEST_CASES) {
    showToast(`A file can have at most ${MAX_TEST_CASES} test cases.`);
    return;
  }
  const source = copyOf ? entry.cases.find((c) => c.id === copyOf) : undefined;
  const c = source ? { ...source, id: newId() } : emptyCase();
  const at = source ? entry.cases.indexOf(source) + 1 : entry.cases.length;
  entry.cases.splice(at, 0, c);
  entry.selected = c.id;
  if (source && entry.tooLarge.has(source.id)) entry.tooLarge.add(c.id);
  scheduleSave(path);
  changed(path);
}

/** Deletes a case; deleting the only case leaves one empty case. */
export function deleteCase(path: string, id: string): void {
  const entry = ready(path);
  if (!entry) return;
  const i = entry.cases.findIndex((c) => c.id === id);
  if (i < 0) return;
  entry.cases.splice(i, 1);
  entry.outcomes.delete(id);
  entry.tooLarge.delete(id);
  if (entry.cases.length === 0) entry.cases.push(emptyCase());
  if (entry.selected === id) entry.selected = entry.cases[Math.min(i, entry.cases.length - 1)].id;
  scheduleSave(path);
  changed(path);
}

/** Edits a case's input or expected output (saved shortly after). */
export function updateCase(path: string, id: string, patch: Partial<Pick<TestCase, 'input' | 'expected'>>): void {
  const entry = ready(path);
  const c = entry?.cases.find((x) => x.id === id);
  if (!entry || !c) return;
  Object.assign(c, patch);
  const wasTooLarge = entry.tooLarge.has(id);
  const tooLarge = byteLength(c.input) + byteLength(c.expected) > MAX_TEST_CASE_BYTES;
  if (tooLarge) entry.tooLarge.add(id);
  else entry.tooLarge.delete(id);
  scheduleSave(path);
  if (tooLarge !== wasTooLarge || 'expected' in patch) changed(path); // expected edits re-check the verdict
}

const encoder = new TextEncoder();
function byteLength(s: string): number {
  // Cheap upper bound first: UTF-16 length * 3 bounds the UTF-8 size.
  return s.length * 3 <= MAX_TEST_CASE_BYTES ? s.length : encoder.encode(s).length;
}

export function caseTooLarge(path: string, id: string): boolean {
  return files.get(path)?.tooLarge.has(id) ?? false;
}

// ---------------------------------------------------------------- saving

function scheduleSave(path: string): void {
  clearTimeout(pendingSaves.get(path));
  pendingSaves.set(
    path,
    setTimeout(() => void save(path), SAVE_DELAY),
  );
}

async function save(path: string): Promise<void> {
  pendingSaves.delete(path);
  const entry = ready(path);
  if (!entry || entry.tooLarge.size > 0) return; // too large: kept here until it fits
  try {
    await api.saveTestCases({ path, cases: entry.cases.map(({ id, input, expected }) => ({ id, input, expected })) });
  } catch (err) {
    if (api.isApiError(err, ErrorCode.CaseTooLarge)) return;
    if (api.isApiError(err, ErrorCode.InvalidPath) || api.isApiError(err, ErrorCode.NotFound)) return;
    showToast(`Couldn't keep the test cases: ${api.errorMessage(err)}`);
  }
}

/** Saves every pending edit now (before closing a tab, renaming or switching folders). */
export async function flushCaseSaves(prefix?: string): Promise<void> {
  const paths = [...pendingSaves.keys()].filter((p) => prefix === undefined || isWithin(p, prefix));
  await Promise.all(
    paths.map((p) => {
      clearTimeout(pendingSaves.get(p));
      return save(p);
    }),
  );
}

/** Saves a file's pending edits now (its tab is closing); the cases stay loaded. */
export function flushFileCases(path: string): void {
  if (pendingSaves.has(path)) void flushCaseSaves(path);
}

/** Forgets cases at or under `path` (deleted: the server dropped them too). */
export function forgetCases(path: string): void {
  for (const p of [...files.keys()]) {
    if (!isWithin(p, path)) continue;
    clearTimeout(pendingSaves.get(p));
    pendingSaves.delete(p);
    files.delete(p);
    changed(p);
  }
}

/** Re-keys loaded cases after a rename (the server moved the saved ones). */
export function renameCases(from: string, to: string): void {
  for (const [p, entry] of [...files.entries()]) {
    if (!isWithin(p, from)) continue;
    files.delete(p);
    files.set(replacePrefix(p, from, to), entry);
  }
}

/** Forgets everything (another folder was opened). */
export function resetCases(): void {
  for (const t of pendingSaves.values()) clearTimeout(t);
  pendingSaves.clear();
  files.clear();
}

// ---------------------------------------------------------------- runs

/** A case run starts: the given cases are queued, their old outcomes dropped. */
export function caseRunStarted(path: string, ids: string[]): void {
  const entry = files.get(path);
  if (!entry) return;
  entry.compile = { output: '', failure: null };
  for (const id of ids) entry.outcomes.set(id, { state: 'queued', result: null, segments: [], stdout: '' });
  changed(path);
}

export function caseCompileOutput(path: string, data: string): void {
  const entry = files.get(path);
  if (!entry?.compile) return;
  entry.compile.output += data;
  emit({ kind: 'compile', path, data });
}

export function caseStarted(path: string, id: string): void {
  const o = files.get(path)?.outcomes.get(id);
  if (!o) return;
  o.state = 'running';
  changed(path);
}

export function caseOutput(path: string, id: string, stream: OutputStream, data: string): void {
  const o = files.get(path)?.outcomes.get(id);
  if (!o || stream === 'compile') return;
  const last = o.segments[o.segments.length - 1];
  if (last && last.stream === stream) last.data += data;
  else o.segments.push({ stream, data });
  if (stream === 'stdout') o.stdout += data;
  emit({ kind: 'output', path, id, segment: { stream, data } });
}

export function caseFinished(path: string, id: string, result: RunResult): void {
  const o = files.get(path)?.outcomes.get(id);
  if (!o) return;
  o.state = 'done';
  o.result = result;
  changed(path);
}

/**
 * The run ended. A failed compile (or a run that never started) is recorded; cases that
 * didn't get to run lose their "queued" mark, and a case cut off by Stop shows Stopped.
 */
export function caseRunFinished(path: string, result: RunResult): void {
  const entry = files.get(path);
  if (!entry) return;
  const ranNothing = [...entry.outcomes.values()].every((o) => o.state === 'queued');
  if (entry.compile && result.status !== 'success' && result.status !== 'stopped' && ranNothing) {
    entry.compile.failure = result;
  }
  for (const [id, o] of entry.outcomes) {
    if (o.state === 'queued') entry.outcomes.delete(id);
    else if (o.state === 'running') {
      o.state = 'done';
      o.result = {
        ...result,
        status: 'stopped',
        exitCode: null,
        runTimeMs: null,
        peakMemoryBytes: null,
        peakMemoryAtMost: false,
        compileTimeMs: null,
        message: '',
      };
    }
  }
  changed(path);
}
