// The layout as it meets the open files: what of it is saved, and what a reload, another folder
// and a narrow window bring back.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { State } from '../api/types';
import type { Desk } from '../dock/moves';
import type { OldLayout } from '../dock/saved';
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
const {
  addTerminal,
  applyDock,
  filesOnlyIn,
  flushDock,
  foldPane,
  hideTab,
  hideTerminals,
  maximizePane,
  placePanel,
  setDesk,
  setDropHeight,
  setTerminals,
  showTab,
  splitCurrent,
  splitTab,
} = await import('./dock');
const { setEditedContent } = await import('./documents');
const { setPrompts } = await import('./prompts');
const { flushOpenFiles, initReopen, restoreOpenFiles } = await import('./reopen');
const { openFolder } = await import('./workspace');

const ws = { root: '/w', name: 'w', sep: '/', temporary: false, prompt: false, missing: '', home: '/h', recent: [] };
const room = (w: number): Desk => ({ box: { x: 0, y: 0, w, h: 810 }, row: 36 });
const EMPTY = { layout: '' } as State;
/** What a Milli from before panels could be moved remembered (internal/settings/layout.go). */
const old = (from: OldLayout): State => ({ ...EMPTY, layout: JSON.stringify({ from }) });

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
  applyDock(EMPTY);
  applyDock({ ...EMPTY, layout });
  await restoreOpenFiles(ws);
}

initReopen();

beforeEach(async () => {
  setPrompts({ saveChanges: async () => 'discard', replaceFiles: async () => false, loseUnsaved: async () => true });
  server.fake.files = new Map(['a.py', 'b.py', 'c.py'].map((n) => [n, n]));
  server.fake.folders = new Map([['/w', server.fake.files]]);
  setDesk(room(1424), 1440);
  store.set({ workspace: ws, ...noFiles(), openFiles: {}, toasts: [] });
  applyDock(EMPTY);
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

  it('keeps the file in a folded pane the current one', async () => {
    splitTab(idOf('b.py'), 'right');
    showTab(idOf('a.py'));
    const { dock } = store.get();
    foldPane(dock.code);
    showTab(':input');
    const before = [shown(), store.get().activePath];
    await reload();
    expect([shown(), store.get().activePath]).toEqual(before);
  });

  it('leaves the kept layout alone until the files are back', async () => {
    splitTab(idOf('b.py'), 'bottom');
    const before = shown();
    await save();
    await flushOpenFiles();
    const layout = savedLayout() ?? '';
    const { openFiles } = store.get();
    vi.resetModules();
    const again = await import('./dock');
    const state = await import('./appState');
    const { restoreOpenFiles: back } = await import('./reopen');
    state.store.set({ workspace: ws, ...noFiles(), openFiles });
    again.applyDock({ ...EMPTY, layout });
    again.setDesk(room(2544), 2560);
    again.setDesk(room(1424), 1440);
    again.showTab(':input');
    again.flushDock();
    await back(ws);
    expect(dockText(state.store.get().dock).replace(/f\d+/g, (id) => state.fileById(id as 'f1')?.path ?? id)).toBe(before);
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
      applyDock({ ...EMPTY, layout });
      expect(shown()).toBe('row(:files* | a.py b.py* | :console :input* :tests)');
    }
  });
});

it('a layout from before panels could be moved is taken over', () => {
  applyDock(old({ explorer_hidden: true, io_mode: 'console', io_panel_collapsed: true }));
  expect(shown()).toBe('row(a.py b.py* | [:console* :input :tests])');
});

it('is saved once for a row of changes, and not again when it comes back the same', async () => {
  placePanel(':tests', 'bottom');
  placePanel(':tests', 'left');
  await save();
  expect(server.fake.patches).toHaveLength(1);
  const layout = savedLayout()!;
  applyDock({ ...EMPTY, layout });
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

describe('terminals', () => {
  const term = (id: number, name = '') => ({ id, session: `s${id}`, cwd: '/w', name, title: 'bash' });
  const dropped = (): string => {
    const { dock } = store.get();
    return dock.drop.tree ? dockText(dock, dock.drop.tree) : '';
  };
  const names = () => store.get().terminals.map((t) => `${t.session} ${t.name}`);

  it('come back with their names, where they were; the drop-down with its height', async () => {
    addTerminal(term(1, 'server'), undefined);
    addTerminal(term(2), ':term1');
    addTerminal(term(3), ':term1', 'right');
    placePanel(':term2', 'bottom');
    setDropHeight(486);
    const before = [shown(), dropped(), names()];
    expect(before).toEqual([
      'row(:files* | col(a.py b.py* | :term2*) | :console :input* :tests)',
      'row(:term1* | :term3*)',
      ['s1 server', 's2 ', 's3 '],
    ]);
    await reload();
    expect([shown(), dropped(), names()]).toEqual(before);
    expect(store.get().dock.drop).toMatchObject({ open: true, height: 60 });
    hideTerminals();
    await reload();
    expect(store.get().dock.drop.open).toBe(false);
    expect(shown()).not.toContain('term');
  });

  it('one closed while the window was of the other size is gone there too', () => {
    addTerminal(term(1), undefined);
    setDesk(room(2544), 2560);
    addTerminal(term(2), ':term1');
    setTerminals(store.get().terminals.filter((t) => t.id !== 1));
    setDesk(room(1424), 1440);
    expect(dropped()).toBe(':term2*');
  });

  it('from before they were tabs are taken over: from the drop-down, and from the panel under the code', () => {
    const pane = (session: string) => ({ session, cwd: '/w' });
    const terminal = {
      open: true,
      dropdown_height: 60,
      panel_height: 200,
      tabs: [{ name: 'server', root: pane('a') }, { root: { split: 'row', children: [pane('b'), pane('c')] } }],
    };
    for (const mode of ['dropdown', 'panel'] as const) {
      store.set(noFiles());
      applyDock(old({ terminal, terminal_mode: mode }));
      expect(names()).toEqual(['a server', 'b ', 'c ']);
      expect(mode === 'panel' ? shown() : dropped()).toContain(':term1* :term2 :term3');
      expect(store.get().dock.drop.open).toBe(mode === 'dropdown');
    }
  });
});

describe('the window', () => {
  it('narrow: one column, which leaves the wide layout alone; wide again, all is where it was', async () => {
    splitTab(idOf('b.py'), 'right');
    placePanel(':tests', 'bottom');
    await save();
    const before = shown();
    const wide = () => JSON.parse(savedLayout() ?? '').small;
    const layout = wide();
    setDesk(room(700), 700);
    expect(shown()).toBe('row(:files* | col(a.py b.py* | :tests :console :input*))');
    setDesk(room(400), 400);
    expect(shown()).toBe('col(a.py b.py* | :tests :console :input*)');
    showTab(':console');
    await save();
    expect(wide()).toEqual(layout);
    setDesk(room(1424), 1440);
    expect(shown()).toBe(before);
  });

  it('narrow: a reload keeps the column as it is, made narrow again it is made anew', async () => {
    for (const width of [700, 400]) {
      setDesk(room(width), width);
      showTab(':tests');
      await openFile('a.py');
      const before = shown();
      expect(before).toContain(':tests*');
      await reload();
      expect(shown()).toBe(before);
      expect(store.get().activePath).toBe('a.py');
      setDesk(room(1424), 1440);
      showTab(':input');
      setDesk(room(width), width);
      expect(shown()).toContain(':input*');
      setDesk(room(1424), 1440);
    }
  });

  it('narrow: a file shown twice has one tab; wide again, both are back', () => {
    splitCurrent();
    const before = shown();
    setDesk(room(400), 400);
    expect(shown()).toBe('col(a.py b.py* | :console :input* :tests)');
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
