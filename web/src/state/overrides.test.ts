import { describe, expect, it, vi } from 'vitest';

vi.mock('../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/client')>()),
  patchState: async () => ({}),
}));

const { runOf, store } = await import('./appState');
const { fileDeleted } = await import('./files');
const { setLanguageOverride } = await import('./overrides');

describe('setLanguageOverride', () => {
  it("ends only that file's language question", () => {
    store.set({
      workspace: { root: '/w', name: 'w', sep: '/', temporary: false, prompt: false, missing: '', home: '/h', recent: [] },
      runs: { 'a.txt': { ...runOf('a.txt'), needsLanguage: true }, 'b.txt': { ...runOf('b.txt'), needsLanguage: true } },
    });
    const b = store.get().runs['b.txt'];
    setLanguageOverride('a.txt', 'python');
    expect(store.get().runs['a.txt'].needsLanguage).toBe(false);
    expect(store.get().runs['b.txt']).toBe(b); // untouched: still asking
    expect(store.get().overrides['/w/a.txt']).toBe('python');
  });

  it('goes with the file, or the folder, when it is deleted', () => {
    store.set({ overrides: { '/w/a.txt': 'c', '/w/lib/b.txt': 'c', '/w/lib/c.txt': 'c', '/w/library.txt': 'c' } });
    fileDeleted('a.txt');
    fileDeleted('lib');
    expect(store.get().overrides).toEqual({ '/w/library.txt': 'c' });
  });
});
