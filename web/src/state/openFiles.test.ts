// The open files as a set: which one is shown after a close, what a rename keeps, and what a
// reload brings back.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FakeServer } from '../testing/fakeServer';
import { noFiles } from '../testing/noFiles';

const server = vi.hoisted(() => ({ fake: undefined as unknown as FakeServer }));
vi.mock('../api/client', async (importOriginal) => {
  const { FakeServer } = await import('../testing/fakeServer');
  server.fake = new FakeServer();
  return server.fake.client(await importOriginal<typeof import('../api/client')>());
});

const { fileAt, store } = await import('./appState');
const { getContent, setEditedContent } = await import('./documents');
const { setPrompts } = await import('./prompts');
const { flushOpenFiles, initReopen, restoreOpenFiles } = await import('./reopen');
const { setStdin, stdinOf } = await import('./stdin');
const { activateFile, closeAllFiles, closeFile, closeFiles, openFile, saveFile } = await import('./codeFiles');
const { ensureCases, fileCases, pickCaseAt, pickedCaseAt, resetCases } = await import('./testcases');
const { renameEntry } = await import('./workspace');
await import('./run'); // STDIN follows renames

const ws = { root: '/w', name: 'w', sep: '/', temporary: false, prompt: false, missing: '', home: '/h', recent: [] };
const names = ['a.py', 'b.py', 'src/c.py', 'src/d.py'];
const open = () => store.get().files.map((f) => f.path);
const shown = () => store.get().activePath;

initReopen();
setPrompts({ saveChanges: async () => 'discard', replaceFiles: async () => false, loseUnsaved: async () => true });

beforeEach(async () => {
  resetCases();
  for (const n of names) setStdin(n, '');
  server.fake.files = new Map(names.map((n) => [n, n]));
  server.fake.stdin = new Map();
  server.fake.cases = new Map();
  store.set({ workspace: ws, ...noFiles(), openFiles: {}, toasts: [] });
  await restoreOpenFiles(ws);
  for (const n of names) await openFile(n);
  await flushOpenFiles();
  server.fake.patches = [];
});

describe('closing', () => {
  it('the one shown brings the next one forward, or the last if there is none', async () => {
    activateFile('b.py');
    await closeFile('b.py');
    expect(shown()).toBe('src/c.py');
    await closeFile('src/c.py');
    expect(shown()).toBe('src/d.py');
    await closeFile('src/d.py');
    expect(shown()).toBe('a.py');
    await closeFile('a.py');
    expect(shown()).toBeNull();
  });

  it('another one leaves what is shown', async () => {
    activateFile('b.py');
    await closeFiles(['a.py', 'src/d.py']);
    expect(open()).toEqual(['b.py', 'src/c.py']);
    expect(shown()).toBe('b.py');
  });

  it('drops edits that were not to be saved, and the file opens again as it is on disk', async () => {
    setEditedContent('a.py', 'edited');
    expect(await closeAllFiles()).toBe(true);
    expect(open()).toEqual([]);
    await openFile('a.py');
    expect(getContent('a.py')).toBe('a.py');
    expect(fileAt('a.py')?.dirty).toBe(false);
  });
});

it('opening a file that is open shows it, in its place', async () => {
  activateFile('a.py');
  await openFile('src/c.py');
  expect(open()).toEqual(names);
  expect(shown()).toBe('src/c.py');
});

describe('renaming', () => {
  it('keeps a file in its place, with its edits, and saves it under the new name', async () => {
    activateFile('b.py');
    setEditedContent('b.py', 'edited');
    await renameEntry('b.py', 'z.py');
    expect(open()).toEqual(['a.py', 'z.py', 'src/c.py', 'src/d.py']);
    expect(shown()).toBe('z.py');
    expect(getContent('z.py')).toBe('edited');
    expect(fileAt('z.py')?.dirty).toBe(true);
    expect(await saveFile('z.py')).toBe(true);
    expect(server.fake.files.get('z.py')).toBe('edited');
    expect(server.fake.files.has('b.py')).toBe(false);
  });

  it('a folder takes its open files along', async () => {
    setStdin('src/d.py', '5 6');
    await renameEntry('src', 'lib');
    expect(open()).toEqual(['a.py', 'b.py', 'lib/c.py', 'lib/d.py']);
    expect(shown()).toBe('lib/d.py');
    expect(getContent('lib/c.py')).toBe('src/c.py');
    expect(stdinOf('lib/d.py')).toBe('5 6');
  });

  it('that fails changes nothing', async () => {
    server.fake.fail('renameEntry', new Error('no'));
    await expect(renameEntry('b.py', 'z.py')).rejects.toThrow('no');
    expect(open()).toEqual(names);
    expect(getContent('b.py')).toBe('b.py');
  });
});

describe('a reload', () => {
  /** What was last asked to be remembered of the folder. */
  const remembered = () =>
    server.fake.patches
      .map((p) => p.openFiles?.['/w'])
      .filter((o) => o !== undefined)
      .at(-1);
  const reload = async () => {
    await flushOpenFiles();
    const openFiles = { '/w': remembered() ?? { files: [], active: '' } };
    resetCases();
    store.set({ ...noFiles(), openFiles });
    for (const n of names) setStdin(n, '');
    await restoreOpenFiles(ws);
  };

  it('brings the files back in their order, the one shown, and each STDIN text', async () => {
    await closeFile('b.py');
    await openFile('b.py'); // now the last one
    activateFile('src/c.py');
    setStdin('a.py', '5 6 7');
    await reload();
    expect(open()).toEqual(['a.py', 'src/c.py', 'src/d.py', 'b.py']);
    expect(shown()).toBe('src/c.py');
    expect(stdinOf('a.py')).toBe('5 6 7');
    expect(store.get().files.every((f) => f.status === 'ready')).toBe(true);
  });

  it('brings back the case picked in a file', async () => {
    server.fake.cases.set(
      'a.py',
      ['one', 'two', 'three'].map((input, i) => ({ id: `${i}`, input, expected: '' })),
    );
    await ensureCases('a.py');
    pickCaseAt('a.py', 2);
    await closeFile('src/d.py'); // something to save
    await reload();
    await ensureCases('a.py');
    expect(fileCases('a.py')?.cases).toHaveLength(3);
    expect(pickedCaseAt('a.py')).toBe(2);
  });

  it('leaves out a file that is gone, without a word, and shows another', async () => {
    activateFile('b.py');
    await flushOpenFiles();
    server.fake.files.delete('b.py');
    await reload();
    expect(open()).toEqual(['a.py', 'src/c.py', 'src/d.py']);
    expect(shown()).not.toBeNull();
    expect(store.get().toasts).toEqual([]);
  });

  it('after the last file was closed shows none', async () => {
    await closeAllFiles();
    await reload();
    expect(open()).toEqual([]);
    expect(shown()).toBeNull();
  });
});
