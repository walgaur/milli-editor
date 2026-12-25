import { beforeEach, describe, expect, it } from 'vitest';
import { dismissToast, showToast, store } from './appState';

const messages = () => store.get().toasts.map((t) => t.message);

describe('toasts', () => {
  beforeEach(() => store.set({ toasts: [] }));

  it('stack instead of replacing each other, oldest first', () => {
    showToast('Milli was updated', 'info', { label: 'Reload', run: () => {} });
    showToast("Couldn't save a.py");
    expect(messages()).toEqual(['Milli was updated', "Couldn't save a.py"]);
  });

  it('show the same note once: again, it starts over at the bottom', () => {
    showToast('Path copied', 'info');
    showToast('Saved', 'info');
    const first = store.get().toasts[0].id;
    showToast('Path copied', 'info');
    expect(messages()).toEqual(['Saved', 'Path copied']);
    expect(store.get().toasts[1].id).not.toBe(first);
  });

  it('keep at most four: the oldest without a button goes first', () => {
    showToast('Milli was updated', 'info', { label: 'Reload', run: () => {} });
    for (const m of ['one', 'two', 'three', 'four']) showToast(m);
    expect(messages()).toEqual(['Milli was updated', 'two', 'three', 'four']);
  });

  it('go when dismissed', () => {
    showToast('one');
    showToast('two');
    dismissToast(store.get().toasts[0].id);
    expect(messages()).toEqual(['two']);
  });
});
