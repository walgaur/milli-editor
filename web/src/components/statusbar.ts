// Status bar along the bottom. Left: about the file (save state, cursor, tab size).
// Right: running programs, the machine's CPU / memory / disk use, then how the editor looks
// (engine, color theme, light/dark, font size). Every control here is also in Settings; both
// change the same settings. Right-click it to choose which items show.

import { colorThemeName } from '../engines/themes';
import { activeTab, store } from '../state/appState';
import { onCursor } from '../state/cursor';
import { type ActionId, actionDef, bindingFor, changeFontSize, formatCombo, runEditorAction } from '../state/keybindings';
import { updateSettings } from '../state/settings';
import { EDITOR_ENGINES, STATUS_ITEMS, TAB_SIZES } from '../state/settingsDefaults';
import { saveActive } from '../state/tabs';
import { h } from '../util/dom';
import { icon } from '../util/icons';
import { colorThemeMenu } from './colorThemes';
import { type MenuEntry, showContextMenu } from './contextMenu';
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
  const save = item('save-indicator', '', () => saveActive());
  save.setAttribute('aria-live', 'polite');
  const cursor = item('status-cursor', '', () => runEditorAction('gotoLine'));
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
    title: '',
    attrs: { type: 'button', 'aria-label': 'Decrease font size' },
    on: { click: () => changeFontSize(-1) },
  });
  fontDown.append(icon('minus', 10));
  const fontSize = h('button', {
    class: 'status-icon-btn status-fontsize',
    title: '',
    attrs: { type: 'button' },
    on: { click: () => changeFontSize(0) },
  });
  const fontUp = h('button', {
    class: 'status-icon-btn',
    title: '',
    attrs: { type: 'button', 'aria-label': 'Increase font size' },
    on: { click: () => changeFontSize(1) },
  });
  fontUp.append(icon('plus', 10));

  const runs = runsStatus();
  const font = h('div', { class: 'status-font', attrs: { role: 'group', 'aria-label': 'Font size' } }, [fontDown, fontSize, fontUp]);
  const bar = h('footer', { class: 'statusbar' }, [
    h('div', { class: 'status-group' }, [save, cursor, tabSize]),
    h('div', { class: 'status-group' }, [runs, systemStatus(), engine, colorTheme, themeToggle, font]),
  ]);
  parent.append(bar);

  // Which items show: each can be turned off (right-click the bar, or Settings → General).
  const items: Record<string, HTMLElement> = {
    save,
    cursor,
    indent: tabSize,
    runs,
    engine,
    colors: colorTheme,
    theme: themeToggle,
    'font-size': font,
  };
  store.select(
    (s) => s.settings.editor.statusBarHidden,
    (hidden) => {
      for (const [id, el] of Object.entries(items)) el.classList.toggle('status-off', hidden.includes(id));
    },
  );
  bar.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    showContextMenu(e.clientX, e.clientY, statusBarMenu());
  });

  // Save state of the active tab; the tab size only matters with a file open.
  store.subscribe(renderSave);
  renderSave();
  store.select(
    (s) => s.activePath !== null,
    (open) => (tabSize.hidden = !open),
  );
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

  // Tooltips name the shortcuts as set (Settings → Keyboard shortcuts), ⌘ on a Mac.
  const withKey = (label: string, id: ActionId): string => {
    const combo = formatCombo(bindingFor(id));
    return combo ? `${label} (${combo})` : label;
  };
  store.select(
    (s) => [s.settings.keybindings, s.settings.editor.engine] as const,
    ([, engineId]) => {
      save.title = withKey('Save', 'save');
      // The Lightweight editor has no go-to-line: there the position is only shown.
      const canGoTo = !actionDef('gotoLine').unsupported?.includes(engineId);
      cursor.disabled = !canGoTo;
      cursor.title = canGoTo ? withKey('Go to line', 'gotoLine') : 'Line and column';
      fontDown.title = withKey('Decrease font size', 'fontDecrease');
      fontSize.title = withKey('Reset font size', 'fontReset');
      fontUp.title = withKey('Increase font size', 'fontIncrease');
    },
    (a, b) => a[0] === b[0] && a[1] === b[1],
  );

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

/** The status bar's items, ticked when shown: picking one turns it on or off. */
export function statusBarMenu(): MenuEntry[] {
  const editor = store.get().settings.editor;
  const toggle = (id: string): void =>
    updateSettings((d) => {
      const hidden = d.editor.statusBarHidden;
      d.editor.statusBarHidden = hidden.includes(id) ? hidden.filter((x) => x !== id) : [...hidden, id];
    });
  return [
    { heading: 'Show in the status bar' },
    ...STATUS_ITEMS.map((item) => ({
      label: item.label,
      checked: !editor.statusBarHidden.includes(item.id),
      action: () => toggle(item.id),
    })),
    {
      label: 'System usage',
      checked: editor.showSystemUsage,
      action: () => updateSettings((d) => (d.editor.showSystemUsage = !d.editor.showSystemUsage)),
    },
  ];
}
