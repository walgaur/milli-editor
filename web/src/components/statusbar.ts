// Status bar at the bottom. Left: about the file (save state, cursor, tab size, last run).
// Right: how the editor looks (engine, color theme, light/dark, font size). Every control
// here is also in Settings; both change the same settings.
import { activeTab, store } from '../state/appState';
import { onCursor } from '../state/cursor';
import { changeFontSize, runEditorAction } from '../state/keybindings';
import { resizeLayout } from '../state/layout';
import { updateSettings } from '../state/settings';
import { COLOR_THEMES, EDITOR_ENGINES, TAB_SIZES } from '../state/settingsDefaults';
import { saveActive } from '../state/tabs';
import { h } from '../util/dom';
import { icon } from '../util/icons';
import { type MenuItem, togglePopupMenu } from './popupMenu';
import { runStatus } from './runView';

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
  const lastRun = item('status-run', 'Show the output', () => {
    const mode = store.get().run.mode;
    resizeLayout({ ioPanelCollapsed: false, ...(mode === 'io' ? { outputCollapsed: false } : {}), ioMode: mode });
  });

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
  const colorTheme = item('status-colortheme', 'Color theme', (el) =>
    togglePopupMenu(
      el,
      'Color theme',
      COLOR_THEMES.map((c) => ({
        label: c.name,
        checked: store.get().settings.editor.colorTheme === c.id,
        onSelect: () => updateSettings((d) => (d.editor.colorTheme = c.id)),
      })),
    ),
  );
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
      h('div', { class: 'status-group' }, [save, cursor, tabSize, lastRun]),
      h('div', { class: 'status-group' }, [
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

  // Last run.
  store.select(
    (s) => s.run,
    (run) => {
      const s = runStatus(run);
      lastRun.hidden = s.text === '';
      lastRun.replaceChildren(h('span', { class: `status-dot ${s.tone}` }), h('span', { text: runLabel(s.text, run) }));
    },
  );

  // Editor settings.
  store.select(
    (s) => s.settings.editor,
    (e) => {
      fill(tabSize, `Spaces: ${e.tabSize}`, undefined, true);
      fill(engine, EDITOR_ENGINES.find((x) => x.id === e.engine)?.name ?? e.engine, 'code', true);
      fill(colorTheme, COLOR_THEMES.find((x) => x.id === e.colorTheme)?.name ?? e.colorTheme, 'palette', true);
      fill(themeToggle, e.theme === 'dark' ? 'Dark' : 'Light', e.theme === 'dark' ? 'moon' : 'sun');
      const label = e.theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme';
      themeToggle.title = label;
      themeToggle.setAttribute('aria-label', label);
      fontSize.textContent = `${e.fontSize} px`;
      fontSize.setAttribute('aria-label', `Font size ${e.fontSize} pixels. Reset to default`);
    },
  );
}

function runLabel(text: string, run: ReturnType<typeof store.get>['run']): string {
  const r = run.result;
  if (run.running || !r) return text;
  if (r.runTimeMs !== null && (r.status === 'success' || r.status === 'output_limit_exceeded')) return `${text} · ${r.runTimeMs} ms`;
  if (r.exitCode !== null && r.exitCode !== 0) return `${text} · exit ${r.exitCode}`;
  return text;
}
