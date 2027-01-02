// What the page remembers of its layout has to be named where it's saved and where it's
// loaded: a field forgotten in one of them would be lost without a word.
import { expect, it, vi } from 'vitest';
import type { State, StatePatch } from '../api/types';
import type { FakeServer } from '../testing/fakeServer';

const server = vi.hoisted(() => ({ fake: undefined as unknown as FakeServer }));
vi.mock('../api/client', async (importOriginal) => {
  const { FakeServer } = await import('../testing/fakeServer');
  server.fake = new FakeServer();
  return server.fake.client(await importOriginal<typeof import('../api/client')>());
});

const { DEFAULT_LAYOUT, DEFAULT_TIMER, setLayout, store } = await import('./appState');
const { applyServerState, flushLayout, resizeLayout } = await import('./layout');

/** The state of a Milli that was never used. */
const emptyState: State = {
  ...DEFAULT_LAYOUT,
  lastFolder: '',
  recentFolders: [],
  recentFiles: {},
  expandedFolders: {},
  openFiles: {},
  languageOverrides: {},
  layout: '',
  timer: DEFAULT_TIMER,
};

/** Another value of the same kind. */
function changed(value: unknown): unknown {
  if (typeof value === 'boolean') return !value;
  if (typeof value === 'number') return value + 7;
  return Object.fromEntries(Object.entries(value as object).map(([k, v]) => [k, changed(v)]));
}

it.each(Object.keys(DEFAULT_LAYOUT) as (keyof typeof DEFAULT_LAYOUT)[])('%s is saved and comes back', (key) => {
  server.fake.patches = [];
  setLayout(DEFAULT_LAYOUT);
  const wanted = { ...DEFAULT_LAYOUT, [key]: changed(DEFAULT_LAYOUT[key]) };
  resizeLayout({ [key]: wanted[key] });
  flushLayout();
  return vi.waitFor(() => {
    expect(server.fake.patches).toHaveLength(1);
    setLayout(DEFAULT_LAYOUT);
    applyServerState({ ...emptyState, ...(server.fake.patches[0] as StatePatch) });
    expect(store.get().layout).toEqual(wanted);
  });
});
