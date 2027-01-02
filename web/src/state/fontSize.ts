// The code's and the terminal's font size, a step at a time.
import { store } from './appState';
import { updateSettings } from './settings';
import { defaultSettings, defaultTerminal, FONT_SIZE_MAX, FONT_SIZE_MIN } from './settingsDefaults';

const clamped = (size: number): number => Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, size));

/** Changes the font size by `delta` (0 = reset), clamped and persisted. */
export function changeFontSize(delta: number): void {
  const size = delta === 0 ? defaultSettings().editor.fontSize : clamped(store.get().settings.editor.fontSize + delta);
  updateSettings((d) => (d.editor.fontSize = size));
}

/** Changes the terminal's own font size by `delta` (0 = reset); the editor's stays as it is. */
export function changeTerminalFontSize(delta: number): void {
  const size = delta === 0 ? defaultTerminal().fontSize : clamped(store.get().settings.terminal.fontSize + delta);
  updateSettings((d) => (d.terminal.fontSize = size));
}
