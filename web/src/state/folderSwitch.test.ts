// Closing tabs and switching folders: nothing closes until every question is answered (and the
// new folder is open), and nothing of the old folder is saved into the new one.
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
const { initReopen, restoreOpenFiles } = await import('./reopen');
const { setStdin, stdinOf } = await import('./stdin');
const { closeFile, closeFiles, openFile, saveFile } = await import('./codeFiles');
const { ensureCases, fileCases, flushCaseSaves, resetCases, updateCase } = await import('./testcases');
const { openFolder } = await import('./workspace');
await import('./run'); // a closed tab's STDIN goes

const ws = { root: '/old', name: 'old', sep: '/', temporary: false, prompt: false, missing: '', home: '/h', recent: [] };
const names = ['a.py', 'b.py', 'c.py'];
const open = () => store.get().files.map((f) => f.path);
const folder = () => store.get().workspace?.root;
const tick = () => new Promise((r) => setTimeout(r));
let old: Map<string, string>;
let other: Map<string, string>;
let asked: string[];
let answers: ('save' | 'discard' | 'cancel')[];
let leave: boolean;

initReopen();
setPrompts({
  saveChanges: async (name) => {
    asked.push(name);
    return answers.shift() ?? 'cancel';
  },
  replaceFiles: async () => false,
  loseUnsaved: async () => {
    asked.push('lose');
    return leave;
  },
});

beforeEach(async () => {
  asked = [];
  answers = [];
  leave = false;
  resetCases();
  for (const n of names) setStdin(n, '');
  old = new Map(names.map((n) => [n, n]));
  other = new Map([['c.py', 'c.py']]); // the same name and text as in the old folder
  server.fake.down = false;
  server.fake.files = old;
  server.fake.folders = new Map([['/new', other]]);
  server.fake.stdin = new Map();
  server.fake.cases = new Map([['c.py', [{ id: '1', input: 'one', expected: '' }]]]);
  store.set({ workspace: ws, ...noFiles(), openFiles: {}, toasts: [] });
  await restoreOpenFiles(ws);
  for (const n of names) await openFile(n);
  setStdin('a.py', '5 6 7');
  setEditedContent('c.py', 'edited');
});

const untouched = () => {
  expect(folder()).toBe('/old');
  expect(open()).toEqual(names);
  expect(stdinOf('a.py')).toBe('5 6 7');
  expect(getContent('c.py')).toBe('edited');
  expect(fileAt('c.py')?.dirty).toBe(true);
};

describe('switching folders', () => {
  it('Cancel leaves every tab, its STDIN and its edits', async () => {
    expect(await openFolder('/new')).toBe(false);
    untouched();
    expect(old.get('c.py')).toBe('c.py');
  });

  it('a Cancel at the second question saves nothing of the first', async () => {
    setEditedContent('b.py', 'edited too');
    answers = ['save', 'cancel'];
    expect(await openFolder('/new')).toBe(false);
    untouched();
    expect(old.get('b.py')).toBe('b.py');
  });

  it("so does a folder that can't be opened, even after Don't Save", async () => {
    answers = ['discard'];
    await expect(openFolder('/gone')).rejects.toThrow('no such folder');
    untouched();
    expect(await saveFile('c.py')).toBe(true); // works on as before
    expect(old.get('c.py')).toBe('edited');
  });

  it('a file that could not be saved stops it', async () => {
    answers = ['save'];
    server.fake.fail('saveFile', new Error('disk full'));
    expect(await openFolder('/new')).toBe(false);
    untouched();
  });

  it('opens the other folder, with its own files', async () => {
    answers = ['save'];
    expect(await openFolder('/new')).toBe(true);
    expect(folder()).toBe('/new');
    expect(open()).toEqual([]);
    expect(stdinOf('a.py')).toBe('');
    expect(old.get('c.py')).toBe('edited');
    expect(other.get('c.py')).toBe('c.py');
  });

  it('a save asked for while it opens never lands there', async () => {
    answers = ['discard'];
    await ensureCases('c.py');
    const release = server.fake.hold('openWorkspace');
    const switched = openFolder('/new');
    await tick();
    const saved = saveFile('c.py'); // autosave, say
    updateCase('c.py', fileCases('c.py')?.cases[0].id ?? '', { input: 'edited' });
    const flushed = flushCaseSaves();
    await tick();
    release();
    expect(await switched).toBe(true);
    expect(await saved).toBe(false);
    await flushed;
    expect(other.get('c.py')).toBe('c.py');
    expect(server.fake.cases.size).toBe(0);
  });

  it("one asked for while it fails to open is made in the folder that's still open", async () => {
    answers = ['discard'];
    const release = server.fake.hold('openWorkspace');
    const switched = openFolder('/gone');
    await tick();
    const saved = saveFile('c.py');
    release();
    await expect(switched).rejects.toThrow();
    expect(await saved).toBe(true);
    expect(old.get('c.py')).toBe('edited');
  });

  it('waits for test case saves on their way', async () => {
    answers = ['discard'];
    await ensureCases('c.py');
    const cases = server.fake.cases;
    const release = server.fake.hold('saveTestCases');
    updateCase('c.py', fileCases('c.py')?.cases[0].id ?? '', { input: 'first' });
    void flushCaseSaves();
    const switched = openFolder('/new');
    await tick();
    expect(server.fake.files).toBe(old); // not open yet
    release();
    expect(await switched).toBe(true);
    expect(cases.get('c.py')?.[0].input).toBe('first');
  });

  it("asks before dropping a STDIN text that's too long to keep", async () => {
    answers = ['discard', 'discard'];
    setStdin('b.py', 'x'.repeat(17_000));
    expect(await openFolder('/new')).toBe(false);
    expect(asked).toContain('lose');
    untouched();
    leave = true;
    expect(await openFolder('/new')).toBe(true);
  });
});

describe('closing tabs', () => {
  it('Cancel closes none of them', async () => {
    expect(await closeFiles(names)).toBe(false);
    untouched();
  });

  it('closes them all once answered', async () => {
    answers = ['save'];
    expect(await closeFiles(names)).toBe(true);
    expect(open()).toEqual([]);
    expect(old.get('c.py')).toBe('edited');
  });

  it('asks again about what was typed while it was being saved', async () => {
    answers = ['save', 'save'];
    const release = server.fake.hold('saveFile');
    const closed = closeFile('c.py');
    await tick();
    setEditedContent('c.py', 'edited more');
    release();
    expect(await closed).toBe(true);
    expect(asked).toEqual(['c.py', 'c.py']);
    expect(old.get('c.py')).toBe('edited more');
  });
});
