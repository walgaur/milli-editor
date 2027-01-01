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

const { fileAt, store } = await import('./appState');
const { getContent, setEditedContent, setLineEnding, setTabSize } = await import('./documents');
const { handleFSEvent } = await import('./events');
const { closeFile, openFile, overwriteDisk, saveFile } = await import('./codeFiles');

const path = 'src/a.py';
const disk = () => server.fake.files.get(path);
const edit = (text: string) => setEditedContent(path, text);

beforeEach(async () => {
  store.set({ files: [], activePath: null });
  server.fake.files = new Map([[path, 'v1']]);
  await openFile(path);
});

describe('a folder deleted and made again (a git checkout)', () => {
  const away = () => {
    server.fake.files.delete(path);
    handleFSEvent({ type: 'deleted', path: 'src' });
    expect(fileAt(path)?.deletedOnDisk).toBe(true);
  };
  const back = (text: string) => {
    server.fake.files.set(path, text);
    handleFSEvent({ type: 'created', path: 'src' });
  };

  it('shows what its open file says now', async () => {
    away();
    back('newer');
    await vi.waitFor(() => expect(getContent(path)).toBe('newer'));
    expect(fileAt(path)).toMatchObject({ deletedOnDisk: false, notice: null, dirty: false });
  });

  it('keeps unsaved edits, says so, and refuses to save over the newer file', async () => {
    edit('mine');
    away();
    back('newer');
    await vi.waitFor(() => expect(fileAt(path)?.notice).toBe('external'));
    expect(getContent(path)).toBe('mine');
    expect(await saveFile(path)).toBe(false);
    expect(disk()).toBe('newer');
    expect(fileAt(path)?.notice).toBe('conflict');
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
    expect(fileAt(path)?.deletedOnDisk).toBe(true);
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
    expect(fileAt(path)).toMatchObject({ deletedOnDisk: false, notice: null });
  });

  it('asks when it was edited here', async () => {
    edit('mine');
    expect(await saveFile(path)).toBe(false);
    expect(disk()).toBe('newer');
    expect(getContent(path)).toBe('mine');
    expect(fileAt(path)?.notice).toBe('conflict');
  });
});

it('a deleted file is made again by Save', async () => {
  server.fake.files.delete(path);
  handleFSEvent({ type: 'deleted', path });
  expect(await saveFile(path)).toBe(true);
  expect(disk()).toBe('v1');
  expect(fileAt(path)?.deletedOnDisk).toBe(false);
});

describe('line endings', () => {
  const start = async (content: string) => {
    store.set({ files: [], activePath: null });
    server.fake.files.set(path, content);
    await openFile(path);
  };

  it('a Windows file stays one when it is edited', async () => {
    await start('\uFEFFa\r\nb\r\n');
    expect(fileAt(path)).toMatchObject({ lineEnding: 'CRLF', dirty: false });
    edit('a\r\nb2\r\n');
    await saveFile(path);
    expect(disk()).toBe('\uFEFFa\r\nb2\r\n');
  });

  it('follows another program converting it, without an edit', async () => {
    await start('a\r\nb\r\n');
    server.fake.files.set(path, 'a\nb\n');
    handleFSEvent({ type: 'changed', path });
    await vi.waitFor(() => expect(fileAt(path)).toMatchObject({ lineEnding: 'LF', dirty: false }));
    expect(getContent(path)).toBe('a\nb\n');
  });

  it('converting here is an edit until it is saved, or picked back', async () => {
    await start('a\nb\n');
    setLineEnding(path, 'CRLF');
    expect(fileAt(path)).toMatchObject({ lineEnding: 'CRLF', dirty: true });
    setLineEnding(path, 'LF');
    expect(fileAt(path)?.dirty).toBe(false);
    setLineEnding(path, 'CRLF');
    await saveFile(path);
    expect(disk()).toBe('a\r\nb\r\n');
    expect(fileAt(path)?.dirty).toBe(false);
  });

  it('a file with both kinds is as it was until it is edited', async () => {
    await start('a\r\nb\r\nc\n');
    expect(fileAt(path)).toMatchObject({ lineEnding: 'CRLF', dirty: false });
    await saveFile(path);
    expect(disk()).toBe('a\r\nb\r\nc\n');
    edit('a\r\nb\r\nc2\n');
    await saveFile(path);
    expect(disk()).toBe('a\r\nb\r\nc2\r\n');
  });
});

describe('indentation', () => {
  const start = async (content: string) => {
    store.set({ files: [], activePath: null });
    server.fake.files.set(path, content);
    await openFile(path);
  };
  const shown = () => fileAt(path)?.indentation;

  it('is as the file is, else as the setting says', async () => {
    await start('if x:\n  y\n');
    expect(shown()).toEqual({ tabs: false, size: 2 });
    await start('if x:\n\ty\n');
    expect(shown()).toEqual({ tabs: true, size: 4 });
    await start('x\n');
    expect(shown()).toEqual({ tabs: false, size: 4 });
  });

  it('is the size picked for the file, until it is closed', async () => {
    await start('if x:\n  y\n');
    setTabSize(path, 8);
    expect(shown()).toEqual({ tabs: false, size: 8 });
    await closeFile(path);
    await start('if x:\n  y\n');
    expect(shown()?.size).toBe(2);
  });
});
