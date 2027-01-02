// Every setting the Settings window offers, defined once: which setting it is (its path in the
// settings document), which tab it's on, and its label, hint and search words. The Settings
// window and the command bar (Ctrl+K) show them from here, and each tab's Reset resets the
// settings on it (reset.ts). A test checks every setting has exactly one entry. For switches and
// numbers, the range and how to read and change the value come from the server's rules; other
// controls stay where they're drawn (settings/controls.ts, commandBar/items.ts).
import type { Settings } from '../../api/types';
import { store } from '../../state/appState';
import { refreshLanguages } from '../../state/languages';
import { resetPanes } from '../../state/presets';
import { fieldOf, putSetting, settingAt } from '../../state/settingsDefaults';
import type { NumberPath, SettingPath, TogglePath } from '../../state/settingsRules.gen';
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
  /** What its tab's Reset confirm calls it, when not its label. */
  resetText?: string;
  /** What Reset does, when not putting the setting back to its default (`all`: part of Reset All). */
  reset?(s: Settings, d: Settings, all: boolean): void;
  /** What else changes after a reset, once saved. */
  afterReset?(): void;
}

export interface ToggleSetting extends Base {
  kind: 'toggle';
  setting: TogglePath;
  get(s: Settings): boolean;
  set(draft: Settings, on: boolean): void;
}

export interface NumberSetting extends Base {
  kind: 'number';
  setting: NumberPath;
  min: number;
  max: number;
  unit: string;
  get(s: Settings): number;
  set(draft: Settings, n: number): void;
}

/** A setting with its own kind of control (a choice list, a font picker, a whole tab); or, without one, not a setting (the layout, a tool). */
export interface OtherSetting extends Base {
  kind: 'other';
  setting?: SettingPath;
}

export type SettingDef = ToggleSetting | NumberSetting | OtherSetting;

function toggle(setting: TogglePath, base: Base): ToggleSetting {
  return {
    kind: 'toggle',
    setting,
    ...base,
    get: (s) => settingAt(s, setting) as boolean,
    set: (d, on) => putSetting(d, setting, on),
  };
}

function number(setting: NumberPath, unit: string, base: Base): NumberSetting {
  const { min = 0, max = 0 } = fieldOf(setting);
  return {
    kind: 'number',
    setting,
    min,
    max,
    unit,
    ...base,
    get: (s) => settingAt(s, setting) as number,
    set: (d, n) => putSetting(d, setting, n),
  };
}

function other(setting: SettingPath | null, base: Base): OtherSetting {
  return { kind: 'other', ...(setting ? { setting } : {}), ...base };
}

const scrollback = fieldOf('terminal.scrollback');

export const SETTINGS = {
  // Appearance
  theme: other('editor.theme', {
    tab: 'appearance',
    label: 'Theme',
    hint: "Milli's own colours. The editor keeps its colour theme (Editor > Color theme); only Default follows this.",
    keywords: 'dark light mode',
  }),
  accent: other('editor.accent', {
    tab: 'appearance',
    label: 'Accent colour',
    hint: 'Run, the active tab, selection and focus. Shades are worked out for light and dark.',
    keywords: 'color highlight tint',
  }),
  appFont: other('editor.uiFont', {
    tab: 'appearance',
    label: 'App font',
    hint: 'Menus, panels and buttons. The editor and the terminal each have their own font.',
    keywords: 'typeface interface ui inter menus',
  }),
  appFontSize: number('editor.uiFontSize', 'px', {
    tab: 'appearance',
    label: 'App font size',
    hint: 'Menus, panels, buttons and tabs. The editor and the terminal each have their own size.',
    keywords: 'ui interface text bigger smaller zoom menus scale',
  }),
  animations: toggle('editor.animations', {
    tab: 'appearance',
    label: 'Animations',
    hint: 'Off too while your system asks for less motion.',
    keywords: 'motion movement transitions effects reduced',
  }),

  // Layout (kept with the panes, not among the settings)
  layouts: other(null, {
    tab: 'layout',
    label: 'Layouts',
    hint: 'Your files stay open, and the terminals keep running.',
    keywords: 'panes arrange arrangement default below board split mine save preset',
    resetText: 'Where the panes are, and the top bar (the layouts you saved stay)',
    afterReset: resetPanes,
  }),
  places: other(null, {
    tab: 'layout',
    label: 'Panels',
    hint: 'Press a place to put the panel there, or to hide it.',
    keywords: 'places left right bottom floating window drop-down dock move hide files console input output tests result terminal board',
  }),
  topBar: other(null, {
    tab: 'layout',
    label: 'Top bar',
    hint: 'Hidden, it comes back while the pointer is at the top edge of the window.',
    keywords: 'hide show header full screen space',
  }),

  // Editor
  engine: other('editor.engine', {
    tab: 'editor',
    label: 'Editor engine',
    hint: 'Open files carry over; undo history restarts.',
    keywords: 'monaco codemirror ace',
  }),
  colorTheme: other('editor.colorThemes', {
    tab: 'editor',
    label: 'Color theme',
    hint: 'Each editor engine has its own themes and remembers its choice. Light/Dark leaves it as it is; Default follows Light/Dark.',
    keywords: 'colour scheme syntax highlighting',
    resetText: 'color themes',
  }),
  fontSize: number('editor.fontSize', 'px', {
    tab: 'editor',
    label: 'Font size',
    quickLabel: 'Editor font size',
    hint: 'The terminal has its own.',
    keywords: 'zoom text bigger smaller',
  }),
  tabSize: other('editor.tabSize', { tab: 'editor', label: 'Tab size', keywords: 'indent indentation spaces' }),
  wordWrap: toggle('editor.wordWrap', {
    tab: 'editor',
    label: 'Word wrap',
    hint: 'Long lines wrap instead of scrolling sideways.',
    keywords: 'line wrapping long lines',
  }),
  minimap: toggle('editor.minimap', {
    tab: 'editor',
    label: 'Minimap',
    hint: 'Code overview on the right edge. Click or drag it to scroll.',
    keywords: 'overview',
  }),
  smoothCaret: toggle('editor.smoothCaret', {
    tab: 'editor',
    label: 'Smooth caret',
    hint: 'Animated cursor movement (Monaco, CodeMirror, Ace).',
    keywords: 'cursor animation',
  }),
  autoSave: other('editor.autoSave', {
    tab: 'editor',
    label: 'Autosave',
    hint: 'Saves edited files by themselves. Ctrl+S always saves.',
    keywords: 'auto save autosave saving delay focus',
  }),
  autoSaveDelay: number('editor.autoSaveDelay', 'ms', {
    tab: 'editor',
    label: 'Autosave delay',
    hint: 'With After a delay: how long after you stop typing.',
    keywords: 'auto save autosave delay milliseconds',
  }),
  editorFont: other('editor.fontFamily', {
    tab: 'editor',
    label: 'Font',
    quickLabel: 'Editor font',
    hint: 'Fonts installed on this computer. Also used for STDIN and the output; the terminal has its own.',
    keywords: 'typeface family monospace',
  }),

  // Running
  orphanCases: other(null, {
    tab: 'running',
    label: 'Test cases whose file is gone',
    hint: 'A file renamed, moved or deleted outside Milli (in a terminal, with git) leaves its test cases behind. Give them to a file, or delete them.',
    keywords: 'orphans lost missing renamed moved deleted test cases tests .milli',
  }),
  timeLimit: number('limits.timeLimitSec', 's', {
    tab: 'running',
    label: 'Time limit (seconds)',
    quickLabel: 'Time limit',
    hint: 'Stops a program that runs longer, in Input and Tests; not in Console, where it may be waiting for you. 0: no limit.',
    keywords: 'timeout tle time limit exceeded infinite loop slow limits',
  }),
  memoryLimit: number('limits.memoryLimitMB', 'MB', {
    tab: 'running',
    label: 'Memory limit (MB)',
    quickLabel: 'Memory limit',
    hint: 'Applies to the running program, not the compiler.',
    keywords: 'ram limits',
  }),
  outputLimit: number('limits.outputLimitMB', 'MB', {
    tab: 'running',
    label: 'Output limit (MB)',
    quickLabel: 'Output limit',
    hint: 'stdout and stderr combined.',
    keywords: 'limits stdout stderr',
  }),

  // Languages
  languages: other('languages', {
    tab: 'languages',
    label: 'Languages',
    keywords: 'compiler interpreter flags versions',
    resetText: 'Every language’s flags, and versions back to Latest (your paths and skipped folders stay)',
    reset(s, _d, all) {
      // Paths and skipped folders always stay; Reset All also keeps the picked versions.
      const kept: Settings['languages'] = {};
      for (const lang of store.get().languages) {
        const { paths, skip, program } = s.languages[lang.id] ?? {};
        kept[lang.id] = {
          flags: lang.defaultFlags,
          ...(paths?.length ? { paths } : {}),
          ...(skip?.length ? { skip } : {}),
          ...(all && program ? { program } : {}),
        };
      }
      s.languages = kept;
    },
    afterReset: () => void refreshLanguages(),
  }),

  // Terminal
  terminal: toggle('terminal.enabled', {
    tab: 'terminal',
    label: 'Terminal',
    hint: 'Turning it off closes the terminals that are open.',
    keywords: 'shell console bash zsh enable',
    resetText: 'Terminal on or off',
  }),
  terminalColorTheme: other('terminal.colorTheme', {
    tab: 'terminal',
    label: 'Color theme',
    quickLabel: 'Terminal color theme',
    hint: 'Match editor uses the editor’s colors.',
    keywords: 'colour scheme palette shell',
  }),
  terminalFontSize: number('terminal.fontSize', 'px', {
    tab: 'terminal',
    label: 'Font size',
    quickLabel: 'Terminal font size',
    hint: 'Its own, apart from the editor’s. Zoom keys and Ctrl+wheel in the terminal change it.',
    keywords: 'text bigger smaller zoom shell',
  }),
  terminalFont: other('terminal.fontFamily', {
    tab: 'terminal',
    label: 'Font',
    quickLabel: 'Terminal font',
    hint: 'Its own, apart from the editor’s.',
    keywords: 'typeface family monospace shell',
  }),
  terminalCursor: other('terminal.cursorStyle', {
    tab: 'terminal',
    label: 'Cursor',
    quickLabel: 'Terminal cursor',
    keywords: 'caret block bar underline shell',
  }),
  terminalCursorBlink: toggle('terminal.cursorBlink', {
    tab: 'terminal',
    label: 'Cursor blinks',
    quickLabel: 'Terminal cursor blinks',
    keywords: 'caret blink shell',
  }),
  copyOnSelect: toggle('terminal.copyOnSelect', {
    tab: 'terminal',
    label: 'Copy on select',
    hint: 'Selected text is copied right away. Ctrl+Shift+C copies and Ctrl+Shift+V pastes either way.',
    keywords: 'clipboard terminal shell',
  }),
  scrollback: number('terminal.scrollback', 'lines', {
    tab: 'terminal',
    label: 'Scrollback (lines)',
    quickLabel: 'Terminal scrollback',
    hint: `How much output each terminal keeps (${scrollback.min?.toLocaleString()} to ${scrollback.max?.toLocaleString()}).`,
    keywords: 'history buffer lines shell',
  }),
  shell: other('terminal.shell', {
    tab: 'terminal',
    label: 'Shell',
    quickLabel: 'Terminal shell',
    hint: 'A program and its arguments, like /usr/bin/fish or bash --login. Used by new terminals.',
    keywords: 'bash zsh fish program terminal',
  }),
  terminalRemote: toggle('terminal.allowRemote', {
    tab: 'terminal',
    label: 'Allow in browsers on other machines',
    quickLabel: 'Terminal in browsers on other machines',
    hint: 'In a browser on another machine (or through a reverse proxy), the terminal stays off unless this is on: it is a shell on the computer Milli runs on.',
    keywords: 'remote security network host proxy shell',
    resetText: 'the terminal in browsers on other machines',
  }),

  // Keyboard
  shortcuts: other('keybindings', {
    tab: 'keyboard',
    label: 'Keyboard shortcuts',
    keywords: 'keys keybindings hotkeys',
    resetText: 'Every keyboard shortcut',
  }),

  // General
  systemUsage: toggle('editor.showSystemUsage', {
    tab: 'general',
    label: 'System usage',
    hint: 'Live CPU and memory use and the open folder’s size in the status bar, and the running program’s CPU and memory.',
    keywords: 'status bar cpu memory disk folder size',
  }),
  statusBar: other('editor.statusBarHidden', {
    tab: 'general',
    label: 'Status bar',
    hint: 'What shows along the bottom. Right-clicking the status bar changes this too.',
    keywords: 'status bar items show hide',
    resetText: 'the status bar’s items',
  }),
  gitChanges: toggle('editor.gitChanges', {
    tab: 'general',
    label: 'Git changes',
    hint: 'In a git repository, files changed since the last commit are marked in the explorer, and right-clicking one offers Show Changes.',
    keywords: 'git diff modified version control',
  }),
  signOutAfter: number('access.signOutAfter', 'min', {
    tab: 'general',
    label: 'Sign out after (minutes)',
    quickLabel: 'Sign out after',
    hint: 'With a password: minutes without typing, clicking or scrolling before Milli signs this browser out.',
    keywords: 'password session idle unused timeout log out security',
    resetText: 'the sign-out time',
  }),
} satisfies Record<string, SettingDef>;

/** The name a setting goes by in the command bar. */
export function quickLabel(def: SettingDef): string {
  return def.quickLabel ?? def.label;
}
