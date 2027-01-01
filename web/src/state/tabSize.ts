// Picking a tab size (status bar, Ctrl+K): it's for the open file at once, and the setting,
// which new files follow.
import { activeFile, store } from './appState';
import { setTabSize } from './documents';
import { updateSettings } from './settings';
import { TAB_SIZES } from './settingsDefaults';

export interface TabSizeChoice {
  label: string;
  checked: boolean;
  pick: () => void;
}

export function tabSizeChoices(): TabSizeChoice[] {
  const now = activeFile()?.indentation ?? { tabs: false, size: store.get().settings.editor.tabSize };
  return TAB_SIZES.map((n) => ({
    label: `${n} ${now.tabs ? 'columns' : 'spaces'}`,
    checked: now.size === n,
    pick: () => {
      const path = store.get().activePath;
      if (path) setTabSize(path, n);
      updateSettings((d) => (d.editor.tabSize = n));
    },
  }));
}
