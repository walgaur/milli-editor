// Settings persistence: browser localStorage + disk (via the API). Disk is the source of truth.
import * as api from '../api/client';
import type { Settings } from '../api/types';
import { debounce } from '../util/debounce';
import { showToast, store } from './appState';
import { defaultSettings, normalizeSettings } from './settingsDefaults';

const STORAGE_KEY = 'milli.settings';
const SAVE_DELAY_MS = 400;

function readLocal(): Settings | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? normalizeSettings(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

function writeLocal(settings: Settings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Storage may be unavailable (private mode); disk still has the settings.
  }
}

const saveToDisk = debounce((settings: Settings) => {
  api.putSettings(settings).catch((err: unknown) => {
    showToast(`Couldn't save settings: ${api.errorMessage(err)}`);
  });
}, SAVE_DELAY_MS);

/** Applies the browser copy instantly (call before first render). */
export function applyLocalSettings(): void {
  const local = readLocal();
  if (local) store.set({ settings: local });
}

/** Fetches the disk copy; disk wins over the browser copy when they differ. */
export async function syncSettingsFromDisk(): Promise<void> {
  const disk = normalizeSettings(await api.getSettings());
  const local = readLocal();
  if (!local || JSON.stringify(local) !== JSON.stringify(disk)) {
    writeLocal(disk);
  }
  store.set({ settings: disk });
}

/** Applies a change immediately and persists it (browser now, disk debounced). */
export function updateSettings(mutate: (draft: Settings) => void): void {
  const draft = structuredClone(store.get().settings);
  mutate(draft);
  const next = normalizeSettings(draft);
  store.set({ settings: next });
  writeLocal(next);
  saveToDisk(next);
}

/** Resets everything to defaults, with each language's flags set to its definition default. */
export function resetSettings(): void {
  updateSettings((draft) => {
    const d = defaultSettings();
    draft.editor = d.editor;
    draft.limits = d.limits;
    draft.keybindings = {};
    draft.languages = {};
    for (const lang of store.get().languages) draft.languages[lang.id] = { flags: lang.defaultFlags };
  });
}

/** Sends any pending settings save immediately (e.g. on page unload). */
export function flushSettings(): void {
  saveToDisk.flush();
}
