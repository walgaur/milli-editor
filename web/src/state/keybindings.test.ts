import { describe, expect, it } from 'vitest';
import { ACTIONS } from '../actions';
import { actions, registerActions } from './actionRegistry';
import { actionForCombo, bindingFor, comboFromEvent, compactShortcut, formatCombo, isBindableCombo, normalizeCombo } from './keybindings';

registerActions(ACTIONS);

/** A key press as the browser reports it (not on a Mac: Ctrl is Mod). */
const press = (code: string, key: string, mods: Partial<KeyboardEvent> = {}): KeyboardEvent =>
  ({ code, key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods }) as KeyboardEvent;

describe('keyboard shortcuts', () => {
  it('normalizes a combo: modifiers in one order, letters upper case, "+" as a key', () => {
    expect(normalizeCombo('Shift+Mod+k')).toBe('Mod+Shift+K');
    expect(normalizeCombo('Alt+Ctrl+Mod+Enter')).toBe('Mod+Ctrl+Alt+Enter');
    expect(normalizeCombo('Mod++')).toBe('Mod++');
    expect(normalizeCombo('')).toBe('');
  });

  it('reads a key press by its physical key, whatever the layout or Shift makes of it', () => {
    expect(comboFromEvent(press('KeyS', 's', { ctrlKey: true }))).toBe('Mod+S');
    expect(comboFromEvent(press('Digit1', '!', { ctrlKey: true, shiftKey: true }))).toBe('Mod+Shift+1');
    expect(comboFromEvent(press('Equal', '+', { ctrlKey: true }))).toBe('Mod+=');
    expect(comboFromEvent(press('Backquote', '`', { ctrlKey: true }))).toBe('Mod+`');
    expect(comboFromEvent(press('F5', 'F5'))).toBe('F5');
    expect(comboFromEvent(press('ShiftLeft', 'Shift', { shiftKey: true }))).toBeNull(); // a modifier alone
  });

  it('shows a combo the way the keyboard says it', () => {
    expect(formatCombo('Mod+Shift+k')).toBe('Ctrl+Shift+K');
    expect(formatCombo('Alt+ArrowUp')).toBe('Alt+↑');
    expect(formatCombo('')).toBe('');
    expect(compactShortcut('run')).toBe('Ctrl ↵');
    expect(compactShortcut('quickOpen')).toBe('Ctrl P');
    expect(compactShortcut('logOut')).toBe(''); // it has none at first
  });

  it("doesn't let a shortcut swallow ordinary typing", () => {
    expect(isBindableCombo('Mod+S')).toBe(true);
    expect(isBindableCombo('F5')).toBe(true);
    expect(isBindableCombo('K')).toBe(false);
    expect(isBindableCombo('Shift+K')).toBe(false);
  });

  it('finds the action a combo runs, following what was rebound', () => {
    expect(bindingFor('save', {})).toBe('Mod+S');
    expect(actionForCombo('Mod+s', {})?.id).toBe('save');
    const moved = { save: 'Mod+Alt+S' };
    expect(actionForCombo('Mod+Alt+S', moved)?.id).toBe('save');
    expect(actionForCombo('Mod+S', moved)).toBeUndefined();
    expect(actionForCombo('Mod+S', { save: '' })).toBeUndefined(); // unbound
  });
});

describe('the list of actions', () => {
  it('gives no two the same shortcut, and none that swallows typing', () => {
    const keys = actions().flatMap((a) => (a.key ? [normalizeCombo(a.key)] : []));
    expect(keys.filter((k, i) => keys.indexOf(k) !== i)).toEqual([]);
    expect(keys.filter((k) => !isBindableCombo(k))).toEqual([]);
  });

  it('keeps each group together, as Settings shows them', () => {
    const groups = actions()
      .map((a) => a.group)
      .filter((g, i, all) => g !== all[i - 1]);
    expect(groups).toEqual([...new Set(groups)]);
  });
});
