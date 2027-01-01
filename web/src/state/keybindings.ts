// Keyboard shortcuts: the action list with defaults, key-combo parsing/formatting, and one
// window-level dispatcher. The dispatcher runs in the capture phase, before any editor
// engine sees the key, so configured shortcuts behave the same in every engine.
import { isMac } from '../util/dom';
import { isLineAction, textareaLineAction } from '../util/textareaLines';
import { store } from './appState';
import { isInBoard } from './board';
import { enterNextPane, maximizePane, splitCurrent, togglePanel } from './dock';
import { isInEditor, runEditorAction } from './editorBridge';
import { toggleBar } from './presets';
import { updateSettings } from './settings';
import { defaultSettings, defaultTerminal, FONT_SIZE_MAX, FONT_SIZE_MIN } from './settingsDefaults';
import { isInTerminal, newTerminal, splitTerminal, toggleTerminals } from './terminal';
import { toggleTimer } from './timer';

/** Actions implemented by the editor engines. */
export type EditorActionId =
  | 'find'
  | 'replace'
  | 'gotoLine'
  | 'moveLineUp'
  | 'moveLineDown'
  | 'copyLineUp'
  | 'copyLineDown'
  | 'deleteLine'
  | 'toggleComment'
  | 'addCursorAbove'
  | 'addCursorBelow'
  | 'selectNextOccurrence'
  | 'selectAllOccurrences';

/** Actions milli handles itself (they work anywhere in the UI). */
export type AppActionId =
  | 'run'
  | 'compileRun'
  | 'save'
  | 'quickOpen'
  | 'commandBar'
  | 'quickSettings'
  | 'openSettings'
  | 'fontIncrease'
  | 'fontDecrease'
  | 'fontReset'
  | 'toggleMinimap'
  | 'toggleTimer'
  | 'toggleTerminal'
  | 'newTerminal'
  | 'splitTerminal'
  | 'toggleBoard'
  | 'splitEditor'
  | 'maximizePane'
  | 'nextPane'
  | 'previousPane'
  | 'toggleBar';

export type ActionId = AppActionId | EditorActionId;

export interface ActionDef {
  id: ActionId;
  label: string;
  group: 'General' | 'Layout' | 'Terminal' | 'Editing' | 'Multiple cursors' | 'Search';
  scope: 'app' | 'editor';
  /** Default combo ("" = unbound by default). "Mod" is Ctrl, or Cmd on macOS. */
  defaultKey: string;
}

/** Every configurable action, in the order shown in Settings. Defaults follow VS Code. */
export const ACTIONS: readonly ActionDef[] = [
  { id: 'run', label: 'Run file', group: 'General', scope: 'app', defaultKey: 'Mod+Enter' },
  { id: 'compileRun', label: 'Compile and run file', group: 'General', scope: 'app', defaultKey: 'Mod+Shift+Enter' },
  { id: 'save', label: 'Save file', group: 'General', scope: 'app', defaultKey: 'Mod+S' },
  { id: 'quickOpen', label: 'Go to file (search files by name)', group: 'General', scope: 'app', defaultKey: 'Mod+P' },
  { id: 'commandBar', label: 'Command bar (files, actions and settings)', group: 'General', scope: 'app', defaultKey: 'Mod+K' },
  { id: 'quickSettings', label: 'Command bar, at the settings', group: 'General', scope: 'app', defaultKey: 'Mod+Shift+P' },
  { id: 'openSettings', label: 'Open settings', group: 'General', scope: 'app', defaultKey: 'Mod+,' },
  { id: 'fontIncrease', label: 'Increase font size', group: 'General', scope: 'app', defaultKey: 'Mod+=' },
  { id: 'fontDecrease', label: 'Decrease font size', group: 'General', scope: 'app', defaultKey: 'Mod+-' },
  { id: 'fontReset', label: 'Reset font size', group: 'General', scope: 'app', defaultKey: 'Mod+0' },
  { id: 'toggleMinimap', label: 'Toggle minimap', group: 'General', scope: 'app', defaultKey: '' },
  { id: 'toggleTimer', label: 'Start or pause the stopwatch or timer', group: 'General', scope: 'app', defaultKey: 'Alt+Shift+T' },
  { id: 'toggleTerminal', label: 'Show or hide the terminal', group: 'Terminal', scope: 'app', defaultKey: 'Mod+`' },
  { id: 'newTerminal', label: 'New terminal', group: 'Terminal', scope: 'app', defaultKey: 'Mod+Shift+`' },
  { id: 'splitTerminal', label: 'Split the terminal', group: 'Terminal', scope: 'app', defaultKey: 'Mod+Shift+5' },
  { id: 'toggleBoard', label: 'Show or hide the board', group: 'Layout', scope: 'app', defaultKey: 'Alt+Shift+B' },
  { id: 'splitEditor', label: 'Split the editor: the same file beside itself', group: 'Layout', scope: 'app', defaultKey: 'Mod+\\' },
  { id: 'maximizePane', label: 'Maximize the pane, or bring the rest back', group: 'Layout', scope: 'app', defaultKey: 'Mod+Shift+M' },
  { id: 'nextPane', label: 'Go to the next pane', group: 'Layout', scope: 'app', defaultKey: 'F6' },
  { id: 'previousPane', label: 'Go to the previous pane', group: 'Layout', scope: 'app', defaultKey: 'Shift+F6' },
  { id: 'toggleBar', label: 'Hide or show the top bar', group: 'Layout', scope: 'app', defaultKey: 'Alt+Shift+H' },
  { id: 'moveLineUp', label: 'Move line up', group: 'Editing', scope: 'editor', defaultKey: 'Alt+ArrowUp' },
  { id: 'moveLineDown', label: 'Move line down', group: 'Editing', scope: 'editor', defaultKey: 'Alt+ArrowDown' },
  { id: 'copyLineUp', label: 'Copy line up', group: 'Editing', scope: 'editor', defaultKey: 'Alt+Shift+ArrowUp' },
  { id: 'copyLineDown', label: 'Copy line down', group: 'Editing', scope: 'editor', defaultKey: 'Alt+Shift+ArrowDown' },
  { id: 'deleteLine', label: 'Delete line', group: 'Editing', scope: 'editor', defaultKey: 'Mod+Shift+K' },
  { id: 'toggleComment', label: 'Toggle line comment', group: 'Editing', scope: 'editor', defaultKey: 'Mod+/' },
  {
    id: 'addCursorAbove',
    label: 'Add cursor above',
    group: 'Multiple cursors',
    scope: 'editor',
    defaultKey: 'Mod+Alt+ArrowUp',
  },
  {
    id: 'addCursorBelow',
    label: 'Add cursor below',
    group: 'Multiple cursors',
    scope: 'editor',
    defaultKey: 'Mod+Alt+ArrowDown',
  },
  {
    id: 'selectNextOccurrence',
    label: 'Add next occurrence to selection',
    group: 'Multiple cursors',
    scope: 'editor',
    defaultKey: 'Mod+D',
  },
  {
    id: 'selectAllOccurrences',
    label: 'Select all occurrences',
    group: 'Multiple cursors',
    scope: 'editor',
    defaultKey: 'Mod+Shift+L',
  },
  { id: 'find', label: 'Find', group: 'Search', scope: 'editor', defaultKey: 'Mod+F' },
  { id: 'replace', label: 'Find and replace', group: 'Search', scope: 'editor', defaultKey: 'Mod+H' },
  { id: 'gotoLine', label: 'Go to line', group: 'Search', scope: 'editor', defaultKey: 'Mod+G' },
];

function actionDef(id: ActionId): ActionDef {
  const def = ACTIONS.find((a) => a.id === id);
  if (!def) throw new Error(`unknown action ${id}`);
  return def;
}

/** The effective combo for an action ("" = unbound). */
export function bindingFor(id: ActionId, overrides = store.get().settings.keybindings): string {
  return overrides[id] ?? actionDef(id).defaultKey;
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

/** Whether `text` is an action's shortcut as shown (formatCombo), or the key that closes things. */
export function isShortcutLabel(text: string): boolean {
  return text === 'Esc' || ACTIONS.some((a) => formatCombo(bindingFor(a.id)) === text);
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
  actions: Map<string, ActionDef>;
  /** Default combos of editor actions moved to another key (they must do nothing now). */
  rebound: Set<string>;
}
let comboIndex: ComboIndex | null = null;

/** Every binding, normalised once per keybindings setting (not on every keystroke). */
function indexFor(overrides: Record<string, string>): ComboIndex {
  if (comboIndex?.overrides === overrides) return comboIndex;
  const actions = new Map<string, ActionDef>();
  const rebound = new Set<string>();
  for (const a of ACTIONS) {
    const combo = normalizeCombo(bindingFor(a.id, overrides));
    if (combo !== '' && !actions.has(combo)) actions.set(combo, a);
    if (a.scope === 'editor' && bindingFor(a.id, overrides) !== a.defaultKey) rebound.add(normalizeCombo(a.defaultKey));
  }
  comboIndex = { overrides, actions, rebound };
  return comboIndex;
}

/** The action currently bound to a combo, if any. */
export function actionForCombo(combo: string, overrides = store.get().settings.keybindings): ActionDef | undefined {
  const wanted = normalizeCombo(combo);
  return wanted === '' ? undefined : indexFor(overrides).actions.get(wanted);
}

// ---------------------------------------------------------------- dispatch

export interface AppActionHandlers {
  run(): void;
  compileRun(): void;
  save(): void;
  quickOpen(): void;
  commandBar(): void;
  quickSettings(): void;
  openSettings(): void;
}

/** Changes the font size by `delta` (0 = reset), clamped and persisted. */
export function changeFontSize(delta: number): void {
  const next = delta === 0 ? defaultSettings().editor.fontSize : store.get().settings.editor.fontSize + delta;
  const size = Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, next));
  updateSettings((d) => (d.editor.fontSize = size));
}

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
export function installKeybindings(app: AppActionHandlers): void {
  const runApp: Record<AppActionId, () => void> = {
    run: app.run,
    compileRun: app.compileRun,
    save: app.save,
    quickOpen: app.quickOpen,
    commandBar: app.commandBar,
    quickSettings: app.quickSettings,
    openSettings: app.openSettings,
    fontIncrease: () => changeFontSize(1),
    fontDecrease: () => changeFontSize(-1),
    fontReset: () => changeFontSize(0),
    toggleMinimap: () => {
      const on = !store.get().settings.editor.minimap;
      updateSettings((d) => (d.editor.minimap = on));
    },
    toggleTimer: () => toggleTimer(),
    toggleTerminal: toggleTerminals,
    newTerminal: () => void newTerminal(),
    splitTerminal: () => void splitTerminal('right'),
    toggleBoard: () => togglePanel(':board'),
    splitEditor: splitCurrent,
    maximizePane: () => maximizePane(),
    nextPane: () => enterNextPane(1),
    previousPane: () => enterNextPane(-1),
    toggleBar,
  };

  window.addEventListener(
    'keydown',
    (e) => {
      if (capturing || e.isComposing) return;
      const combo = comboFromEvent(e);
      if (!combo) return;
      const overrides = store.get().settings.keybindings;
      const action = actionForCombo(combo, overrides);
      // Nothing opens or runs over a question. The browser doesn't get the key either (Ctrl+P prints).
      if (action && questionOpen()) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      // In the terminal, keys go to the shell (Ctrl+P, Ctrl+R, Ctrl+S…), except Milli's
      // terminal keys and a few that shells don't use.
      if (isInTerminal(e.target)) {
        if (action && TERMINAL_KEYS.has(action.id)) {
          e.preventDefault();
          e.stopPropagation();
          runApp[action.id as AppActionId]();
        } else if (action?.id === 'fontIncrease' || action?.id === 'fontDecrease' || action?.id === 'fontReset') {
          // The terminal's own font size.
          e.preventDefault();
          e.stopPropagation();
          changeTerminalFontSize(action.id === 'fontIncrease' ? 1 : action.id === 'fontDecrease' ? -1 : 0);
        }
        return;
      }
      // On the board, keys go to Excalidraw (Ctrl+K makes a link, Ctrl+= zooms…), except
      // a few of Milli's own.
      if (isInBoard(e.target)) {
        if (action && BOARD_KEYS.has(action.id)) {
          e.preventDefault();
          e.stopPropagation();
          runApp[action.id as AppActionId]();
        }
        return;
      }
      if (action?.scope === 'app') {
        e.preventDefault();
        e.stopPropagation();
        runApp[action.id as AppActionId]();
        return;
      }
      // Line actions also work in the I/O tab's text boxes (STDIN, test case input and
      // expected output), with the same shortcuts as in the editor.
      if (action && isLineAction(action.id) && e.target instanceof HTMLTextAreaElement && e.target.matches(LINE_BOXES)) {
        e.preventDefault();
        e.stopPropagation();
        textareaLineAction(e.target, action.id);
        return;
      }
      // Other editor actions only apply while focus is in the editor.
      if (!isInEditor(e.target)) return;
      if (action) {
        // Consumed even if the engine can't do it (e.g. Ctrl+D must not bookmark the page).
        e.preventDefault();
        e.stopPropagation();
        runEditorAction(action.id as EditorActionId);
        return;
      }
      // An editor action moved to another key: its old default key must stop doing it,
      // even though the engine has its own built-in binding for that key.
      if (indexFor(overrides).rebound.has(combo)) {
        e.preventDefault();
        e.stopPropagation();
      }
    },
    { capture: true },
  );
}

/** App actions that work while the terminal has focus (the rest of the keys go to the shell). */
const TERMINAL_KEYS = new Set<ActionId>([
  'toggleTerminal',
  'toggleBoard',
  'newTerminal',
  'splitTerminal',
  'quickSettings',
  'openSettings',
  'toggleTimer',
  'run',
  'compileRun',
  'maximizePane',
  'toggleBar',
]);

/** App actions that work while the board has focus (the rest of the keys go to Excalidraw). */
const BOARD_KEYS = new Set<ActionId>([
  'toggleBoard',
  'run',
  'compileRun',
  'save',
  'quickOpen',
  'quickSettings',
  'openSettings',
  'toggleTimer',
  'toggleTerminal',
  'maximizePane',
  'nextPane',
  'previousPane',
  'toggleBar',
]);

/** Changes the terminal's own font size by `delta` (0 = reset); the editor's stays as it is. */
export function changeTerminalFontSize(delta: number): void {
  const next = delta === 0 ? defaultTerminal().fontSize : store.get().settings.terminal.fontSize + delta;
  const size = Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, next));
  updateSettings((d) => (d.terminal.fontSize = size));
}

/** Text boxes where the line actions work outside the editor. */
const LINE_BOXES = 'textarea.stdin-input, textarea.case-code';
