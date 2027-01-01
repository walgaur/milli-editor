// A file's test cases that couldn't be loaded are never taken for "none yet": nothing is
// made up or saved in their place, and they come back once Milli answers.
import { beforeEach, expect, it, vi } from 'vitest';
import type { FakeServer } from '../testing/fakeServer';

const server = vi.hoisted(() => ({ fake: undefined as unknown as FakeServer }));
vi.mock('../api/client', async (importOriginal) => {
  const { FakeServer } = await import('../testing/fakeServer');
  server.fake = new FakeServer();
  return server.fake.client(await importOriginal<typeof import('../api/client')>());
});

const { ApiError } = await import('../api/client');
const { store } = await import('./appState');
const { showTab } = await import('./dock');
const { setStdin } = await import('./stdin');
const cases = await import('./testcases');

const path = 'a.py';
const saved = ['one', 'two', 'three'].map((input, i) => ({ id: `${i}`, input, expected: '' }));
const onDisk = () => server.fake.cases.get(path)?.map((c) => c.input);
const now = () => cases.fileCases(path);
const picked = () => now()?.cases.find((c) => c.id === now()?.selected)?.input;
const broken = () => new ApiError(422, 'cases_unreadable', 'a typo in line 2');

beforeEach(() => {
  cases.resetCases();
  store.set({ toasts: [] });
  server.fake.down = false;
  server.fake.cases = new Map([[path, structuredClone(saved)]]);
  setStdin(path, 'my stdin');
});

it('a failed load says so, and saves nothing', async () => {
  server.fake.down = true;
  await cases.ensureCases(path);
  expect(now()?.status).toBe('failed');
  expect(now()?.problem?.message).toContain('Cannot reach');
  expect(now()?.cases).toEqual([]);
  server.fake.down = false;
  await cases.flushCaseSaves();
  expect(onDisk()).toEqual(['one', 'two', 'three']);
  expect(cases.casesHeldUp()).toBe(false);
});

it('they load once Milli answers again, with the case picked before', async () => {
  server.fake.down = true;
  cases.pickCaseAt(path, 1);
  await cases.ensureCases(path);
  cases.casesChangedOnDisk(); // what a reconnect does; still down
  await vi.waitFor(() => expect(now()?.status).toBe('failed'));
  expect(cases.pickedCaseAt(path)).toBe(1); // a reload of the page would keep it too
  server.fake.down = false;
  cases.casesChangedOnDisk();
  await vi.waitFor(() => expect(now()?.status).toBe('ready'));
  expect(picked()).toBe('two');
});

it('a Run, or coming back to the file, tries again', async () => {
  server.fake.down = true;
  await cases.ensureCases(path);
  server.fake.down = false;
  expect((await cases.ensureCases(path)).cases.map((c) => c.input)).toEqual(['one', 'two', 'three']);
});

it('a file without cases still starts with one holding its STDIN, also after a failed load', async () => {
  showTab(':tests');
  server.fake.cases.clear();
  server.fake.down = true;
  await cases.ensureCases(path);
  server.fake.down = false;
  await cases.ensureCases(path);
  expect(now()?.cases.map((c) => c.input)).toEqual(['my stdin']);
});

it("one that can't keep cases (it's gone) has none, as before", async () => {
  server.fake.fail('getTestCases', new ApiError(404, 'not_found', 'a.py: not found'));
  await cases.ensureCases(path);
  expect(now()?.status).toBe('ready');
});

it('a file fixed by hand comes back with the case picked before', async () => {
  server.fake.fail('getTestCases', broken());
  cases.pickCaseAt(path, 2);
  await cases.ensureCases(path);
  expect(now()?.status).toBe('unreadable');
  await cases.reloadCases(path, true);
  expect(picked()).toBe('three');
});

it('Load from Disk that fails says so and keeps the edits, and the choice', async () => {
  await cases.ensureCases(path);
  cases.updateCase(path, now()?.cases[0].id ?? '', { input: 'mine' });
  server.fake.cases.set(path, [{ id: '9', input: 'theirs', expected: '' }]);
  await cases.flushCaseSaves();
  expect(now()?.notice).toBe('changed');
  server.fake.down = true;
  cases.useSavedCases(path);
  await vi.waitFor(() => expect(store.get().toasts.at(-1)?.message).toContain("Couldn't load the test cases"));
  expect(now()?.notice).toBe('changed');
  expect(now()?.cases[0].input).toBe('mine');
  server.fake.down = false;
  cases.useSavedCases(path);
  await vi.waitFor(() => expect(now()?.cases.map((c) => c.input)).toEqual(['theirs']));
});

it("Load from Disk of a file that can't be read drops the edits, and the page is free to go", async () => {
  await cases.ensureCases(path);
  cases.updateCase(path, now()?.cases[0].id ?? '', { input: 'mine' });
  server.fake.fail('saveTestCases', broken());
  await cases.flushCaseSaves();
  expect(now()?.notice).toBe('unreadable');
  server.fake.fail('getTestCases', broken());
  cases.useSavedCases(path);
  await vi.waitFor(() => expect(now()?.status).toBe('unreadable'));
  expect(cases.casesHeldUp()).toBe(false);
  cases.casesChangedOnDisk(); // fixed by hand
  await vi.waitFor(() => expect(now()?.status).toBe('ready'));
  expect(picked()).toBe('one');
});
