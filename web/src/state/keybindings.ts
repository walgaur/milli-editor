// Keyboard shortcuts: key combos as they're read, shown and looked up, and one window-level
// dispatcher. It runs in the capture phase, before any editor engine sees the key, so
// configured shortcuts behave the same in every engine. The actions are in actions.ts.
import type { ActionId } from '../actions';
import { isMac } from '../util/dom';
import { isLineAction, textareaLineAction } from '../util/textareaLines';
import { actionOf, actions, type ListedAction } from './actionRegistry';
import { store } from './appState';
import { isInBoard } from './board';
import { isInEditor } from './editorBridge';
import { isInTerminal } from './terminal';

/** The effective combo for an action ("" = unbound). */
export function bindingFor(id: ActionId, overrides = store.get().settings.keybindings): string {
  return overrides[id] ?? actionOf(id).key ?? '';
}

// ---------------------------------------------------------------- combos

const MODIFIER_ORDER = ['Mod', 'Ctrl', 'Alt', 'Shift'] as const;

/** Physical keys with a fixed label. */
const NAMED_KEYS: Record<string, string> = {
  Equal: '=',
  Minus: '-',
  NumpadAdd: '=',
  NumpadSubtract: '-',
  Slash: '/',
  NumpadDivide: '/',
  Backslash: '\\',
  BracketLeft: '[',
  BracketRight: ']',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Backquote: '`',
  Enter: 'Enter',
  NumpadEnter: 'Enter',
  Space: 'Space',
  Tab: 'Tab',
  Escape: 'Escape',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Insert: 'Insert',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  ArrowUp: 'ArrowUp',
  ArrowDown: 'ArrowDown',
  ArrowLeft: 'ArrowLeft',
  ArrowRight: 'ArrowRight',
};

/** Physical key → label, so shortcuts don't depend on Shift or keyboard layout. */
function keyFromCode(code: string, key: string): string | null {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^Numpad[0-9]$/.test(code)) return code.slice(6);
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
  if (NAMED_KEYS[code]) return NAMED_KEYS[code];
  // Unknown physical key: fall back to the produced character.
  if (key.length === 1) return key.toUpperCase();
  return null;
}

function isModifierKey(key: string): boolean {
  return key === 'Control' || key === 'Shift' || key === 'Alt' || key === 'Meta' || key === 'AltGraph';
}

/** Canonical combo for a key event, or null for a lone modifier press. */
export function comboFromEvent(e: KeyboardEvent): string | null {
  if (isModifierKey(e.key)) return null;
  const key = keyFromCode(e.code, e.key);
  if (!key) return null;
  const mac = isMac();
  const parts: string[] = [];
  if (mac ? e.metaKey : e.ctrlKey) parts.push('Mod');
  if (mac && e.ctrlKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  parts.push(key);
  return parts.join('+');
}

/** Normalizes a stored combo (modifier order, letter case) so lookups are exact. */
export function normalizeCombo(combo: string): string {
  if (!combo) return '';
  const parts = combo.split('+');
  // A trailing empty part means the key itself was "+" ("Mod++" splits to [..., "", ""]).
  const key = parts[parts.length - 1] === '' ? '+' : parts[parts.length - 1];
  const mods = new Set(parts.slice(0, -1).filter(Boolean));
  const ordered = MODIFIER_ORDER.filter((m) => mods.has(m));
  return [...ordered, key.length === 1 ? key.toUpperCase() : key].join('+');
}

const KEY_LABELS: Record<string, string> = {
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
};

/**
 * A label with the action's shortcut as set (Settings → Keyboard), "Save (Ctrl+S)", ⌘ on a
 * Mac; just the label when the action has none. Labels that show it follow
 * `s.settings.keybindings`.
 */
export function withShortcut(label: string, id: ActionId): string {
  const combo = formatCombo(bindingFor(id));
  return combo ? `${label} (${combo})` : label;
}

/** An action's shortcut where there's little room: "Ctrl ↵", "⌘ ↵", "Ctrl P" ("" when it has none). */
export function compactShortcut(id: ActionId): string {
  return formatCombo(bindingFor(id))
    .replace(/Enter$/, '↵')
    .replace(/(?<=.)\+(?=.)/g, ' ')
    .replace(/(?<=[⌘⌃⌥⇧])(?=[^⌘⌃⌥⇧ ])/, ' ');
}

/** Whether `text` is an action's shortcut as shown (formatCombo), or the key that closes things. */
export function isShortcutLabel(text: string): boolean {
  return text === 'Esc' || actions().some((a) => formatCombo(bindingFor(a.id)) === text);
}

/** Human-readable combo, e.g. "Ctrl+Shift+K" or "⌘⇧K" on macOS. */
export function formatCombo(combo: string): string {
  if (!combo) return '';
  const mac = isMac();
  const parts = normalizeCombo(combo).split('+');
  const key = parts.pop() ?? '';
  const label = KEY_LABELS[key] ?? key;
  const mods = parts.map((m) => {
    if (m === 'Mod') return mac ? '⌘' : 'Ctrl';
    if (m === 'Ctrl') return mac ? '⌃' : 'Ctrl';
    if (m === 'Alt') return mac ? '⌥' : 'Alt';
    if (m === 'Shift') return mac ? '⇧' : 'Shift';
    return m;
  });
  return mac ? [...mods, label].join('') : [...mods, label].join('+');
}

/**
 * Whether a combo is safe to bind: it must not swallow ordinary typing, so plain keys
 * (and Shift+key) are only allowed for function keys.
 */
export function isBindableCombo(combo: string): boolean {
  const parts = normalizeCombo(combo).split('+');
  const key = parts[parts.length - 1] ?? '';
  const mods = parts.slice(0, -1).filter((m) => m !== 'Shift');
  return mods.length > 0 || /^F\d+$/.test(key);
}

interface ComboIndex {
  overrides: Record<string, string>;
  /** Combo → the action it runs. */
  actions: Map<string, ListedAction>;
  /** Default combos of editor actions moved to another key (they must do nothing now). */
  rebound: Set<string>;
}
let comboIndex: ComboIndex | null = null;

/** Every binding, normalised once per keybindings setting (not on every keystroke). */
function indexFor(overrides: Record<string, string>): ComboIndex {
  if (comboIndex?.overrides === overrides) return comboIndex;
  const byCombo = new Map<string, ListedAction>();
  const rebound = new Set<string>();
  for (const a of actions()) {
    const combo = normalizeCombo(bindingFor(a.id, overrides));
    if (combo !== '' && !byCombo.has(combo)) byCombo.set(combo, a);
    if (a.editor && a.key && bindingFor(a.id, overrides) !== a.key) rebound.add(normalizeCombo(a.key));
  }
  comboIndex = { overrides, actions: byCombo, rebound };
  return comboIndex;
}

/** The action currently bound to a combo, if any. */
export function actionForCombo(combo: string, overrides = store.get().settings.keybindings): ListedAction | undefined {
  const wanted = normalizeCombo(combo);
  return wanted === '' ? undefined : indexFor(overrides).actions.get(wanted);
}

// ---------------------------------------------------------------- dispatch

/** True while the settings modal records a new shortcut (the dispatcher stands aside). */
let capturing = false;

export function setCapturingShortcut(on: boolean): void {
  capturing = on;
}

export function isCapturingShortcut(): boolean {
  return capturing;
}

/** A question (confirmDialog.ts) waits for its answer. */
const questionOpen = (): boolean => document.querySelector('.modal-backdrop:not(.closing) > [role="alertdialog"]') !== null;

/** Installs the single window-level shortcut dispatcher. */
export function installKeybindings(): void {
  window.addEventListener(
    'keydown',
    (e) => {
      if (capturing || e.isComposing) return;
      const combo = comboFromEvent(e);
      if (!combo) return;
      const overrides = store.get().settings.keybindings;
      const action = actionForCombo(combo, overrides);
      /** It's Milli's: neither the browser nor what the keyboard is in gets it. */
      const take = (run?: () => void): void => {
        e.preventDefault();
        e.stopPropagation();
        run?.();
      };
      const byKey = (): void => action?.run(true);
      // Nothing opens or runs over a question. The browser doesn't get the key either (Ctrl+P prints).
      if (action && questionOpen()) return take();
      // In the terminal, keys go to the shell (Ctrl+P, Ctrl+R, Ctrl+S…), except Milli's
      // terminal keys and a few that shells don't use.
      if (isInTerminal(e.target)) {
        if (action?.terminal) take(action.terminal === true ? byKey : action.terminal);
        return;
      }
      // On the board, keys go to Excalidraw (Ctrl+K makes a link, Ctrl+= zooms…), except
      // a few of Milli's own.
      if (isInBoard(e.target)) {
        if (action?.board) take(byKey);
        return;
      }
      if (action && !action.editor) return take(byKey);
      // Line actions also work in the panels' text boxes (STDIN, test case input and
      // expected output), with the same shortcuts as in the editor.
      if (action && isLineAction(action.id) && e.target instanceof HTMLTextAreaElement && e.target.matches(LINE_BOXES)) {
        const [box, line] = [e.target, action.id];
        return take(() => textareaLineAction(box, line));
      }
      // Other editor actions only apply while focus is in the editor.
      if (!isInEditor(e.target)) return;
      // Consumed even if the engine can't do it (e.g. Ctrl+D must not bookmark the page).
      if (action) return take(byKey);
      // An editor action moved to another key: its old default key must stop doing it,
      // even though the engine has its own built-in binding for that key.
      if (indexFor(overrides).rebound.has(combo)) take();
    },
    { capture: true },
  );
}

/** Text boxes where the line actions work outside the editor. */
const LINE_BOXES = 'textarea.stdin-input, textarea.case-code';
