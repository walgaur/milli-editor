import { describe, expect, it, vi } from 'vitest';

vi.mock('../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/client')>()),
  getTestCases: async () => ({ path: 'a.py', cases: [{ id: '1', input: 'x', expected: '' }], version: 'v1', file: '' }),
}));

const { caseOutput, caseRunStarted, caseStarted, closeFileCases, ensureCases, fileCases } = await import('./testcases');

describe('closeFileCases', () => {
  it("drops a closed file's case output, keeping its cases", async () => {
    await ensureCases('a.py');
    caseRunStarted('a.py', ['1']);
    caseStarted('a.py', '1');
    caseOutput('a.py', '1', 'stdout', 'a lot of output\n');
    expect(fileCases('a.py')?.outcomes.size).toBe(1);
    closeFileCases('a.py');
    expect(fileCases('a.py')?.outcomes.size).toBe(0);
    expect(fileCases('a.py')?.compile).toBeNull();
    expect(fileCases('a.py')?.cases.map((c) => c.input)).toEqual(['x']);
  });
});
