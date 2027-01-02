// Status bar along the bottom. Left: about the file (save state, cursor, tab size, line endings).
// Right: running programs, the machine's CPU / memory / disk use, then how the editor looks
// (engine, color theme, light/dark, font size). Every control here is also in Settings; both
// change the same settings. Right-click it to choose which items show.

import { colorThemeName } from '../engines/themes';
import { activeFile, store } from '../state/appState';
import { saveActive } from '../state/codeFiles';
import { onCursor } from '../state/cursor';
import { setLineEnding } from '../state/documents';
import { runEditorAction } from '../state/editorBridge';
import { changeFontSize } from '../state/fontSize';
import { withShortcut } from '../state/keybindings';
import { updateSettings } from '../state/settings';
import { EDITOR_ENGINES, engineName, STATUS_ITEMS } from '../state/settingsDefaults';
import { tabSizeChoices } from '../state/tabSize';
import { h } from '../util/dom';
import { type IconName, icon } from '../util/icons';
import type { LineEnding } from '../util/lineEndings';
import { fadeOver } from '../util/motion';
import { colorThemeMenu } from './colorThemes';
import { type MenuEntry, type MenuItem, showMenu, togglePicker } from './menu';
import { runsStatus } from './runsStatus';
import { systemStatus } from './systemStatus';
import { timerSpot } from './timer';

const LINE_ENDINGS: { id: LineEnding; hint: string }[] = [
  { id: 'LF', hint: 'Linux, macOS' },
  { id: 'CRLF', hint: 'Windows' },
];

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
  if (iconName) el.append(icon(iconName, 13));
  el.append(h('span', { text: label }));
  if (menu) {
    el.append(icon('chevronUp', 9));
    el.setAttribute('aria-haspopup', 'menu');
  }
}

export function mountStatusbar(parent: HTMLElement): void {
  // --- Left: Milli can't be reached (always shown then: it can't be turned off), about the file ---
  const disconnected = h('span', { class: 'status-item status-disconnected', title: "Milli can't be reached. Trying again…" }, [
    icon('disconnected', 13),
    h('span', { text: 'Disconnected' }),
  ]);
  const connection = h('div', { class: 'status-group', attrs: { role: 'status' } });
  store.select(
    (s) => s.disconnected,
    (lost) => connection.replaceChildren(...(lost ? [disconnected] : [])),
  );
  const save = item('save-indicator', '', () => saveActive());
  save.setAttribute('aria-live', 'polite');
  const cursor = item('status-cursor', '', () => runEditorAction('gotoLine'));
  const tabSize = item('status-tabsize', 'Tab size', (el) =>
    togglePicker(
      el,
      'Tab size',
      tabSizeChoices().map(({ label, checked, pick }) => ({ label, checked, run: pick })),
    ),
  );
  const lineEnding = item('status-eol', 'Line endings', (el) => {
    const file = activeFile();
    if (!file) return;
    togglePicker(
      el,
      'Line endings',
      LINE_ENDINGS.map((e) => ({
        label: e.id,
        hint: e.hint,
        checked: file.lineEnding === e.id,
        run: () => setLineEnding(file.path, e.id),
      })),
    );
  });

  // --- Right: how the editor looks ---
  const engine = item('status-engine', 'Editor engine', (el) =>
    togglePicker(
      el,
      'Editor engine',
      EDITOR_ENGINES.map(
        (e): MenuItem => ({
          label: e.name,
          hint: e.hint,
          checked: store.get().settings.editor.engine === e.id,
          run: () => updateSettings((d) => (d.editor.engine = e.id)),
        }),
      ),
    ),
  );
  const colorTheme = item('status-colortheme', 'Color theme', (el) => {
    const engineId = store.get().settings.editor.engine;
    const engineLabel = engineName(engineId);
    togglePicker(el, `Color theme · ${engineLabel}`, colorThemeMenu(engineId));
  });
  const themeToggle = item('theme-toggle', '', () => {
    const next = store.get().settings.editor.theme === 'dark' ? 'light' : 'dark';
    fadeOver(() => updateSettings((d) => (d.editor.theme = next)));
  });
  const fontDown = h('button', {
    class: 'status-icon-btn',
    title: '',
    attrs: { type: 'button', 'aria-label': 'Decrease font size' },
    on: { click: () => changeFontSize(-1) },
  });
  fontDown.append(icon('minus', 11));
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
  fontUp.append(icon('plus', 11));

  const runs = runsStatus();
  const font = h('div', { class: 'status-font', attrs: { role: 'group', 'aria-label': 'Font size' } }, [fontDown, fontSize, fontUp]);
  const bar = h('footer', { class: 'statusbar' }, [
    h('div', { class: 'status-group' }, [connection, save, cursor, tabSize, lineEnding]),
    h('div', { class: 'status-group' }, [
      timerSpot, // filled while the top bar is hidden
      runs,
      systemStatus(),
      engine,
      colorTheme,
      themeToggle,
      font,
    ]),
  ]);
  parent.append(bar);

  // Which items show: each can be turned off (right-click the bar, or Settings → General).
  const items: Record<string, HTMLElement> = {
    save,
    cursor,
    indent: tabSize,
    eol: lineEnding,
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
    showMenu(statusBarMenu(), e.clientX, e.clientY);
  });

  // Save state of the active tab; the tab size only matters with a file open.
  store.subscribe(renderSave);
  renderSave();
  store.select(
    (s) => s.activePath !== null,
    (open) => (tabSize.hidden = !open),
  );
  function renderSave(): void {
    const file = activeFile();
    let text = '';
    let cls = '';
    if (file && file.status === 'ready') {
      if (file.saving) text = 'Saving…';
      else if (file.deletedOnDisk) [text, cls] = ['Deleted on disk', 'unsaved'];
      else if (file.dirty) [text, cls] = ['Unsaved changes', 'unsaved'];
      else [text, cls] = ['Saved', 'saved'];
    }
    if (save.textContent === text && save.dataset.state === cls) return;
    save.textContent = text;
    save.dataset.state = cls;
    save.className = `status-item save-indicator ${cls}`;
    save.hidden = text === '';
  }

  // Tooltips name the shortcuts as set (Settings → Keyboard shortcuts), ⌘ on a Mac.
  const withKey = withShortcut;
  store.select(
    (s) => s.settings.keybindings,
    () => {
      save.title = withKey('Save', 'save');
      cursor.title = withKey('Go to line', 'gotoLine');
      fontDown.title = withKey('Decrease font size', 'fontDecrease');
      fontSize.title = withKey('Reset font size', 'fontReset');
      fontUp.title = withKey('Increase font size', 'fontIncrease');
    },
  );

  // Cursor position (from the engine, outside the store).
  onCursor((pos) => {
    cursor.hidden = !pos;
    if (pos) cursor.textContent = `Ln ${pos.line}, Col ${pos.column}`;
  });

  // How the file is indented: with tabs (and how wide they show) or spaces.
  store.select(
    (s) => {
      const { tabs, size } = activeFile()?.indentation ?? { tabs: false, size: s.settings.editor.tabSize };
      return `${tabs ? 'Tab size' : 'Spaces'}: ${size}`;
    },
    (label) => fill(tabSize, label, undefined, true),
  );

  store.select(
    () => {
      const file = activeFile();
      return file?.status === 'ready' ? file.lineEnding : '';
    },
    (ending) => {
      lineEnding.hidden = ending === '';
      fill(lineEnding, ending, undefined, true);
    },
  );

  // Editor settings.
  store.select(
    (s) => s.settings.editor,
    (e) => {
      fill(engine, engineName(e.engine), 'code', true);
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
function statusBarMenu(): MenuEntry[] {
  const editor = store.get().settings.editor;
  const toggle = (id: string): void => {
    const hide = !store.get().settings.editor.statusBarHidden.includes(id);
    updateSettings((d) => {
      const rest = d.editor.statusBarHidden.filter((x) => x !== id);
      d.editor.statusBarHidden = hide ? [...rest, id] : rest;
    });
  };
  return [
    { heading: 'Show in the status bar' },
    ...STATUS_ITEMS.map((item) => ({
      label: item.label,
      checked: !editor.statusBarHidden.includes(item.id),
      run: () => toggle(item.id),
    })),
    {
      label: 'System usage',
      checked: editor.showSystemUsage,
      run: () => {
        const on = !store.get().settings.editor.showSystemUsage;
        updateSettings((d) => (d.editor.showSystemUsage = on));
      },
    },
  ];
}
