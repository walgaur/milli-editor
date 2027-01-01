// A file open here that changes, goes or comes back on disk: what nobody edited follows the
// disk, and neither side's text is ever lost without a question.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FakeServer } from '../testing/fakeServer';

const server = vi.hoisted(() => ({ fake: undefined as unknown as FakeServer }));
vi.mock('../api/client', async (importOriginal) => {
  const { FakeServer } = await import('../testing/fakeServer');
  server.fake = new FakeServer();
  return server.fake.client(await importOriginal<typeof import('../api/client')>());
});

const { getTab, store } = await import('./appState');
const { getContent, setEditedContent } = await import('./documents');
const { handleFSEvent } = await import('./events');
const { openFile, overwriteDisk, saveFile } = await import('./tabs');

const path = 'src/a.py';
const disk = () => server.fake.files.get(path);
const edit = (text: string) => setEditedContent(path, text);

beforeEach(async () => {
  store.set({ tabs: [], activePath: null });
  server.fake.files = new Map([[path, 'v1']]);
  await openFile(path);
});

describe('a folder deleted and made again (a git checkout)', () => {
  const away = () => {
    server.fake.files.delete(path);
    handleFSEvent({ type: 'deleted', path: 'src' });
    expect(getTab(path)?.deletedOnDisk).toBe(true);
  };
  const back = (text: string) => {
    server.fake.files.set(path, text);
    handleFSEvent({ type: 'created', path: 'src' });
  };

  it('shows what its open file says now', async () => {
    away();
    back('newer');
    await vi.waitFor(() => expect(getContent(path)).toBe('newer'));
    expect(getTab(path)).toMatchObject({ deletedOnDisk: false, notice: null, dirty: false });
  });

  it('keeps unsaved edits, says so, and refuses to save over the newer file', async () => {
    edit('mine');
    away();
    back('newer');
    await vi.waitFor(() => expect(getTab(path)?.notice).toBe('external'));
    expect(getContent(path)).toBe('mine');
    expect(await saveFile(path)).toBe(false);
    expect(disk()).toBe('newer');
    expect(getTab(path)?.notice).toBe('conflict');
    overwriteDisk(path);
    await vi.waitFor(() => expect(disk()).toBe('mine'));
  });

  it('a file read just before it was deleted stays shown as deleted', async () => {
    const release = server.fake.hold('readFileIfChanged');
    handleFSEvent({ type: 'changed', path });
    server.fake.files.set(path, 'v2');
    handleFSEvent({ type: 'deleted', path: 'src' });
    release();
    await new Promise((r) => setTimeout(r));
    expect(getTab(path)?.deletedOnDisk).toBe(true);
    expect(getContent(path)).toBe('v1');
  });
});

describe('a file shown as deleted that is back without Milli having noticed', () => {
  beforeEach(() => {
    handleFSEvent({ type: 'deleted', path });
    server.fake.files.set(path, 'newer');
  });

  it('is shown, not overwritten, when Run or Save would save it', async () => {
    expect(await saveFile(path)).toBe(false);
    await vi.waitFor(() => expect(getContent(path)).toBe('newer'));
    expect(disk()).toBe('newer');
    expect(getTab(path)).toMatchObject({ deletedOnDisk: false, notice: null });
  });

  it('asks when it was edited here', async () => {
    edit('mine');
    expect(await saveFile(path)).toBe(false);
    expect(disk()).toBe('newer');
    expect(getContent(path)).toBe('mine');
    expect(getTab(path)?.notice).toBe('conflict');
  });
});

it('a deleted file is made again by Save', async () => {
  server.fake.files.delete(path);
  handleFSEvent({ type: 'deleted', path });
  expect(await saveFile(path)).toBe(true);
  expect(disk()).toBe('v1');
  expect(getTab(path)?.deletedOnDisk).toBe(false);
});
