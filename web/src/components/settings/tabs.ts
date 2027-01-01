// The Settings window's sections.

/** The Settings window's tabs. */
export type SettingsTab = 'appearance' | 'layout' | 'editor' | 'running' | 'languages' | 'terminal' | 'keyboard' | 'general';

export const TABS: { id: SettingsTab; label: string }[] = [
  { id: 'appearance', label: 'Appearance' },
  { id: 'layout', label: 'Layout' },
  { id: 'editor', label: 'Editor' },
  { id: 'running', label: 'Running' },
  { id: 'languages', label: 'Languages' },
  { id: 'terminal', label: 'Terminal' },
  { id: 'keyboard', label: 'Keyboard' },
  { id: 'general', label: 'General' },
];

/** A section's name ("Appearance"). */
export function tabLabel(id: SettingsTab): string {
  return TABS.find((t) => t.id === id)?.label ?? '';
}

/** The section shown last (per browser), to open on it again. */
const TAB_KEY = 'milli.settingsTab';

export function rememberedTab(): SettingsTab {
  try {
    const t = localStorage.getItem(TAB_KEY);
    if (TABS.some((x) => x.id === t)) return t as SettingsTab;
  } catch {
    // Per-browser convenience only.
  }
  return 'appearance';
}

export function rememberTab(tab: SettingsTab): void {
  try {
    localStorage.setItem(TAB_KEY, tab);
  } catch {
    // Per-browser convenience only.
  }
}
