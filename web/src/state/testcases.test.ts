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
}));

const { caseFinished, caseOutput, caseRunFinished, caseRunStarted, caseStarted, ensureCases, fileCases } = await import('./testcases');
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
