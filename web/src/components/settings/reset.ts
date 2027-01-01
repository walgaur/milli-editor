// Resetting settings to their defaults: per Settings tab, and Reset All (every tab's reset).
// A tab's Reset resets the settings on it, as the catalog places them.
import type { Settings } from '../../api/types';
import { updateSettings } from '../../state/settings';
import { defaultSettings, putSetting, settingAt } from '../../state/settingsDefaults';
import { SETTINGS, type SettingDef } from './catalog';
import { type SettingsTab, TABS } from './tabs';

/** The entries a tab's Reset changes: its settings, and what else it puts back. */
function resettable(tab: SettingsTab): SettingDef[] {
  return Object.values(SETTINGS as Record<string, SettingDef>).filter(
    (def) => def.tab === tab && (('setting' in def && def.setting) || def.reset || def.afterReset),
  );
}

function resetEntry(def: SettingDef, s: Settings, d: Settings, all: boolean): void {
  if (def.reset) def.reset(s, d, all);
  else if ('setting' in def && def.setting) putSetting(s, def.setting, structuredClone(settingAt(d, def.setting)));
}

/** "A, b and c": the first as it is, the rest starting in lower case (but not "STDIN"). */
function listOf(names: string[]): string {
  const parts = names.map((n, i) => (i === 0 || /^.[A-Z]/.test(n) ? n : n[0].toLowerCase() + n.slice(1)));
  return parts.length < 2 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/** What resetting a tab changes, for its confirm dialog. */
export function resetText(tab: SettingsTab): string {
  return listOf(resettable(tab).map((def) => def.resetText ?? def.label.replace(/\s*\(.*\)$/, '')));
}

/** What Reset All changes, for its confirm dialog. */
export const RESET_ALL_TEXT =
  'Every tab goes back to its defaults: appearance, the layout, editor, running, language flags, the terminal, keyboard shortcuts and the status bar. Your saved layouts, compiler paths, skipped folders and picked versions stay.';

/** Resets the given tabs' settings to their defaults, in one save. */
export function resetTabs(tabs: SettingsTab[] = TABS.map((t) => t.id)): void {
  const d = defaultSettings();
  const all = tabs.length === TABS.length;
  const defs = tabs.flatMap(resettable);
  updateSettings((s) => {
    for (const def of defs) resetEntry(def, s, d, all);
  });
  for (const def of defs) def.afterReset?.();
}
