import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TestCase } from '../api/types';

// A fake server whose deletes fail (no permission, say), and that records saved cases.
const server = vi.hoisted(() => ({ savedCases: [] as { path: string; cases: TestCase[] }[], deleteFails: true }));

vi.mock('../api/client', async (importOriginal) => {
  const real = await importOriginal<typeof import('../api/client')>();
  return {
    ...real,
    getTestCases: async () => ({ path: 'a.py', cases: [{ id: '1', input: '', expected: '' }], version: 'v1', file: '' }),
    saveTestCases: async (req: { path: string; cases: TestCase[] }) => {
      server.savedCases.push({ path: req.path, cases: req.cases });
      return { version: `v${server.savedCases.length + 1}` };
    },
    deleteEntry: async () => {
      if (server.deleteFails) throw new real.ApiError(403, 'forbidden', 'Permission denied');
    },
    getTree: async () => ({ path: '', entries: [] }),
  };
});

const { ensureCases, updateCase, fileCases } = await import('./testcases');
const { deleteEntry } = await import('./workspace');

describe('deleteEntry', () => {
  beforeEach(() => {
    server.savedCases = [];
  });

  it('keeps test case edits when the delete fails', async () => {
    await ensureCases('a.py');
    updateCase('a.py', '1', { input: 'typed just now' }); // saved after a pause
    await expect(deleteEntry('a.py')).rejects.toThrow('Permission denied');
    expect(server.savedCases.at(-1)?.cases[0].input).toBe('typed just now');
    expect(fileCases('a.py')?.cases[0].input).toBe('typed just now');
  });
});
