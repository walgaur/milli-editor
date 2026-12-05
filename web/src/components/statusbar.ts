// Status bar at the bottom. Left: about the file (save state, cursor, tab size).
// Right: the machine's CPU / memory / disk use (and the running program's), then how the
// editor looks (engine, color theme, light/dark, font size). Every control
// here is also in Settings; both change the same settings.

import { colorThemeName } from '../engines/themes';
import { activeTab, store } from '../state/appState';
import { onCursor } from '../state/cursor';
import { changeFontSize, runEditorAction } from '../state/keybindings';
import { updateSettings } from '../state/settings';
import { EDITOR_ENGINES, TAB_SIZES } from '../state/settingsDefaults';
import { saveActive } from '../state/tabs';
import { h } from '../util/dom';
import { icon } from '../util/icons';
import { colorThemeMenu } from './colorThemes';
import { type MenuItem, togglePopupMenu } from './popupMenu';
import { runsStatus } from './runsStatus';
import { systemStatus } from './systemStatus';

type IconName = Parameters<typeof icon>[0];

function item(cls: string, title: string, onClick: (el: HTMLButtonElement) => void): HTMLButtonElement {
  const b: HTMLButtonElement = h('button', {
    class: `status-item ${cls}`,
    title,
    attrs: { type: 'button' },
    on: { click: () => onClick(b) },
  });
  return b;
}

/** Item content: optional icon, label, and a chevron for items that open a menu. */
function fill(el: HTMLElement, label: string, iconName?: IconName, menu = false): void {
  el.replaceChildren();
  if (iconName) el.append(icon(iconName, 12));
  el.append(h('span', { text: label }));
  if (menu) {
    el.append(icon('chevronUp', 10));
    el.setAttribute('aria-haspopup', 'menu');
  }
}

export function mountStatusbar(parent: HTMLElement): void {
  // --- Left: about the file ---
  const save = item('save-indicator', 'Save (Ctrl+S)', () => saveActive());
  save.setAttribute('aria-live', 'polite');
  const cursor = item('status-cursor', 'Go to line (Ctrl+G)', () => runEditorAction('gotoLine'));
  const tabSize = item('status-tabsize', 'Tab size', (el) =>
    togglePopupMenu(
      el,
      'Tab size',
      TAB_SIZES.map((n) => ({
        label: `${n} spaces`,
        checked: store.get().settings.editor.tabSize === n,
        onSelect: () => updateSettings((d) => (d.editor.tabSize = n)),
      })),
    ),
  );

  // --- Right: how the editor looks ---
  const engine = item('status-engine', 'Editor engine', (el) =>
    togglePopupMenu(
      el,
      'Editor engine',
      EDITOR_ENGINES.map(
        (e): MenuItem => ({
          label: e.name,
          hint: e.hint,
          checked: store.get().settings.editor.engine === e.id,
          onSelect: () => updateSettings((d) => (d.editor.engine = e.id)),
        }),
      ),
    ),
  );
  const colorTheme = item('status-colortheme', 'Color theme', (el) => {
    const engineId = store.get().settings.editor.engine;
    const engineLabel = EDITOR_ENGINES.find((x) => x.id === engineId)?.name ?? engineId;
    togglePopupMenu(el, `Color theme · ${engineLabel}`, colorThemeMenu(engineId));
  });
  const themeToggle = item('theme-toggle', '', () =>
    updateSettings((d) => (d.editor.theme = d.editor.theme === 'dark' ? 'light' : 'dark')),
  );
  const fontDown = h('button', {
    class: 'status-icon-btn',
    title: 'Decrease font size (Ctrl+-)',
    attrs: { type: 'button', 'aria-label': 'Decrease font size' },
    on: { click: () => changeFontSize(-1) },
  });
  fontDown.append(icon('minus', 10));
  const fontSize = h('button', {
    class: 'status-icon-btn status-fontsize',
    title: 'Reset font size (Ctrl+0)',
    attrs: { type: 'button' },
    on: { click: () => changeFontSize(0) },
  });
  const fontUp = h('button', {
    class: 'status-icon-btn',
    title: 'Increase font size (Ctrl+=)',
    attrs: { type: 'button', 'aria-label': 'Increase font size' },
    on: { click: () => changeFontSize(1) },
  });
  fontUp.append(icon('plus', 10));

  parent.append(
    h('footer', { class: 'statusbar' }, [
      h('div', { class: 'status-group' }, [save, cursor, tabSize]),
      h('div', { class: 'status-group' }, [
        runsStatus(),
        systemStatus(),
        engine,
        colorTheme,
        themeToggle,
        h('div', { class: 'status-font', attrs: { role: 'group', 'aria-label': 'Font size' } }, [fontDown, fontSize, fontUp]),
      ]),
    ]),
  );

  // Save state of the active tab.
  store.subscribe(renderSave);
  renderSave();
  function renderSave(): void {
    const tab = activeTab();
    let text = '';
    let cls = '';
    if (tab && tab.status === 'ready') {
      if (tab.saving) text = 'Saving…';
      else if (tab.deletedOnDisk) [text, cls] = ['Deleted on disk', 'unsaved'];
      else if (tab.dirty) [text, cls] = ['Unsaved changes', 'unsaved'];
      else [text, cls] = ['Saved', 'saved'];
    }
    if (save.textContent === text && save.dataset.state === cls) return;
    save.textContent = text;
    save.dataset.state = cls;
    save.className = `status-item save-indicator ${cls}`;
    save.hidden = text === '';
  }

  // Cursor position (from the engine, outside the store).
  onCursor((pos) => {
    cursor.hidden = !pos;
    if (pos) cursor.textContent = `Ln ${pos.line}, Col ${pos.column}`;
  });

  // Editor settings.
  store.select(
    (s) => s.settings.editor,
    (e) => {
      fill(tabSize, `Spaces: ${e.tabSize}`, undefined, true);
      fill(engine, EDITOR_ENGINES.find((x) => x.id === e.engine)?.name ?? e.engine, 'code', true);
      fill(colorTheme, colorThemeName(e), 'palette', true);
      fill(themeToggle, e.theme === 'dark' ? 'Dark' : 'Light', e.theme === 'dark' ? 'moon' : 'sun');
      const label = e.theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
      themeToggle.title = label;
      themeToggle.setAttribute('aria-label', label);
      fontSize.textContent = `${e.fontSize} px`;
      fontSize.setAttribute('aria-label', `Font size ${e.fontSize} pixels. Reset to default`);
    },
  );
}
