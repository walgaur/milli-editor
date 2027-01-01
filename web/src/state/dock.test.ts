// The layout as it meets the open files: what of it is saved, and what a reload, another folder
// and a narrow window bring back.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { State } from '../api/types';
import type { Desk } from '../dock/moves';
import { dockText } from '../testing/dockText';
import type { FakeServer } from '../testing/fakeServer';
import { noFiles } from '../testing/noFiles';

const server = vi.hoisted(() => ({ fake: undefined as unknown as FakeServer }));
vi.mock('../api/client', async (importOriginal) => {
  const { FakeServer } = await import('../testing/fakeServer');
  server.fake = new FakeServer();
  return server.fake.client(await importOriginal<typeof import('../api/client')>());
});

const { fileAt, fileById, store } = await import('./appState');
const { closeTabs, openFile } = await import('./codeFiles');
const { applyDock, filesOnlyIn, flushDock, foldPane, hideTab, maximizePane, placePanel, setDesk, showTab, splitCurrent, splitTab } =
  await import('./dock');
const { setEditedContent } = await import('./documents');
const { setPrompts } = await import('./prompts');
const { flushOpenFiles, initReopen, restoreOpenFiles } = await import('./reopen');
const { openFolder } = await import('./workspace');

const ws = { root: '/w', name: 'w', sep: '/', temporary: false, prompt: false, missing: '', home: '/h', recent: [] };
const room = (w: number): Desk => ({ box: { x: 0, y: 0, w, h: 810 }, drop: { x: 0, y: 0, w, h: 400 }, row: 36 });
const OLD = {
  layout: '',
  explorerWidth: 0,
  explorerHidden: false,
  ioPanelWidth: 0,
  ioPanelCollapsed: false,
  ioMode: '',
  testCases: false,
} as unknown as State;

/** The layout, with the files' names in place of their ids. */
const shown = (): string => dockText(store.get().dock).replace(/f\d+/g, (id) => fileById(id as 'f1')?.path ?? id);
const idOf = (path: string) => fileAt(path)!.id;
const savedLayout = (): string | undefined => server.fake.patches.flatMap((p) => p.layout ?? []).at(-1);

/** Saves the layout now, and waits for the server to have it. */
async function save(): Promise<void> {
  flushDock();
  await new Promise((done) => setTimeout(done));
}

/** The page again, with what the server was asked to remember. */
async function reload(): Promise<void> {
  await save();
  await flushOpenFiles();
  const layout = savedLayout() ?? '';
  const { openFiles } = store.get();
  store.set({ ...noFiles(), openFiles });
  applyDock(OLD);
  applyDock({ ...OLD, layout });
  await restoreOpenFiles(ws);
}

initReopen();

beforeEach(async () => {
  setPrompts({ saveChanges: async () => 'discard', replaceFiles: async () => false, loseUnsaved: async () => true });
  server.fake.files = new Map(['a.py', 'b.py', 'c.py'].map((n) => [n, n]));
  server.fake.folders = new Map([['/w', server.fake.files]]);
  setDesk(room(1424), 1440);
  store.set({ workspace: ws, ...noFiles(), openFiles: {}, toasts: [] });
  applyDock(OLD);
  await restoreOpenFiles(ws);
  for (const n of ['a.py', 'b.py']) await openFile(n);
  await save();
  await flushOpenFiles();
  server.fake.patches = [];
});

describe('a reload', () => {
  it('brings back panes, tabs in their order, panels moved, folded and hidden, and the current file', async () => {
    splitTab(idOf('b.py'), 'right');
    await openFile('c.py');
    showTab(idOf('b.py'));
    placePanel(':tests', 'bottom');
    hideTab(':console');
    const files = store.get().dock;
    foldPane(Object.keys(files.panes).find((id) => files.panes[id as 'g1'].tabs.includes(':files')) as 'g1');
    const before = shown();
    expect(before).toBe('row([:files*] | col(row(a.py* | b.py* c.py) | :tests*) | :input*)');
    await reload();
    expect(shown()).toBe(before);
    expect(store.get().activePath).toBe('b.py');
  });

  it('brings back a second view of a file, and its changes', async () => {
    splitCurrent();
    await reload();
    expect(shown()).toBe('row(:files* | a.py b.py* | b.py~2* | :console :input* :tests)');
  });

  it('brings back a pane that fills the window', async () => {
    maximizePane();
    await reload();
    const { dock } = store.get();
    expect(dock.panes[dock.max as 'g1'].tabs).toEqual([idOf('a.py'), idOf('b.py')]);
  });

  it('with a damaged layout shows the usual one', () => {
    for (const layout of ['{', '{"v":1,"small":{"tree":5}}', '{"v":99}']) {
      applyDock({ ...OLD, layout });
      expect(shown()).toBe('row(:files* | a.py b.py* | :console :input* :tests)');
    }
  });
});

it('a layout from before panels could be moved is taken over', () => {
  applyDock({ ...OLD, explorerHidden: true, ioMode: 'console', ioPanelCollapsed: true });
  expect(shown()).toBe('row(a.py b.py* | [:console* :input :tests])');
});

it('is saved once for a row of changes, and not again when it comes back the same', async () => {
  placePanel(':tests', 'bottom');
  placePanel(':tests', 'left');
  await save();
  expect(server.fake.patches).toHaveLength(1);
  const layout = savedLayout()!;
  applyDock({ ...OLD, layout });
  showTab(':tests');
  await save();
  expect(server.fake.patches.filter((p) => p.layout === layout)).toHaveLength(1);
});

it('another folder has the same panels in the same places, and its own files', async () => {
  splitTab(idOf('b.py'), 'right');
  placePanel(':tests', 'bottom');
  const before = shown();
  server.fake.folders.set('/other', new Map([['z.py', 'z']]));
  await openFolder('/other');
  expect(shown()).toBe('row(:files* | col(empty | :tests*) | :console :input*)');
  await openFile('z.py');
  await openFolder('/w');
  expect(shown()).toBe(before);
});

describe('closing', () => {
  it('one of two views of a file leaves it open, and asks nothing', async () => {
    const asked = vi.fn(async () => 'cancel' as const);
    setPrompts({ saveChanges: asked, replaceFiles: async () => false, loseUnsaved: async () => true });
    splitCurrent();
    setEditedContent('b.py', 'edited');
    const id = idOf('b.py');
    expect(filesOnlyIn([id])).toEqual([]);
    expect(filesOnlyIn([id, `${id}~2`])).toEqual([id]);
    expect(await closeTabs([`${id}~2`])).toBe(true);
    expect(asked).not.toHaveBeenCalled();
    expect(shown()).toBe('row(:files* | a.py b.py* | :console :input* :tests)');
    // The last one: now it's asked, and Cancel keeps it.
    expect(await closeTabs([id])).toBe(false);
    expect(asked).toHaveBeenCalledOnce();
    expect(shown()).toContain('b.py*');
  });
});

describe('the window', () => {
  it('narrow: one column, which is not saved; wide again, all is where it was', async () => {
    splitTab(idOf('b.py'), 'right');
    placePanel(':tests', 'bottom');
    await save();
    const before = shown();
    const layout = savedLayout();
    setDesk(room(700), 700);
    expect(shown()).toBe('row(:files* | col(a.py b.py* | :tests :console :input*))');
    setDesk(room(400), 400);
    expect(shown()).toBe('col(a.py b.py* | :tests :console :input*)');
    showTab(':console');
    await save();
    expect(savedLayout()).toBe(layout);
    setDesk(room(1424), 1440);
    expect(shown()).toBe(before);
  });

  it('big: a layout of its own', () => {
    setDesk(room(2544), 2560);
    placePanel(':tests', 'left');
    const big = shown();
    setDesk(room(1424), 1440);
    expect(shown()).toBe('row(:files* | a.py b.py* | :console :input* :tests)');
    setDesk(room(2544), 2560);
    expect(shown()).toBe(big);
  });
});
