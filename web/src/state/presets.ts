// The layouts to choose from: the ready-made ones, and the ones someone saved.
import { freeName, hasTerminal, isSame, type Preset, presetOf, readyMade } from '../dock/presets';
import { store } from './appState';
import { canArrange, setBarHidden, setPresets, usePreset } from './dock';
import { ensureTerminal } from './terminal';

/** More than this would be a list, not a choice. */
const MOST = 12;
export const MAX_NAME = 30;

export const mine = (): readonly Preset[] => store.get().presets;
export const ready = (): readonly Preset[] => readyMade(window.innerWidth);

/** The one in use, by its panes and their tabs. Someone's own comes before a ready-made one like it. */
export function presetInUse(): Preset | undefined {
  const now = presetOf(store.get().dock);
  return [...ready(), ...mine()].reverse().find((p) => isSame(p, now));
}

export async function pickPreset(preset: Preset): Promise<void> {
  if (!canArrange()) return;
  if (hasTerminal(preset)) await ensureTerminal();
  usePreset(preset);
}

export const canSave = (): boolean => mine().length < MOST;

/** Keeps the layout there is as a new one. */
export function savePreset(): void {
  if (canSave()) setPresets([...mine(), { name: freeName(mine()), ...presetOf(store.get().dock) }]);
}

/** Gives one of someone's own another name. Returns what's wrong with that, if anything. */
export function renamePreset(preset: Preset, name: string): string | undefined {
  if (!name) return 'It needs a name.';
  if ([...ready(), ...mine()].some((p) => p !== preset && p.name.toLowerCase() === name.toLowerCase()))
    return 'There is one with this name.';
  setPresets(mine().map((p) => (p === preset ? { ...p, name } : p)));
  return undefined;
}

export function removePreset(preset: Preset): void {
  setPresets(mine().filter((p) => p !== preset));
}

export function toggleBar(): void {
  if (canArrange()) setBarHidden(!store.get().barHidden); // (a narrow window always has it)
}

/** Settings → Layout → Reset: the usual layout, with the top bar. */
export function resetPanes(): void {
  setBarHidden(false);
  void pickPreset(ready()[0]);
}
