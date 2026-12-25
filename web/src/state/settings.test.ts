import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Settings } from '../api/types';

// A fake server: settings.toml with a version that changes on every save, and saves that
// only finish when the test lets them (so one can still be on its way when the next starts).
const server = vi.hoisted(() => ({
  version: 1,
  saved: [] as Settings[],
  waiting: [] as (() => void)[],
}));

vi.mock('../api/client', async (importOriginal) => {
  const real = await importOriginal<typeof import('../api/client')>();
  return {
    ...real,
    getSettings: async () => ({ ...(server.saved.at(-1) ?? {}), version: String(server.version) }),
    putSettings: (s: Settings) =>
      new Promise<Settings>((resolve, reject) => {
        server.waiting.push(() => {
          if (s.version !== String(server.version)) {
            reject(new real.ApiError(409, 'conflict', 'settings.toml changed'));
            return;
          }
          server.version++;
          server.saved.push(s);
          resolve({ ...s, version: String(server.version) });
        });
      }),
  };
});

const { store } = await import('./appState');
const { cancelPreview, previewSettings, settingsSaved, updateSettings } = await import('./settings');
const { changeFontSize } = await import('./keybindings');

/** Lets every save that reached the server finish, until none is left. */
async function finishSaves(): Promise<void> {
  for (let i = 0; i < 20; i++) {
    await vi.advanceTimersByTimeAsync(1000);
    const next = server.waiting.shift();
    if (!next) {
      if (server.waiting.length === 0) return;
      continue;
    }
    next();
  }
}

describe('saving settings', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    server.version = 1;
    server.saved = [];
    server.waiting = [];
    store.set({ settings: { ...store.get().settings, version: '1' }, toasts: [] });
  });

  it('sends one save at a time, each with the version the last one got back', async () => {
    const tabSize = store.get().settings.editor.tabSize;
    updateSettings((s) => {
      s.editor.fontSize = 15;
    });
    await vi.advanceTimersByTimeAsync(1000); // the first save is on its way…
    expect(server.waiting).toHaveLength(1);
    updateSettings((s) => {
      s.editor.tabSize = 2;
    });
    await vi.advanceTimersByTimeAsync(1000); // …and the second waits for it
    expect(server.waiting).toHaveLength(1);

    const done = settingsSaved();
    await finishSaves();
    await done;
    expect(server.saved.map((s) => [s.editor.fontSize, s.editor.tabSize])).toEqual([
      [15, tabSize],
      [15, 2],
    ]);
    expect(store.get().toasts).toEqual([]); // no false "changed on disk"
    expect(store.get().settings.version).toBe(String(server.version));
  });

  it('saves the chosen settings, not a preview being shown', async () => {
    const theme = store.get().settings.editor.theme;
    updateSettings((s) => {
      s.editor.fontSize = 16;
    });
    previewSettings((s) => {
      s.editor.theme = theme === 'dark' ? 'light' : 'dark';
    });
    await finishSaves();
    expect(server.saved.at(-1)?.editor.theme).toBe(theme);
    expect(server.saved.at(-1)?.editor.fontSize).toBe(16);

    // The preview is still shown; cancelling it keeps the version the save got back.
    expect(store.get().settings.editor.theme).not.toBe(theme);
    cancelPreview();
    expect(store.get().settings.editor.theme).toBe(theme);
    expect(store.get().settings.version).toBe(String(server.version));
  });

  it('applies the change on top when settings.toml changed on disk', async () => {
    server.version = 7; // edited by hand
    updateSettings((s) => {
      s.editor.fontSize = 18;
    });
    await finishSaves();
    expect(server.saved.at(-1)?.editor.fontSize).toBe(18);
    expect(store.get().toasts.at(-1)?.kind).toBe('info');
    expect(store.get().settings.version).toBe(String(server.version));
  });

  it('a step applied again after a conflict sets the same size, not one more step', async () => {
    const size = store.get().settings.editor.fontSize;
    // settings.toml changed meanwhile, and already has the bigger size (the same change, saved elsewhere).
    server.saved.push({ ...store.get().settings, editor: { ...store.get().settings.editor, fontSize: size + 1 } });
    server.version = 7;
    changeFontSize(1);
    await finishSaves();
    expect(server.saved.at(-1)?.editor.fontSize).toBe(size + 1);
  });
});
