import { describe, expect, it, vi } from 'vitest';

vi.mock('../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/client')>()),
  getTestCases: async () => ({
    path: 'a.py',
    cases: [
      { id: '1', input: 'x', expected: '' },
      { id: '2', input: 'y', expected: '' },
    ],
    version: 'v1',
    file: '',
  }),
  saveTestCases: async () => ({ version: 'v2' }),
}));

const {
  caseFinished,
  caseOutput,
  caseRunFinished,
  caseRunStarted,
  caseStarted,
  deleteCase,
  ensureCases,
  fileCases,
  resetCases,
  updateCase,
} = await import('./testcases');
const { store } = await import('./appState');
const { localResult } = await import('./runEvents');
const { fileClosed, fileDeleted, fileMoved } = await import('./files');

describe('test cases follow their file', () => {
  it("drops a closed file's case output, keeping its cases", async () => {
    await ensureCases('a.py');
    caseRunStarted('a.py', ['1']);
    caseStarted('a.py', '1');
    caseOutput('a.py', '1', 'stdout', 'a lot of output\n');
    expect(fileCases('a.py')?.outcomes.size).toBe(1);
    fileClosed('a.py');
    expect(fileCases('a.py')?.outcomes.size).toBe(0);
    expect(fileCases('a.py')?.compile).toBeNull();
    expect(fileCases('a.py')?.cases.map((c) => c.input)).toEqual(['x', 'y']);
  });

  it('moves with a rename and goes with a delete', async () => {
    await ensureCases('dir/c.py');
    fileMoved('dir', 'lib');
    expect(fileCases('dir/c.py')).toBeUndefined();
    expect(fileCases('lib/c.py')?.cases.length).toBe(2);
    fileDeleted('lib');
    expect(fileCases('lib/c.py')).toBeUndefined();
  });
});

describe('a run that fails to compile', () => {
  it('says so when one case is run again, and keeps the other results', async () => {
    await ensureCases('e.cpp');
    caseRunStarted('e.cpp', ['1', '2']);
    for (const id of ['1', '2']) {
      caseStarted('e.cpp', id);
      caseFinished('e.cpp', id, localResult('success', ''));
    }
    caseRunFinished('e.cpp', localResult('success', ''));
    expect(fileCases('e.cpp')?.compile?.failure).toBeNull();

    caseRunStarted('e.cpp', ['2']);
    caseRunFinished('e.cpp', localResult('compile_error', ''));
    expect(fileCases('e.cpp')?.compile?.failure?.status).toBe('compile_error');
    expect(fileCases('e.cpp')?.outcomes.get('1')?.result?.status).toBe('success');
    expect(fileCases('e.cpp')?.outcomes.has('2')).toBe(false);
  });
});

describe('deleting a case', () => {
  const inputs = (path: string) => fileCases(path)?.cases.map((c) => c.input);
  const notes = () => store.get().toasts;

  it('can be undone: it goes back to its place, with its result, and is picked', async () => {
    await ensureCases('u.py');
    caseRunStarted('u.py', ['1']);
    caseStarted('u.py', '1');
    caseFinished('u.py', '1', localResult('success', ''));
    deleteCase('u.py', '1');
    expect(inputs('u.py')).toEqual(['y']);
    expect(notes().map((t) => t.message)).toEqual(['Case 1 deleted']);
    fileMoved('u.py', 'v.py'); // renamed meanwhile
    notes()[0].action?.run();
    expect(inputs('v.py')).toEqual(['x', 'y']);
    expect(fileCases('v.py')?.selected).toBe('1');
    expect(fileCases('v.py')?.outcomes.get('1')?.result?.status).toBe('success');
    resetCases();
    store.set({ toasts: [] });
  });

  it('each deletion has its own Undo, also when they say the same', async () => {
    await ensureCases('w.py');
    deleteCase('w.py', '1');
    deleteCase('w.py', '2'); // it's the first one now, and the only one
    updateCase('w.py', fileCases('w.py')?.cases[0].id ?? '', { input: 'z' });
    deleteCase('w.py', fileCases('w.py')?.cases[0].id ?? '');
    expect(notes().map((t) => t.message)).toEqual(['Case 1 deleted', 'Case cleared', 'Case cleared']);
    notes()[1].action?.run();
    expect(inputs('w.py')).toEqual(['y', '']); // the empty one is the last clearing's, not this one's
    notes()[2].action?.run();
    notes()[0].action?.run();
    expect(inputs('w.py')).toEqual(['x', 'z', 'y']);
    store.set({ toasts: [] });
  });

  it('asks nothing for an empty case, and the Undo goes when its file does', async () => {
    await ensureCases('x.py');
    updateCase('x.py', '2', { input: '' });
    deleteCase('x.py', '2');
    expect(notes()).toEqual([]);
    deleteCase('x.py', '1');
    expect(notes()).toHaveLength(1);
    fileDeleted('x.py');
    expect(notes()).toEqual([]);
  });
});
