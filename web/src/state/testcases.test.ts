import { describe, expect, it, vi } from 'vitest';

vi.mock('../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/client')>()),
  getTestCases: async () => ({ path: 'a.py', cases: [{ id: '1', input: 'x', expected: '' }], version: 'v1', file: '' }),
}));

const { caseOutput, caseRunStarted, caseStarted, ensureCases, fileCases } = await import('./testcases');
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
    expect(fileCases('a.py')?.cases.map((c) => c.input)).toEqual(['x']);
  });

  it('moves with a rename and goes with a delete', async () => {
    await ensureCases('dir/c.py');
    fileMoved('dir', 'lib');
    expect(fileCases('dir/c.py')).toBeUndefined();
    expect(fileCases('lib/c.py')?.cases.length).toBe(1);
    fileDeleted('lib');
    expect(fileCases('lib/c.py')).toBeUndefined();
  });
});
