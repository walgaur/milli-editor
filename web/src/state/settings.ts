// Settings persistence: browser localStorage + disk (via the API). Disk is the source of truth.
import * as api from '../api/client';
import { ErrorCode, type Settings } from '../api/types';
import { debounce } from '../util/debounce';
import { showToast, store } from './appState';
import { normalizeSettings } from './settingsDefaults';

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

/** The saves, one at a time: each starts from the version the one before it got back. */
let lastSave: Promise<void> = Promise.resolve();

/**
 * The changes made since the last save that reached the disk. If settings.toml changed
 * meanwhile (edited by hand, or saved from another page) a save is refused; the changes are
 * then applied again on top of what's on disk, so neither side is lost.
 */
let unsaved: ((draft: Settings) => void)[] = [];

const saveToDisk = debounce(() => {
  // The browser copy is written here too, not on every change (a colour drag is many changes).
  writeLocal(chosen());
  lastSave = lastSave
    .then(() => (unsaved.length > 0 ? save() : undefined))
    .catch((err: unknown) => {
      showToast(`Couldn't save settings: ${api.errorMessage(err)}`);
    });
}, SAVE_DELAY_MS);

/** Saves the chosen settings (a preview being shown isn't saved). */
async function save(): Promise<void> {
  const sent = unsaved.length;
  try {
    const saved = await api.putSettings(chosen());
    unsaved = unsaved.slice(sent);
    keepVersion(saved.version);
  } catch (err) {
    if (!api.isApiError(err, ErrorCode.Conflict)) throw err;
    // settings.toml changed on disk: start from it and apply this page's changes again.
    const disk = normalizeSettings(await api.getSettings());
    const changes = unsaved.length; // counted after the read: a change made meanwhile is in too
    const merged = withUnsaved(disk);
    setChosen(merged);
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
  if (version === undefined || chosen().version === version) return;
  setChosen({ ...chosen(), version });
}

/** The settings as chosen: during a preview, the ones it goes back to. */
function chosen(): Settings {
  return previewBase ?? store.get().settings;
}

/**
 * Replaces the chosen settings (and the browser copy). During a preview the preview stays
 * on screen; cancelling it, or choosing, then starts from these.
 */
function setChosen(settings: Settings): void {
  writeLocal(settings);
  if (previewBase) previewBase = settings;
  else store.set({ settings });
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
  try {
    setChosen(withUnsaved(normalizeSettings(await api.getSettings())));
  } finally {
    markSynced();
  }
}

let markSynced: () => void = () => {};
/** Settles once the settings were first read from the server (or that failed). */
export const settingsSynced = new Promise<void>((resolve) => {
  markSynced = resolve;
});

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
  previewBase ??= store.get().settings;
  clearTimeout(previewTimer);
  previewTimer = setTimeout(() => {
    if (!previewBase) return; // ended meanwhile
    const draft = structuredClone(previewBase); // a save meanwhile may have replaced it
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

/**
 * Applies a change immediately and persists it (browser copy and disk after a pause).
 * `mutate` must set values, never derive them from the draft (`d.x = !d.x`): after a
 * conflict it's applied again on top of the settings on disk, which may already have it.
 */
export function updateSettings(mutate: (draft: Settings) => void): void {
  // A preview in progress ends here: the change applies to the saved settings.
  clearTimeout(previewTimer);
  const base = previewBase ?? store.get().settings;
  previewBase = null;
  const draft = structuredClone(base);
  mutate(draft);
  store.set({ settings: normalizeSettings(draft) });
  unsaved.push(mutate);
  saveToDisk();
}

/** Saves now what isn't saved yet (the page is going away, or Milli answers again after a save failed). */
export function flushSettings(): void {
  if (unsaved.length > 0) saveToDisk();
  saveToDisk.flush();
}

/** Sends any pending save and waits until the server has it. */
export async function settingsSaved(): Promise<void> {
  saveToDisk.flush();
  await lastSave;
}
