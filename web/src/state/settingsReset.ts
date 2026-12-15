// Resetting settings to their defaults: per Settings tab, and Reset All (every tab's reset).
import type { Settings } from '../api/types';
import { store } from './appState';
import { refreshLanguages } from './languages';
import { resizeLayout } from './layout';
import { updateSettings } from './settings';
import { defaultSettings } from './settingsDefaults';

/** The Settings window's tabs. */
export type SettingsTab = 'appearance' | 'editor' | 'running' | 'languages' | 'terminal' | 'keyboard' | 'general';

interface TabReset {
  /** What the tab's reset changes, for its confirm dialog. */
  what: string;
  /** Puts the tab's settings in `s` back to the defaults `d` (`all`: part of Reset All). */
  reset(s: Settings, d: Settings, all: boolean): void;
  /** What else changes with it, once saved. */
  after?(): void;
}

const RESETS: Record<SettingsTab, TabReset> = {
  appearance: {
    what: 'Theme, accent colour, app font and app font size',
    reset(s, d) {
      s.editor.theme = d.editor.theme;
      s.editor.accent = d.editor.accent;
      s.editor.uiFont = d.editor.uiFont;
      s.editor.uiFontSize = d.editor.uiFontSize;
    },
  },
  editor: {
    what: 'Editor engine, color themes, font, font size, tab size, word wrap, minimap, smooth caret and autosave',
    reset(s, d) {
      s.editor.engine = d.editor.engine;
      s.editor.colorThemes = { ...d.editor.colorThemes };
      s.editor.fontFamily = d.editor.fontFamily;
      s.editor.fontSize = d.editor.fontSize;
      s.editor.tabSize = d.editor.tabSize;
      s.editor.wordWrap = d.editor.wordWrap;
      s.editor.minimap = d.editor.minimap;
      s.editor.smoothCaret = d.editor.smoothCaret;
      s.editor.autoSave = d.editor.autoSave;
      s.editor.autoSaveDelay = d.editor.autoSaveDelay;
    },
  },
  running: {
    what: 'Test cases (off) and the memory and output limits',
    reset(s, d) {
      s.limits = { ...d.limits };
    },
    after: () => resizeLayout({ testCases: false }),
  },
  languages: {
    what: 'Every language’s flags, and versions back to Latest (your paths and skipped folders stay)',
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
    after: () => void refreshLanguages(),
  },
  terminal: {
    what: 'Every terminal setting: on or off, where it opens, shell, font, colors, cursor and scrollback',
    reset(s, d) {
      s.terminal = { ...d.terminal };
    },
  },
  keyboard: {
    what: 'Every keyboard shortcut',
    reset(s) {
      s.keybindings = {};
    },
  },
  general: {
    what: 'The status bar’s items, system usage, git changes and the sign-out time',
    reset(s, d) {
      s.editor.statusBarHidden = [...d.editor.statusBarHidden];
      s.editor.showSystemUsage = d.editor.showSystemUsage;
      s.editor.gitChanges = d.editor.gitChanges;
      s.access = { ...d.access };
    },
  },
};

const TABS = Object.keys(RESETS) as SettingsTab[];

/** What resetting a tab changes, for its confirm dialog. */
export function resetText(tab: SettingsTab): string {
  return RESETS[tab].what;
}

/** What Reset All changes, for its confirm dialog. */
export const RESET_ALL_TEXT =
  'Every tab goes back to its defaults: appearance, editor, running, language flags, the terminal, keyboard shortcuts and the status bar. Your compiler paths, skipped folders and picked versions stay.';

/** Resets the given tabs' settings to their defaults, in one save. */
export function resetTabs(tabs: SettingsTab[] = TABS): void {
  const d = defaultSettings();
  const all = tabs.length === TABS.length;
  updateSettings((s) => {
    for (const t of tabs) RESETS[t].reset(s, d, all);
  });
  for (const t of tabs) RESETS[t].after?.();
}
