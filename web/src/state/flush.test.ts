// Work whose save failed isn't forgotten: it's sent once Milli answers again, and leaving the
// page meanwhile warns.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FakeServer } from '../testing/fakeServer';
import { noFiles } from '../testing/noFiles';

const server = vi.hoisted(() => ({ fake: undefined as unknown as FakeServer }));
vi.mock('../api/client', async (importOriginal) => {
  const { FakeServer } = await import('../testing/fakeServer');
  server.fake = new FakeServer();
  return server.fake.client(await importOriginal<typeof import('../api/client')>());
});

const { store } = await import('./appState');
const { setEditedContent } = await import('./documents');
const { flushPending, wouldLoseWork } = await import('./flush');
const { retryAutoSaves, initAutoSave } = await import('./autoSave');
const { initReopen, restoreOpenFiles } = await import('./reopen');
const { setStdin } = await import('./stdin');
const { openFile } = await import('./codeFiles');
const { renameEntry } = await import('./workspace');
const { casesChangedOnDisk, caseTooLarge, ensureCases, fileCases, resetCases, updateCase } = await import('./testcases');

const path = 'a.py';
const ws = { root: '/w', name: 'w', sep: '/', temporary: false, prompt: false, missing: '', home: '/h', recent: [] };
const onDisk = () => server.fake.cases.get(path)?.map((c) => c.input);
const edit = (at: number, input: string) => updateCase(path, fileCases(path)?.cases[at].id ?? '', { input });
const big = 'x'.repeat(17_000);

initReopen();
vi.stubGlobal('window', { addEventListener: () => {} });
vi.stubGlobal('document', { addEventListener: () => {} });
initAutoSave();

beforeEach(async () => {
  resetCases();
  server.fake.down = false;
  server.fake.files = new Map([[path, 'v1']]);
  server.fake.stdin = new Map();
  server.fake.cases = new Map([[path, ['one', 'two'].map((input, i) => ({ id: `${i}`, input, expected: '' }))]]);
  setStdin(path, '');
  store.set({ workspace: ws, ...noFiles(), openFiles: {}, toasts: [] });
  await restoreOpenFiles(ws);
  await openFile(path);
  await ensureCases(path);
  await flushPending();
  expect(wouldLoseWork()).toBe(false);
});

describe('test cases', () => {
  it('are sent once Milli answers again, and leaving meanwhile warns', async () => {
    server.fake.down = true;
    edit(0, 'edited');
    expect(wouldLoseWork()).toBe(false); // only waiting for its moment
    await flushPending();
    expect(wouldLoseWork()).toBe(true);
    server.fake.down = false;
    await flushPending();
    expect(onDisk()).toEqual(['edited', 'two']);
    expect(wouldLoseWork()).toBe(false);
  });

  it("aren't replaced when they changed on disk after a failed save: that asks", async () => {
    server.fake.down = true;
    edit(0, 'mine');
    await flushPending();
    server.fake.down = false;
    server.fake.cases.set(path, [{ id: '1', input: 'theirs', expected: '' }]);
    casesChangedOnDisk();
    await vi.waitFor(() => expect(fileCases(path)?.notice).toBe('changed'));
    expect(fileCases(path)?.cases[0].input).toBe('mine');
    expect(onDisk()).toEqual(['theirs']);
  });

  it('an edit made while a save is on its way is saved too', async () => {
    const release = server.fake.hold('saveTestCases');
    edit(0, 'first');
    const sent = flushPending();
    edit(0, 'second');
    release();
    await sent;
    await flushPending();
    expect(onDisk()).toEqual(['second', 'two']);
  });

  it('one too large holds up the others, which say so, until it is shorter', async () => {
    const [first, second] = fileCases(path)?.cases.map((c) => c.id) ?? [];
    edit(0, big);
    await flushPending();
    edit(1, 'edited');
    await flushPending();
    expect(onDisk()).toEqual(['one', 'two']);
    expect(caseTooLarge(path, first)).toBe(true);
    expect(caseTooLarge(path, second)).toBe(1);
    expect(wouldLoseWork()).toBe(true);
    edit(0, 'short');
    await flushPending();
    expect(onDisk()).toEqual(['short', 'edited']);
    expect(caseTooLarge(path, second)).toBe(false);
    expect(wouldLoseWork()).toBe(false);
  });
});

describe('STDIN', () => {
  it('is sent once Milli answers again, says it failed, and leaving meanwhile warns', async () => {
    server.fake.down = true;
    setStdin(path, 'typed');
    await flushPending();
    expect(store.get().toasts.at(-1)?.message).toContain('STDIN');
    expect(wouldLoseWork()).toBe(true);
    server.fake.down = false;
    await flushPending();
    expect(server.fake.stdin.get(path)).toBe('typed');
    expect(wouldLoseWork()).toBe(false);
  });

  it('too long to keep: leaving warns', async () => {
    setStdin(path, big);
    await flushPending();
    expect(wouldLoseWork()).toBe(true);
    setStdin(path, 'short');
    await flushPending();
    expect(wouldLoseWork()).toBe(false);
  });
});

it('a file whose autosave failed is saved once Milli answers again', async () => {
  store.set({ settings: { ...store.get().settings, editor: { ...store.get().settings.editor, autoSave: 'focus' } } });
  await openFile(path);
  setEditedContent(path, 'edited');
  store.update((s) => ({ files: s.files.map((f) => ({ ...f, dirty: true })) }));
  server.fake.down = true;
  store.set({ activePath: null }); // another tab: "focus" saves the one left
  await vi.waitFor(() => expect(store.get().toasts.at(-1)?.message).toContain("Couldn't save a.py"));
  await retryAutoSaves();
  expect(server.fake.files.get(path)).toBe('v1');
  server.fake.down = false;
  await retryAutoSaves();
  expect(server.fake.files.get(path)).toBe('edited');
});

it('a file whose autosave failed, renamed meanwhile, is saved under its new name', async () => {
  store.set({ settings: { ...store.get().settings, editor: { ...store.get().settings.editor, autoSave: 'focus' } } });
  setEditedContent(path, 'edited');
  store.update((s) => ({ files: s.files.map((f) => ({ ...f, dirty: true })) }));
  server.fake.down = true;
  store.set({ activePath: null });
  await vi.waitFor(() => expect(store.get().toasts.at(-1)?.message).toContain("Couldn't save a.py"));
  server.fake.down = false;
  await renameEntry(path, 'z.py');
  await retryAutoSaves();
  expect([...server.fake.files]).toEqual([['z.py', 'edited']]);
});
