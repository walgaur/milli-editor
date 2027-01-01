// Following runs: what a program prints and how it ends belongs to the file it was started
// from, whatever is open, renamed or closed meanwhile; and one program runs at a time.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { type Language, MAX_TEST_CASES, type RunEvent, type RunResult } from '../api/types';
import type { FakeServer } from '../testing/fakeServer';

const server = vi.hoisted(() => ({ fake: undefined as unknown as FakeServer }));
/** What's on screen (null: what the layout says). */
const screen = vi.hoisted(() => ({ panels: null as string[] | null }));
vi.mock('./panels', async (importOriginal) => {
  const real = await importOriginal<typeof import('./panels')>();
  return { visiblePanels: () => (screen.panels ? new Set(screen.panels) : real.visiblePanels()) };
});
vi.mock('../api/client', async (importOriginal) => {
  const { FakeServer } = await import('../testing/fakeServer');
  server.fake = new FakeServer();
  return server.fake.client(await importOriginal<typeof import('../api/client')>());
});

const { runningPath, runOf, setLayout, store } = await import('./appState');
const { setEditedContent } = await import('./documents');
const { runActive, runOneCase, sendInput, stopRun, toggleRun } = await import('./run');
const { dispatchRunEvent, localResult } = await import('./runEvents');
const { outputOf } = await import('./runOutput');
const { setStdin, stdinOf } = await import('./stdin');
const { activateFile, closeFile, openFile } = await import('./codeFiles');
const { ensureCases, fileCases, pickedCaseAt, resetCases, selectCase } = await import('./testcases');
const { renameEntry } = await import('./workspace');

const ws = { root: '/w', name: 'w', sep: '/', temporary: false, prompt: false, missing: '', home: '/h', recent: [] };
const python: Language = {
  id: 'python',
  name: 'Python',
  kind: 'interpreted',
  extensions: ['.py'],
  available: true,
  versions: [],
  selected: '',
} as unknown as Language;

const tick = () => new Promise((r) => setTimeout(r));
const runs = () => server.fake.runs;
const requests = () => runs().map((r) => r.request);
/** An event of the run started last, or of the one named. */
const send = (event: RunEvent, run = runs().at(-1)?.id ?? '') => dispatchRunEvent({ ...event, run });
const ends = (run?: string) => send({ type: 'result', result: localResult('success', '') }, run);
const printed = (path: string, panel: 'input' | 'console' = 'input') => outputOf(path, panel).chunks.map((c) => `${c.stream}:${c.data}`);
const start = async (path: string) => {
  activateFile(path);
  void runActive();
  await tick();
};
const note = () => store.get().toasts.at(-1);

beforeEach(async () => {
  for (const path of Object.keys(store.get().runs)) stopRun(path);
  screen.panels = null;
  resetCases();
  server.fake.runs = [];
  server.fake.files = new Map([
    ['a.py', 'print("a")'],
    ['b.py', 'print("b")'],
    ['notes', 'text'],
  ]);
  server.fake.cases = new Map();
  store.set({ workspace: ws, languages: [python], files: [], activePath: null, runs: {}, toasts: [] });
  setLayout({ ioMode: 'io', testCases: false });
  for (const path of ['a.py', 'b.py']) {
    setStdin(path, '');
    await openFile(path);
  }
});

describe('a run', () => {
  it('is followed to its end, with what it prints', async () => {
    setStdin('a.py', '5 6');
    await start('a.py');
    expect(requests()).toMatchObject([{ path: 'a.py', language: 'python', content: 'print("a")', stdin: '5 6', interactive: false }]);
    expect(runOf('a.py')).toMatchObject({ running: true, result: null });
    send({ type: 'started', id: runs()[0].id });
    send({ type: 'phase', phase: 'running' });
    expect(runOf('a.py')).toMatchObject({ runId: runs()[0].id, phase: 'running' });
    send({ type: 'output', stream: 'stdout', data: 'one\n' });
    send({ type: 'output', stream: 'stdout', data: 'two\n' });
    send({ type: 'output', stream: 'stderr', data: 'oh\n' });
    ends();
    await tick();
    expect(printed('a.py')).toEqual(['stdout:one\ntwo\n', 'stderr:oh\n']);
    expect(runOf('a.py')).toMatchObject({ running: false, runId: null, result: { status: 'success' } });
    expect(outputOf('a.py', 'input').last?.result?.status).toBe('success');
  });

  it('runs what the editor shows, not what was saved', async () => {
    setEditedContent('a.py', 'print("edited")');
    await start('a.py');
    expect(requests()[0].content).toBe('print("edited")');
  });

  it('stays with its file when another one is looked at', async () => {
    await start('a.py');
    activateFile('b.py');
    send({ type: 'output', stream: 'stdout', data: 'from a' });
    ends();
    await tick();
    expect(printed('a.py')).toEqual(['stdout:from a']);
    expect(printed('b.py')).toEqual([]);
    expect(runOf('b.py').result).toBeNull();
  });

  it("starts with the last run's output gone", async () => {
    await start('a.py');
    send({ type: 'output', stream: 'stdout', data: 'first' });
    ends();
    await tick();
    await start('a.py');
    expect(printed('a.py')).toEqual([]);
  });

  it('that could not be started says why', async () => {
    server.fake.fail('startRun', new Error('no room'));
    await start('a.py');
    expect(runOf('a.py')).toMatchObject({ running: false, result: { status: 'internal_error', message: 'no room' } });
    expect(runningPath()).toBeNull();
  });

  it('of a file with no language asks for one and starts nothing', async () => {
    await openFile('notes');
    await start('notes');
    expect(runs()).toEqual([]);
    expect(runOf('notes').needsLanguage).toBe(true);
  });
});

describe('Stop', () => {
  it('ends it on both sides, and what still arrives is dropped', async () => {
    await start('a.py');
    send({ type: 'output', stream: 'stdout', data: 'before' });
    toggleRun();
    await tick();
    expect(runs()[0].stopped).toBe(true);
    expect(runOf('a.py')).toMatchObject({ running: false, result: { status: 'stopped' } });
    send({ type: 'output', stream: 'stdout', data: 'after' });
    ends();
    await tick();
    expect(printed('a.py')).toEqual(['stdout:before']);
    expect(runOf('a.py').result?.status).toBe('stopped');
  });

  it("before the server answered: the run that starts then doesn't go on", async () => {
    const release = server.fake.hold('startRun');
    await start('a.py');
    toggleRun();
    await start('a.py'); // pressed again at once: a new one
    release();
    await tick();
    const states = Object.fromEntries(runs().map((r) => [r.id, r.stopped]));
    expect(Object.values(states).sort()).toEqual([false, true]);
    expect(runOf('a.py').running).toBe(true);
  });
});

describe('one program at a time', () => {
  it('another file says which one is running, and can stop it and run', async () => {
    await start('a.py');
    await start('b.py');
    expect(runs()).toHaveLength(1);
    expect(note()).toMatchObject({ message: 'a.py is still running.', action: { label: 'Stop it and run' } });
    activateFile('a.py');
    note()?.action?.run();
    await tick();
    expect(runs()[0].stopped).toBe(true);
    expect(requests()[1].path).toBe('b.py');
    expect(store.get().activePath).toBe('b.py');
    expect(runningPath()).toBe('b.py');
  });

  it('the note goes when that program ends by itself', async () => {
    await start('a.py');
    await start('b.py');
    ends(runs()[0].id);
    await tick();
    expect(store.get().toasts).toEqual([]);
  });
});

describe('while it runs', () => {
  it('its file can be renamed: the rest goes to the new name', async () => {
    setStdin('a.py', '5 6');
    await start('a.py');
    send({ type: 'output', stream: 'stdout', data: 'one ' });
    await renameEntry('a.py', 'c.py');
    send({ type: 'output', stream: 'stdout', data: 'two' });
    ends();
    await tick();
    expect(printed('c.py')).toEqual(['stdout:one two']);
    expect(runOf('c.py')).toMatchObject({ running: false, path: 'c.py', result: { status: 'success' } });
    expect(store.get().runs['a.py']).toBeUndefined();
    expect(stdinOf('c.py')).toBe('5 6');
  });

  it('closing its file stops it and forgets what it printed', async () => {
    await start('a.py');
    send({ type: 'output', stream: 'stdout', data: 'one' });
    expect(await closeFile('a.py')).toBe(true);
    await tick();
    expect(runs()[0].stopped).toBe(true);
    expect(store.get().runs['a.py']).toBeUndefined();
    expect(printed('a.py')).toEqual([]);
  });
});

describe('what a run is given', () => {
  it('Console keeps its input open for what is typed', async () => {
    setLayout({ ioMode: 'console' });
    setStdin('a.py', 'not this');
    await start('a.py');
    expect(requests()[0]).toMatchObject({ interactive: true, stdin: '' });
    send({ type: 'started', id: runs()[0].id });
    sendInput('a.py', '5\n');
    expect(printed('a.py', 'console')).toEqual(['input:5\n']);
    expect(printed('a.py', 'input')).toEqual([]);
  });

  it('Tests gives it every case, and each result to its case', async () => {
    const cases = ['one', 'two', 'three'].map((input, i) => ({ id: `${i}`, input, expected: '' }));
    server.fake.cases.set('a.py', cases);
    setLayout({ testCases: true });
    await start('a.py');
    expect(requests()[0]).toMatchObject({ cases: ['one', 'two', 'three'], stdin: '' });
    send({ type: 'caseStart', case: 1 });
    send({ type: 'output', stream: 'stdout', data: 'two out', case: 1 });
    send({ type: 'caseResult', case: 1, result: localResult('runtime_error', 'bad') });
    const ids = fileCases('a.py')?.cases.map((c) => c.id) ?? [];
    const result = (at: number) => fileCases('a.py')?.outcomes.get(ids[at])?.result?.status;
    expect([result(0), result(1), result(2)]).toEqual([undefined, 'runtime_error', undefined]);
    expect(printed('a.py')).toEqual([]); // not Input's
    stopRun('a.py');
    await tick();
    expect(runOf('a.py').result?.status).toBe('stopped');
  });

  it('one case alone', async () => {
    server.fake.cases.set(
      'a.py',
      ['one', 'two'].map((input, i) => ({ id: `${i}`, input, expected: '' })),
    );
    activateFile('a.py');
    await ensureCases('a.py');
    void runOneCase(fileCases('a.py')?.cases[1].id ?? '');
    await tick();
    expect(requests()[0].cases).toEqual(['two']);
  });
});

describe('Input and the cases in one run', () => {
  const inputs = ['one', 'two'];
  const given = (values: string[]) =>
    server.fake.cases.set(
      'a.py',
      values.map((input, i) => ({ id: `${i}`, input, expected: '' })),
    );
  const outcome = (at: number) => {
    const entry = fileCases('a.py');
    return entry?.outcomes.get(entry.cases[at].id);
  };
  const shownInInput = () => outputOf('a.py', 'input').last?.result;
  const result = (status: RunResult['status']) => localResult(status, '');
  beforeEach(() => {
    screen.panels = ['input', 'tests'];
    given(inputs);
    setStdin('a.py', '5 6');
  });

  it('sends the Input box first, and gives each its own output and result', async () => {
    await start('a.py');
    expect(requests()[0]).toMatchObject({ cases: ['5 6', 'one', 'two'], stdin: '', interactive: false });
    send({ type: 'output', stream: 'compile', data: 'careful' });
    send({ type: 'caseStart', case: 0 });
    send({ type: 'output', stream: 'stdout', data: 'eleven', case: 0 });
    send({ type: 'caseResult', case: 0, result: { ...result('time_limit_exceeded'), runTimeMs: 5000 } });
    send({ type: 'caseStart', case: 1 });
    // Input has its own ending while the cases go on.
    expect(shownInInput()).toMatchObject({ status: 'time_limit_exceeded', runTimeMs: 5000 });
    expect(runOf('a.py').running).toBe(true);
    expect(outcome(0)?.state).toBe('running');
    send({ type: 'output', stream: 'stdout', data: 'first', case: 1 });
    send({ type: 'caseResult', case: 1, result: result('success') });
    send({ type: 'caseResult', case: 2, result: result('success') });
    send({ type: 'result', result: { ...result('success'), compileTimeMs: 120 } });
    await tick();
    expect(printed('a.py')).toEqual(['compile:careful', 'stdout:eleven']);
    expect(fileCases('a.py')?.compile?.output).toBe('careful');
    expect(outcome(0)).toMatchObject({ state: 'done', stdout: 'first' });
    expect(shownInInput()).toMatchObject({ status: 'time_limit_exceeded', runTimeMs: 5000, compileTimeMs: 120 });
  });

  it('a compile error shows in both', async () => {
    await start('a.py');
    send({ type: 'output', stream: 'compile', data: 'bad code' });
    send({ type: 'result', result: result('compile_error') });
    await tick();
    expect(shownInInput()?.status).toBe('compile_error');
    expect(fileCases('a.py')?.compile).toMatchObject({ output: 'bad code', failure: { status: 'compile_error' } });
  });

  it('Stop leaves what was done, and marks the rest', async () => {
    await start('a.py');
    send({ type: 'caseResult', case: 0, result: result('success') });
    send({ type: 'caseStart', case: 1 });
    stopRun('a.py');
    await tick();
    expect(shownInInput()?.status).toBe('success');
    expect(outcome(0)?.result?.status).toBe('stopped');
    expect(outcome(1)).toBeUndefined();
    await start('a.py');
    stopRun('a.py');
    await tick();
    expect(shownInInput()?.status).toBe('stopped');
  });

  it('runs a full set of cases and the Input box', async () => {
    given(Array.from({ length: MAX_TEST_CASES }, (_, i) => `${i}`));
    await start('a.py');
    expect(requests()[0].cases).toHaveLength(MAX_TEST_CASES + 1);
    send({ type: 'output', stream: 'stdout', data: 'last', case: MAX_TEST_CASES });
    expect(outcome(MAX_TEST_CASES - 1)?.stdout).toBe('last');
  });

  it('leaves an empty Input out', async () => {
    setStdin('a.py', '');
    await start('a.py');
    expect(requests()[0].cases).toEqual(inputs);
  });

  it('runs Input alone when the file has no cases', async () => {
    given([]);
    setStdin('a.py', '');
    await start('a.py');
    expect(requests()[0].cases).toBeUndefined();
    expect(requests()[0].stdin).toBe('');
  });
});

describe('the case shown after a run of them all', () => {
  const ending = async (results: RunResult['status'][], pick: number) => {
    server.fake.cases.set(
      'a.py',
      results.map((_, i) => ({ id: `${i}`, input: `${i}`, expected: '' })),
    );
    setLayout({ testCases: true });
    await ensureCases('a.py');
    selectCase('a.py', fileCases('a.py')?.cases[pick].id ?? '');
    await start('a.py');
    for (const [i, status] of results.entries()) send({ type: 'caseResult', case: i, result: localResult(status, '') });
    ends();
    await tick();
    return pickedCaseAt('a.py');
  };

  it('is the first that failed, when the picked one passed', async () => {
    expect(await ending(['success', 'runtime_error', 'runtime_error'], 0)).toBe(1);
  });

  it('stays when it failed itself, or when none did', async () => {
    expect(await ending(['success', 'runtime_error', 'runtime_error'], 2)).toBe(2);
    resetCases();
    expect(await ending(['success', 'success'], 1)).toBe(1);
  });
});

describe('a run that waits for its cases', () => {
  it("doesn't start beside the one another file started meanwhile", async () => {
    setLayout({ testCases: true });
    const release = server.fake.hold('getTestCases');
    await start('a.py');
    setLayout({ ioMode: 'console' });
    await start('b.py');
    expect(requests().map((r) => r.path)).toEqual(['b.py']);
    setLayout({ ioMode: 'io' });
    release();
    await tick();
    expect(requests().map((r) => r.path)).toEqual(['b.py']);
    expect(note()).toMatchObject({ message: 'b.py is still running.', action: { label: 'Stop it and run' } });
    note()?.action?.run();
    await tick();
    expect(requests().map((r) => r.path)).toEqual(['b.py', 'a.py']);
    expect(runningPath()).toBe('a.py');
  });
});

it("a stopped run that hadn't started doesn't clear the next one's cases", async () => {
  server.fake.cases.set(
    'a.py',
    ['one', 'two'].map((input, i) => ({ id: `${i}`, input, expected: '' })),
  );
  setLayout({ testCases: true });
  const release = server.fake.hold('startRun');
  await start('a.py');
  stopRun('a.py');
  await start('a.py');
  const outcomes = () => fileCases('a.py')?.outcomes.size;
  expect(outcomes()).toBe(2);
  release();
  await tick();
  expect(outcomes()).toBe(2);
});
