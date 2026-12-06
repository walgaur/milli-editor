// Settings → Keyboard shortcuts: one row per action. Click a shortcut, press the new keys.
// Escape cancels, Backspace removes the shortcut, ↺ restores the default.
import { store } from '../state/appState';
import {
  ACTIONS,
  type ActionDef,
  actionForCombo,
  bindingFor,
  comboFromEvent,
  formatCombo,
  isBindableCombo,
  normalizeCombo,
  setCapturingShortcut,
} from '../state/keybindings';
import { updateSettings } from '../state/settings';
import { EDITOR_ENGINES } from '../state/settingsDefaults';
import { h } from '../util/dom';
import { icon } from '../util/icons';

export interface ShortcutsEditor {
  element: HTMLElement;
  sync(): void;
  /** Ends a recording in progress (the editor is going away; a removed button may not blur). */
  dispose(): void;
}

/** Stores a binding as an override, or drops the override when it equals the default. */
function setBinding(action: ActionDef, combo: string): void {
  updateSettings((d) => {
    if (normalizeCombo(combo) === normalizeCombo(action.defaultKey)) delete d.keybindings[action.id];
    else d.keybindings[action.id] = combo;
  });
}

function unsupportedNote(action: ActionDef): string {
  if (!action.unsupported?.length) return '';
  const names = action.unsupported.map((id) => EDITOR_ENGINES.find((e) => e.id === id)?.name ?? id);
  return `Not available in ${names.join(', ')}`;
}

export function shortcutsEditor(): ShortcutsEditor {
  const syncers: (() => void)[] = [];
  const rows: HTMLElement[] = [];
  let group = '';

  for (const action of ACTIONS) {
    if (action.group !== group) {
      group = action.group;
      rows.push(h('div', { class: 'shortcut-group', text: group }));
    }
    rows.push(shortcutRow(action, syncers));
  }

  const resetAll = h('button', {
    class: 'btn btn-small',
    text: 'Reset all shortcuts',
    on: { click: () => updateSettings((d) => (d.keybindings = {})) },
  });
  const element = h('div', { class: 'shortcuts-editor' }, [
    h('p', { class: 'settings-hint', text: 'Click a shortcut and press the new keys. Esc cancels, Backspace removes it.' }),
    ...rows,
    h('div', { class: 'shortcuts-footer' }, [resetAll]),
  ]);
  syncers.push(() => {
    resetAll.disabled = Object.keys(store.get().settings.keybindings).length === 0;
  });

  return { element, sync: () => syncers.forEach((fn) => fn()), dispose: () => setCapturingShortcut(false) };
}

function shortcutRow(action: ActionDef, syncers: (() => void)[]): HTMLElement {
  const keyButton = h('button', { class: 'shortcut-key', attrs: { 'aria-label': `Shortcut for ${action.label}` } });
  const reset = h('button', {
    class: 'icon-btn',
    title: 'Restore default',
    attrs: { 'aria-label': `Restore the default shortcut for ${action.label}` },
    on: { click: () => setBinding(action, action.defaultKey) },
  });
  reset.append(icon('reset', 14));
  const error = h('div', { class: 'shortcut-error' });
  error.hidden = true;
  const note = unsupportedNote(action);

  let recording = false;

  function render(): void {
    const combo = bindingFor(action.id);
    keyButton.classList.toggle('recording', recording);
    keyButton.classList.toggle('unbound', !combo && !recording);
    keyButton.textContent = recording ? 'Press keys…' : combo ? formatCombo(combo) : 'Not set';
    reset.hidden = !(action.id in store.get().settings.keybindings);
  }

  function stopRecording(): void {
    if (!recording) return;
    recording = false;
    setCapturingShortcut(false);
    render();
  }

  function showError(message: string): void {
    error.textContent = message;
    error.hidden = false;
  }

  keyButton.addEventListener('click', () => {
    if (recording) return;
    recording = true;
    error.hidden = true;
    setCapturingShortcut(true);
    render();
  });
  keyButton.addEventListener('blur', stopRecording);
  keyButton.addEventListener('keydown', (e) => {
    if (!recording) return;
    e.preventDefault();
    e.stopPropagation();
    const plain = !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
    if (plain && e.key === 'Escape') {
      stopRecording();
      return;
    }
    if (plain && (e.key === 'Backspace' || e.key === 'Delete')) {
      setBinding(action, '');
      stopRecording();
      return;
    }
    const combo = comboFromEvent(e);
    if (!combo) return; // a modifier on its own: keep waiting
    if (!isBindableCombo(combo)) {
      showError('Add Ctrl, Alt or ⌘ — plain keys are for typing.');
      return;
    }
    const taken = actionForCombo(combo);
    if (taken && taken.id !== action.id) {
      showError(`${formatCombo(combo)} is already used by “${taken.label}”. Change that one first.`);
      return;
    }
    error.hidden = true;
    setBinding(action, combo);
    stopRecording();
  });

  syncers.push(render);
  render();

  return h('div', { class: 'shortcut-row' }, [
    h('div', { class: 'shortcut-label' }, [h('span', { text: action.label }), note ? h('small', { text: note }) : null]),
    h('div', { class: 'shortcut-controls' }, [keyButton, reset]),
    error,
  ]);
}
