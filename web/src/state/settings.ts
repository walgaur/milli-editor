// Settings persistence: browser localStorage + disk (via the API). Disk is the source of truth.
import * as api from '../api/client';
import { ErrorCode, type Settings } from '../api/types';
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

let lastSave: Promise<unknown> = Promise.resolve();

/**
 * The changes made since the last save that reached the disk. If settings.toml changed
 * meanwhile (edited by hand, or saved from another page) a save is refused; the changes are
 * then applied again on top of what's on disk, so neither side is lost.
 */
let unsaved: ((draft: Settings) => void)[] = [];

const saveToDisk = debounce(() => {
  lastSave = save(store.get().settings).catch((err: unknown) => {
    showToast(`Couldn't save settings: ${api.errorMessage(err)}`);
  });
}, SAVE_DELAY_MS);

async function save(settings: Settings): Promise<void> {
  const sent = unsaved.length;
  try {
    const saved = await api.putSettings(settings);
    unsaved = unsaved.slice(sent);
    keepVersion(saved.version);
  } catch (err) {
    if (!api.isApiError(err, ErrorCode.Conflict)) throw err;
    // settings.toml changed on disk: start from it and apply this page's changes again.
    const changes = unsaved.length;
    const merged = withUnsaved(normalizeSettings(await api.getSettings()));
    store.set({ settings: merged });
    writeLocal(merged);
    const saved = await api.putSettings(merged);
    unsaved = unsaved.slice(changes);
    keepVersion(saved.version);
    showToast('settings.toml had changed on disk: your change was applied on top of it.', 'info');
  }
}

/** The settings from disk with this page's changes that aren't saved yet applied on top. */
function withUnsaved(disk: Settings): Settings {
  if (unsaved.length === 0) return disk;
  const next = structuredClone(disk);
  for (const change of unsaved) change(next);
  return normalizeSettings({ ...next, version: disk.version });
}

/** Takes the version of a save, so the next save isn't refused as out of date. */
function keepVersion(version: string | undefined): void {
  if (version === undefined) return;
  if (previewBase) previewBase = { ...previewBase, version }; // what a cancelled preview goes back to
  const current = store.get().settings;
  if (current.version === version) return;
  const next = { ...current, version };
  store.set({ settings: next });
  writeLocal(next);
}

/** Applies the browser copy instantly (call before first render). */
export function applyLocalSettings(): void {
  const local = readLocal();
  if (local) store.set({ settings: local });
}

/**
 * Fetches the disk copy; disk wins over the browser copy when they differ, except for
 * changes made on this page meanwhile (they are applied on top, and saved as usual).
 */
export async function syncSettingsFromDisk(): Promise<void> {
  const settings = withUnsaved(normalizeSettings(await api.getSettings()));
  const local = readLocal();
  if (!local || JSON.stringify(local) !== JSON.stringify(settings)) {
    writeLocal(settings);
  }
  store.set({ settings });
}

// ---------------------------------------------------------------- previews
//
// Moving through choices (color theme, light/dark, font) shows each one live without saving
// it. The saved settings are kept aside; Escape / closing puts them back (cancelPreview),
// choosing one saves it (any updateSettings ends the preview, applied on the saved settings).

/** Pause before a preview is shown, so holding an arrow key only renders where it stops. */
const PREVIEW_DELAY_MS = 60;
let previewBase: Settings | null = null;
let previewTimer: ReturnType<typeof setTimeout> | undefined;

/** Shows a change live without saving it. */
export function previewSettings(mutate: (draft: Settings) => void): void {
  if (!previewBase) previewBase = store.get().settings;
  const base = previewBase;
  clearTimeout(previewTimer);
  previewTimer = setTimeout(() => {
    if (previewBase !== base) return; // ended meanwhile
    const draft = structuredClone(base);
    mutate(draft);
    store.set({ settings: normalizeSettings(draft) });
  }, PREVIEW_DELAY_MS);
}

/** Ends a preview without choosing: the saved settings come back. */
export function cancelPreview(): void {
  clearTimeout(previewTimer);
  if (!previewBase) return;
  const base = previewBase;
  previewBase = null;
  store.set({ settings: base });
}

/** Applies a change immediately and persists it (browser now, disk debounced). */
export function updateSettings(mutate: (draft: Settings) => void): void {
  // A preview in progress ends here: the change applies to the saved settings.
  clearTimeout(previewTimer);
  const base = previewBase ?? store.get().settings;
  previewBase = null;
  const draft = structuredClone(base);
  mutate(draft);
  const next = normalizeSettings(draft);
  store.set({ settings: next });
  writeLocal(next);
  unsaved.push(mutate);
  saveToDisk();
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

/** Sends any pending save and waits until the server has it. */
export async function settingsSaved(): Promise<void> {
  saveToDisk.flush();
  await lastSave;
}
