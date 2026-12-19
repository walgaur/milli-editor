// The settings offered in two places, defined once: the Settings window (a row in its
// section) and the command bar (Ctrl+K). Each one's label, hint, search words and, for
// switches and numbers, its range and how it reads and changes the settings. The controls
// themselves stay where they're drawn (settings/controls.ts, commandBar/items.ts).
import type { Settings } from '../../api/types';
import {
  AUTO_SAVE_DELAY_MAX,
  AUTO_SAVE_DELAY_MIN,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  MEMORY_LIMIT_MAX_MB,
  MEMORY_LIMIT_MIN_MB,
  OUTPUT_LIMIT_MAX_MB,
  OUTPUT_LIMIT_MIN_MB,
  SCROLLBACK_MAX,
  SCROLLBACK_MIN,
  SIGN_OUT_AFTER_MAX,
  SIGN_OUT_AFTER_MIN,
  UI_FONT_SIZE_MAX,
  UI_FONT_SIZE_MIN,
} from '../../state/settingsDefaults';
import type { SettingsTab } from './tabs';

interface Base {
  tab: SettingsTab;
  /** In the Settings window, under its section's name. */
  label: string;
  /** In the command bar, where no section gives the context ("Editor font size"). */
  quickLabel?: string;
  hint?: string;
  /** More words search finds it by (its label and section count too). */
  keywords: string;
}

export interface ToggleSetting extends Base {
  kind: 'toggle';
  get(s: Settings): boolean;
  set(draft: Settings, on: boolean): void;
}

export interface NumberSetting extends Base {
  kind: 'number';
  min: number;
  max: number;
  unit: string;
  get(s: Settings): number;
  set(draft: Settings, n: number): void;
}

/** A setting with its own kind of control (a choice list, a font picker, the layout). */
export interface OtherSetting extends Base {
  kind: 'other';
}

export type SettingDef = ToggleSetting | NumberSetting | OtherSetting;

export const SETTINGS = {
  theme: { kind: 'other', tab: 'appearance', label: 'Theme', keywords: 'dark light mode' },
  appFont: {
    kind: 'other',
    tab: 'appearance',
    label: 'App font',
    hint: 'Menus, panels and buttons. The editor and the terminal each have their own font.',
    keywords: 'typeface interface ui inter menus',
  },
  appFontSize: {
    kind: 'number',
    tab: 'appearance',
    label: 'App font size',
    hint: 'Menus, panels, buttons and tabs. The editor and the terminal each have their own size.',
    keywords: 'ui interface text bigger smaller zoom menus scale',
    min: UI_FONT_SIZE_MIN,
    max: UI_FONT_SIZE_MAX,
    unit: 'px',
    get: (s) => s.editor.uiFontSize,
    set: (d, n) => {
      d.editor.uiFontSize = n;
    },
  },
  engine: {
    kind: 'other',
    tab: 'editor',
    label: 'Editor engine',
    hint: 'Open files carry over; undo history restarts.',
    keywords: 'monaco codemirror ace',
  },
  colorTheme: {
    kind: 'other',
    tab: 'editor',
    label: 'Color theme',
    hint: 'Each editor engine has its own themes and remembers its choice.',
    keywords: 'colour scheme syntax highlighting',
  },
  fontSize: {
    kind: 'number',
    tab: 'editor',
    label: 'Font size',
    quickLabel: 'Editor font size',
    hint: 'The terminal has its own.',
    keywords: 'zoom text bigger smaller',
    min: FONT_SIZE_MIN,
    max: FONT_SIZE_MAX,
    unit: 'px',
    get: (s) => s.editor.fontSize,
    set: (d, n) => {
      d.editor.fontSize = n;
    },
  },
  tabSize: { kind: 'other', tab: 'editor', label: 'Tab size', keywords: 'indent indentation spaces' },
  wordWrap: {
    kind: 'toggle',
    tab: 'editor',
    label: 'Word wrap',
    hint: 'Long lines wrap instead of scrolling sideways.',
    keywords: 'line wrapping long lines',
    get: (s) => s.editor.wordWrap,
    set: (d, on) => {
      d.editor.wordWrap = on;
    },
  },
  minimap: {
    kind: 'toggle',
    tab: 'editor',
    label: 'Minimap',
    hint: 'Code overview on the right edge. Click or drag it to scroll.',
    keywords: 'overview',
    get: (s) => s.editor.minimap,
    set: (d, on) => {
      d.editor.minimap = on;
    },
  },
  smoothCaret: {
    kind: 'toggle',
    tab: 'editor',
    label: 'Smooth caret',
    hint: 'Animated cursor movement (Monaco, CodeMirror, Ace).',
    keywords: 'cursor animation',
    get: (s) => s.editor.smoothCaret,
    set: (d, on) => {
      d.editor.smoothCaret = on;
    },
  },
  autoSave: {
    kind: 'other',
    tab: 'editor',
    label: 'Autosave',
    hint: 'Saves edited files by themselves. Ctrl+S always saves.',
    keywords: 'auto save autosave saving delay focus',
  },
  autoSaveDelay: {
    kind: 'number',
    tab: 'editor',
    label: 'Autosave delay',
    hint: 'With After a delay: how long after you stop typing.',
    keywords: 'auto save autosave delay milliseconds',
    min: AUTO_SAVE_DELAY_MIN,
    max: AUTO_SAVE_DELAY_MAX,
    unit: 'ms',
    get: (s) => s.editor.autoSaveDelay,
    set: (d, n) => {
      d.editor.autoSaveDelay = n;
    },
  },
  editorFont: {
    kind: 'other',
    tab: 'editor',
    label: 'Font',
    quickLabel: 'Editor font',
    hint: 'Fonts installed on this computer. Also used for STDIN and the output; the terminal has its own.',
    keywords: 'typeface family monospace',
  },
  testCases: {
    kind: 'other', // part of the layout, not the settings
    tab: 'running',
    label: 'Test cases',
    hint: 'I/O tab: several inputs per file, each with its own output and an optional expected output to check it against. Same as the switch above the panel.',
    keywords: 'leetcode expected output input stdin',
  },
  orphanCases: {
    kind: 'other',
    tab: 'running',
    label: 'Test cases whose file is gone',
    hint: 'A file renamed, moved or deleted outside Milli (in a terminal, with git) leaves its test cases behind. Give them to a file, or delete them.',
    keywords: 'orphans lost missing renamed moved deleted test cases tests .milli',
  },
  memoryLimit: {
    kind: 'number',
    tab: 'running',
    label: 'Memory limit (MB)',
    quickLabel: 'Memory limit',
    hint: 'Applies to the running program, not the compiler.',
    keywords: 'ram limits',
    min: MEMORY_LIMIT_MIN_MB,
    max: MEMORY_LIMIT_MAX_MB,
    unit: 'MB',
    get: (s) => s.limits.memoryLimitMB,
    set: (d, n) => {
      d.limits.memoryLimitMB = n;
    },
  },
  outputLimit: {
    kind: 'number',
    tab: 'running',
    label: 'Output limit (MB)',
    quickLabel: 'Output limit',
    hint: 'stdout and stderr combined.',
    keywords: 'limits stdout stderr',
    min: OUTPUT_LIMIT_MIN_MB,
    max: OUTPUT_LIMIT_MAX_MB,
    unit: 'MB',
    get: (s) => s.limits.outputLimitMB,
    set: (d, n) => {
      d.limits.outputLimitMB = n;
    },
  },
  signOutAfter: {
    kind: 'number',
    tab: 'general',
    label: 'Sign out after (minutes)',
    quickLabel: 'Sign out after',
    hint: 'With a password: minutes without typing, clicking or scrolling before Milli signs this browser out.',
    keywords: 'password session idle unused timeout log out security',
    min: SIGN_OUT_AFTER_MIN,
    max: SIGN_OUT_AFTER_MAX,
    unit: 'min',
    get: (s) => s.access.signOutAfter,
    set: (d, n) => {
      d.access.signOutAfter = n;
    },
  },
  terminal: {
    kind: 'toggle',
    tab: 'terminal',
    label: 'Terminal',
    hint: 'Turning it off closes the terminals that are open.',
    keywords: 'shell console bash zsh enable',
    get: (s) => s.terminal.enabled,
    set: (d, on) => {
      d.terminal.enabled = on;
    },
  },
  terminalMode: {
    kind: 'other',
    tab: 'terminal',
    label: 'Mode',
    quickLabel: 'Terminal mode',
    hint: 'Drop-down slides down over the editor and hides again; Bottom panel sits below the editor.',
    keywords: 'quake dropdown panel dock position shell',
  },
  terminalColorTheme: {
    kind: 'other',
    tab: 'terminal',
    label: 'Color theme',
    quickLabel: 'Terminal color theme',
    hint: 'Match editor uses the editor’s colors.',
    keywords: 'colour scheme palette shell',
  },
  terminalCursor: {
    kind: 'other',
    tab: 'terminal',
    label: 'Cursor',
    quickLabel: 'Terminal cursor',
    keywords: 'caret block bar underline shell',
  },
  terminalCursorBlink: {
    kind: 'toggle',
    tab: 'terminal',
    label: 'Cursor blinks',
    quickLabel: 'Terminal cursor blinks',
    keywords: 'caret blink shell',
    get: (s) => s.terminal.cursorBlink,
    set: (d, on) => {
      d.terminal.cursorBlink = on;
    },
  },
  copyOnSelect: {
    kind: 'toggle',
    tab: 'terminal',
    label: 'Copy on select',
    hint: 'Selected text is copied right away. Ctrl+Shift+C copies and Ctrl+Shift+V pastes either way.',
    keywords: 'clipboard terminal shell',
    get: (s) => s.terminal.copyOnSelect,
    set: (d, on) => {
      d.terminal.copyOnSelect = on;
    },
  },
  scrollback: {
    kind: 'number',
    tab: 'terminal',
    label: 'Scrollback (lines)',
    quickLabel: 'Terminal scrollback',
    hint: `How much output each terminal keeps (${SCROLLBACK_MIN.toLocaleString()} to ${SCROLLBACK_MAX.toLocaleString()}).`,
    keywords: 'history buffer lines shell',
    min: SCROLLBACK_MIN,
    max: SCROLLBACK_MAX,
    unit: 'lines',
    get: (s) => s.terminal.scrollback,
    set: (d, n) => {
      d.terminal.scrollback = n;
    },
  },
  shell: {
    kind: 'other',
    tab: 'terminal',
    label: 'Shell',
    quickLabel: 'Terminal shell',
    hint: 'A program and its arguments, like /usr/bin/fish or bash --login. Used by new terminals.',
    keywords: 'bash zsh fish program terminal',
  },
  terminalRemote: {
    kind: 'toggle',
    tab: 'terminal',
    label: 'Allow in browsers on other machines',
    quickLabel: 'Terminal in browsers on other machines',
    hint: 'In a browser on another machine (or through a reverse proxy), the terminal stays off unless this is on: it is a shell on the computer Milli runs on.',
    keywords: 'remote security network host proxy shell',
    get: (s) => s.terminal.allowRemote,
    set: (d, on) => {
      d.terminal.allowRemote = on;
    },
  },
  terminalFontSize: {
    kind: 'number',
    tab: 'terminal',
    label: 'Font size',
    quickLabel: 'Terminal font size',
    hint: 'Its own, apart from the editor’s. Zoom keys and Ctrl+wheel in the terminal change it.',
    keywords: 'text bigger smaller zoom shell',
    min: FONT_SIZE_MIN,
    max: FONT_SIZE_MAX,
    unit: 'px',
    get: (s) => s.terminal.fontSize,
    set: (d, n) => {
      d.terminal.fontSize = n;
    },
  },
  terminalFont: {
    kind: 'other',
    tab: 'terminal',
    label: 'Font',
    quickLabel: 'Terminal font',
    hint: 'Its own, apart from the editor’s.',
    keywords: 'typeface family monospace shell',
  },
  systemUsage: {
    kind: 'toggle',
    tab: 'general',
    label: 'System usage',
    hint: 'Live CPU and memory use and the open folder’s size in the status bar, and the running program’s CPU and memory.',
    keywords: 'status bar cpu memory disk folder size',
    get: (s) => s.editor.showSystemUsage,
    set: (d, on) => {
      d.editor.showSystemUsage = on;
    },
  },
} satisfies Record<string, SettingDef>;

/** The name a setting goes by in the command bar. */
export function quickLabel(def: SettingDef): string {
  return def.quickLabel ?? def.label;
}
