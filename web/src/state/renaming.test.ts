// A rename while something is on its way for the file: a save, its loading, its test cases.
// Whatever order the answers come in, it ends under the new name, and nothing is lost.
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
const { openFile, readyToClose, saveFile } = await import('./codeFiles');
const { getContent, setEditedContent } = await import('./documents');
const { setPrompts } = await import('./prompts');
const { ensureCases, fileCases, flushCaseSaves, pickCaseAt, pickedCaseAt, resetCases, updateCase } = await import('./testcases');
const { handleFSEvent } = await import('./events');
const { renameEntry } = await import('./workspace');

const ws = { root: '/w', name: 'w', sep: '/', temporary: false, prompt: false, missing: '', home: '/h', recent: [] };
const saved = ['one', 'two'].map((input, i) => ({ id: `${i}`, input, expected: '' }));
const onDisk = () => Object.fromEntries(server.fake.files);
const casesOnDisk = (path: string) => server.fake.cases.get(path)?.map((c) => c.input);
/** Time for everything that isn't held back. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

let asked: string[] = [];
setPrompts({
  saveChanges: async (name) => {
    asked.push(name);
    return 'cancel';
  },
  replaceFiles: async () => false,
  loseUnsaved: async () => true,
});

beforeEach(() => {
  asked = [];
  resetCases();
  server.fake.files = new Map([
    ['a.py', 'a'],
    ['src/b.py', 'b'],
  ]);
  server.fake.cases = new Map([['a.py', structuredClone(saved)]]);
  store.set({ workspace: ws, ...noFiles(), toasts: [] });
});

describe('a save', () => {
  it('on its way goes before the rename', async () => {
    await openFile('a.py');
    setEditedContent('a.py', 'edited');
    const release = server.fake.holdAnswer('saveFile');
    const save = saveFile('a.py');
    const rename = renameEntry('a.py', 'z.py');
    await settle();
    expect(onDisk()).toEqual({ 'a.py': 'edited', 'src/b.py': 'b' }); // not asked for yet
    release();
    await Promise.all([save, rename]);
    expect(fileAt('z.py')).toMatchObject({ saving: false, dirty: false, notice: null });
    setEditedContent('z.py', 'again');
    expect(await saveFile('z.py')).toBe(true);
    expect(onDisk()).toEqual({ 'z.py': 'again', 'src/b.py': 'b' });
  });

  it('asked for during the rename goes to the new name', async () => {
    await openFile('src/b.py');
    const release = server.fake.holdAnswer('renameEntry'); // the server has renamed it already
    const rename = renameEntry('src', 'lib');
    await settle();
    setEditedContent('src/b.py', 'edited');
    const save = saveFile('src/b.py');
    await settle();
    release();
    await rename;
    expect(await save).toBe(true);
    expect(onDisk()).toEqual({ 'a.py': 'a', 'lib/b.py': 'edited' });
    expect(fileAt('lib/b.py')).toMatchObject({ saving: false, dirty: false, notice: null });
  });

  it('asked for during a rename that fails goes to the old one', async () => {
    await openFile('a.py');
    const release = server.fake.hold('renameEntry');
    server.fake.fail('renameEntry', new Error('no'));
    const rename = renameEntry('a.py', 'z.py').catch(() => 'failed');
    await settle();
    setEditedContent('a.py', 'edited');
    const save = saveFile('a.py');
    release();
    expect(await rename).toBe('failed');
    expect(await save).toBe(true);
    expect(onDisk()).toEqual({ 'a.py': 'edited', 'src/b.py': 'b' });
  });

  it('two renames at once both wait for it', async () => {
    await openFile('a.py');
    await openFile('src/b.py');
    setEditedContent('a.py', 'edited');
    setEditedContent('src/b.py', 'edited');
    const releaseRename = server.fake.hold('renameEntry');
    const first = renameEntry('a.py', 'z.py');
    await settle();
    const saves = [saveFile('a.py'), saveFile('src/b.py')]; // both wait for the first rename
    const second = renameEntry('src/b.py', 'y.py');
    await settle();
    releaseRename();
    await Promise.all([first, second]);
    expect(await Promise.all(saves)).toEqual([true, true]);
    expect(onDisk()).toEqual({ 'z.py': 'edited', 'src/y.py': 'edited' });
  });
});

it.each(['hold', 'holdAnswer'] as const)('a file still loading shows under its new name (%s)', async (hold) => {
  const release = server.fake[hold]('readFile');
  const open = openFile('a.py');
  await renameEntry('a.py', 'z.py');
  release();
  await open;
  expect(fileAt('z.py')).toMatchObject({ status: 'ready', message: '' });
  expect(getContent('z.py')).toBe('a');
});

it('closing waits for a rename, and then asks about the edits under the new name', async () => {
  await openFile('a.py');
  setEditedContent('a.py', 'edited');
  const release = server.fake.hold('saveFile');
  void saveFile('a.py');
  setEditedContent('a.py', 'edited more');
  const rename = renameEntry('a.py', 'z.py');
  const close = readyToClose(['a.py']);
  release();
  await rename;
  expect(await close).toBe(false);
  expect(asked).toHaveLength(1);
  expect(getContent('z.py')).toBe('edited more');
});

describe('test cases', () => {
  it.each(['hold', 'holdAnswer'] as const)('still loading are the saved ones (%s)', async (hold) => {
    const release = server.fake[hold]('getTestCases');
    const load = ensureCases('a.py');
    await renameEntry('a.py', 'z.py');
    release();
    await load;
    expect(fileCases('z.py')).toMatchObject({ status: 'ready', unsaved: false });
    expect(fileCases('z.py')?.cases.map((c) => c.input)).toEqual(['one', 'two']);
    expect(fileCases('a.py')).toBeUndefined();
  });

  it('edited during the rename are saved under the new name', async () => {
    await ensureCases('a.py');
    const release = server.fake.hold('renameEntry');
    const rename = renameEntry('a.py', 'z.py');
    await settle();
    updateCase('a.py', '0', { input: 'typed' });
    release();
    await rename;
    expect(fileCases('z.py')?.unsaved).toBe(true);
    await vi.waitFor(() => expect(casesOnDisk('z.py')).toEqual(['typed', 'two']), 1500); // by itself
    expect(casesOnDisk('a.py')).toBeUndefined();
    expect(fileCases('z.py')).toMatchObject({ unsaved: false, notice: null });
  });

  it('whose save comes during the rename are saved under the new name', async () => {
    await ensureCases('a.py');
    const release = server.fake.holdAnswer('renameEntry');
    const rename = renameEntry('a.py', 'z.py');
    await settle();
    updateCase('a.py', '0', { input: 'typed' });
    const save = flushCaseSaves();
    await settle();
    release();
    await Promise.all([rename, save]);
    expect(casesOnDisk('z.py')).toEqual(['typed', 'two']);
    expect(store.get().toasts).toEqual([]);
  });

  it('not loaded yet keep the one picked before a reload', async () => {
    pickCaseAt('a.py', 1);
    await renameEntry('a.py', 'z.py');
    expect(pickedCaseAt('z.py')).toBe(1);
  });
});

describe('the disk says the old name is gone', () => {
  it("before the rename's answer is here: the file isn't shown as deleted", async () => {
    await openFile('a.py');
    const release = server.fake.holdAnswer('renameEntry');
    const rename = renameEntry('a.py', 'z.py');
    await settle();
    handleFSEvent({ type: 'deleted', path: 'a.py' });
    await settle();
    expect(fileAt('a.py')?.deletedOnDisk).toBe(false);
    release();
    await rename;
    await settle();
    expect(fileAt('z.py')?.deletedOnDisk).toBe(false);
  });

  it('and it really was deleted: shown once the rename has failed', async () => {
    await openFile('a.py');
    const release = server.fake.hold('renameEntry');
    const rename = renameEntry('a.py', 'z.py').catch(() => 'failed');
    await settle();
    server.fake.files.delete('a.py');
    handleFSEvent({ type: 'deleted', path: 'a.py' });
    release();
    expect(await rename).toBe('failed');
    await settle();
    expect(fileAt('a.py')?.deletedOnDisk).toBe(true);
  });
});
