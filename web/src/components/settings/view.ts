// The Settings window: its sections on the left (a row of tabs on narrow windows), a search
// box that finds settings across every section, and each section's settings. Changes apply
// at once. The controls are built by controls.ts; the Languages pane by languages.ts.
import { hasPassword } from '../../state/access';
import { bindingFor, formatCombo, isCapturingShortcut } from '../../state/keybindings';
import { AUTO_SAVES, SCROLLBACK_MAX, SCROLLBACK_MIN, TAB_SIZES } from '../../state/settingsDefaults';
import { RESET_ALL_TEXT, resetTabs, resetText } from '../../state/settingsReset';
import { h, trapFocus } from '../../util/dom';
import { icon } from '../../util/icons';
import { confirmDialog } from '../confirmDialog';
import { fontPicker } from '../fontPicker';
import { shortcutsEditor } from '../shortcutsEditor';
import { aboutBlock } from './about';
import { SETTINGS, type SettingDef } from './catalog';
import { Controls, type Syncers } from './controls';
import { LanguagesPane } from './languages';
import { orphanCasesBlock } from './orphanCases';
import { rememberTab, type SettingsTab, TABS, tabLabel } from './tabs';

/** Searchable pieces of a section: a setting row, a language, a shortcut. */
const ITEM_SELECTOR = '.settings-row, .settings-block, .language-row, .shortcut-row';

export class SettingsView {
  private readonly backdrop: HTMLElement;
  private readonly releaseFocus: () => void;
  private readonly modal: HTMLElement;
  private readonly syncers: Syncers = [];
  private readonly c = new Controls(this.syncers);
  private readonly languages = new LanguagesPane(this.c);
  private readonly shortcuts = shortcutsEditor();
  private readonly fonts = fontPicker();

  private readonly search: HTMLInputElement;
  private readonly tabBar: HTMLElement;
  private readonly tabButtons = new Map<SettingsTab, HTMLButtonElement>();
  private readonly panes = new Map<SettingsTab, HTMLElement>();
  private readonly body: HTMLElement;
  private readonly results = h('div', { class: 'settings-results', attrs: { role: 'status' } });
  private readonly noResults = h('div', { class: 'settings-no-results' });
  private readonly heading = h('h2', { class: 'settings-heading' });
  private readonly resetTabBtn: HTMLButtonElement;
  private tab: SettingsTab;

  constructor(
    private readonly close: () => void,
    initialTab: SettingsTab,
  ) {
    this.tab = initialTab;

    // --- Header: title, search, close; then the tab row ---
    this.search = h('input', {
      class: 'settings-search-input',
      attrs: { type: 'search', placeholder: 'Search settings…', 'aria-label': 'Search settings', spellcheck: 'false', autocomplete: 'off' },
    });
    const searchBox = h('label', { class: 'settings-search' }, [icon('search', 14), this.search]);
    for (const t of TABS) {
      const b = h('button', {
        class: 'settings-tab',
        text: t.label,
        attrs: { type: 'button', role: 'tab', id: `settings-tab-${t.id}`, 'aria-controls': `settings-pane-${t.id}` },
        on: { click: () => this.showTab(t.id) },
      });
      this.tabButtons.set(t.id, b);
    }
    this.tabBar = h(
      'div',
      { class: 'settings-tabs', attrs: { role: 'tablist', 'aria-orientation': 'vertical', 'aria-label': 'Settings sections' } },
      [...this.tabButtons.values()],
    );
    this.tabBar.addEventListener('keydown', (e) => this.onTabKey(e));

    // --- Panes ---
    this.addPane('appearance', [
      this.setting(
        SETTINGS.theme,
        this.c.segmented(
          ['light', 'dark'],
          ['Light', 'Dark'],
          (s) => s.editor.theme,
          (d, v) => (d.editor.theme = v),
        ),
      ),
      this.c.row(
        'Accent colour',
        this.c.accentPicker(),
        'Run, the active tab, selection and focus. Shades are worked out for light and dark.',
        'color highlight tint',
      ),
      this.setting(SETTINGS.appFont, this.c.appFontSelect()),
      this.setting(SETTINGS.appFontSize),
    ]);
    this.addPane('editor', [
      this.setting(SETTINGS.engine, this.c.engineSelect()),
      this.setting(SETTINGS.colorTheme, this.c.colorThemeSelect()),
      this.setting(SETTINGS.fontSize, this.c.fontSizeStepper()),
      this.setting(
        SETTINGS.tabSize,
        this.c.segmented(
          TAB_SIZES.map(String),
          TAB_SIZES.map(String),
          (s) => String(s.editor.tabSize),
          (d, v) => (d.editor.tabSize = Number(v)),
        ),
      ),
      this.setting(SETTINGS.wordWrap),
      this.setting(SETTINGS.minimap),
      this.setting(SETTINGS.smoothCaret),
      this.setting(
        SETTINGS.autoSave,
        this.c.segmented(
          AUTO_SAVES.map((a) => a.id),
          AUTO_SAVES.map((a) => a.name),
          (s) => s.editor.autoSave,
          (d, v) => (d.editor.autoSave = v),
        ),
      ),
      this.setting(SETTINGS.autoSaveDelay),
      h('div', { class: 'settings-block', dataset: { keywords: SETTINGS.editorFont.keywords } }, [
        h('div', { class: 'settings-label' }, [
          h('span', { text: SETTINGS.editorFont.label }),
          h('small', { text: SETTINGS.editorFont.hint }),
        ]),
        this.fonts.element,
      ]),
    ]);
    this.addPane('running', [
      this.setting(SETTINGS.testCases, this.c.testCasesToggle()),
      this.setting(SETTINGS.memoryLimit),
      this.setting(SETTINGS.outputLimit),
      orphanCasesBlock(),
    ]);
    this.addPane('languages', [h('div', { class: 'languages-split' }, [this.languages.nav, this.languages.list])]);
    this.addPane('terminal', [
      this.c.row(
        'Terminal',
        this.c.toggle(
          (s) => s.terminal.enabled,
          (d, v) => (d.terminal.enabled = v),
        ),
        `${terminalKeyHint()}Turning it off closes the terminals that are open.`,
        'shell console bash zsh enable',
      ),
      this.c.row(
        'Mode',
        this.c.segmented(
          ['dropdown', 'panel'],
          ['Drop-down', 'Bottom panel'],
          (s) => s.terminal.mode,
          (d, v) => (d.terminal.mode = v),
        ),
        'Drop-down slides down over the editor and hides again; Bottom panel sits below the editor.',
        'quake dropdown panel dock position',
      ),
      this.c.row('Color theme', this.c.terminalThemeSelect(), 'Match editor uses the editor’s colors.', 'colour scheme palette'),
      this.setting(SETTINGS.terminalFontSize, this.c.terminalFontSizeSelect()),
      this.setting(SETTINGS.terminalFont, this.c.terminalFontSelect()),
      this.c.row(
        'Cursor',
        this.c.segmented(
          ['block', 'bar', 'underline'],
          ['Block', 'Bar', 'Underline'],
          (s) => s.terminal.cursorStyle,
          (d, v) => (d.terminal.cursorStyle = v),
        ),
        undefined,
        'caret',
      ),
      this.c.row(
        'Cursor blinks',
        this.c.toggle(
          (s) => s.terminal.cursorBlink,
          (d, v) => (d.terminal.cursorBlink = v),
        ),
        undefined,
        'caret blink',
      ),
      this.c.row(
        'Copy on select',
        this.c.toggle(
          (s) => s.terminal.copyOnSelect,
          (d, v) => (d.terminal.copyOnSelect = v),
        ),
        'Selected text is copied right away. Ctrl+Shift+C copies and Ctrl+Shift+V pastes either way.',
        'clipboard',
      ),
      this.c.row(
        'Scrollback (lines)',
        this.c.numberInput(
          SCROLLBACK_MIN,
          SCROLLBACK_MAX,
          (s) => s.terminal.scrollback,
          (d, v) => (d.terminal.scrollback = v),
        ),
        `How much output each terminal keeps (${SCROLLBACK_MIN.toLocaleString()} to ${SCROLLBACK_MAX.toLocaleString()}).`,
        'history buffer lines',
      ),
      this.c.row(
        'Shell',
        this.c.shellInput(),
        'A program and its arguments, like /usr/bin/fish or bash --login. Used by new terminals.',
        'bash zsh fish program',
      ),
      this.c.row(
        'Allow in browsers on other machines',
        this.c.toggle(
          (s) => s.terminal.allowRemote,
          (d, v) => (d.terminal.allowRemote = v),
        ),
        'In a browser on another machine (or through a reverse proxy), the terminal stays off unless this is on: it is a shell on the computer Milli runs on.',
        'remote security network host proxy',
      ),
    ]);
    this.addPane('keyboard', [this.shortcuts.element]);
    this.addPane('general', [
      this.setting(SETTINGS.systemUsage),
      h('div', { class: 'settings-block', dataset: { keywords: 'status bar items show hide' } }, [
        h('div', { class: 'settings-label' }, [
          h('span', { text: 'Status bar' }),
          h('small', { text: 'What shows along the bottom. Right-clicking the status bar changes this too.' }),
        ]),
        this.c.statusItems(),
      ]),
      this.c.row(
        'Git changes',
        this.c.toggle(
          (s) => s.editor.gitChanges,
          (d, v) => (d.editor.gitChanges = v),
        ),
        'In a git repository, files changed since the last commit are marked in the explorer, and right-clicking one offers Show Changes.',
        'git diff modified version control',
      ),
      ...(hasPassword() ? [this.setting(SETTINGS.signOutAfter)] : []),
      aboutBlock(),
      this.c.row(
        'Reset all settings',
        h('button', {
          class: 'btn btn-danger-outline',
          text: 'Reset All…',
          attrs: { type: 'button' },
          on: { click: () => void this.confirmResetAll() },
        }),
        'Every tab back to its defaults. Your compiler paths, skipped folders and picked versions stay.',
        'defaults restore',
      ),
    ]);

    this.body = h('div', { class: 'modal-body settings-body' }, [...this.panes.values(), this.noResults]);
    this.resetTabBtn = h('button', {
      class: 'btn',
      text: 'Reset this tab',
      attrs: { type: 'button' },
      on: { click: () => void this.confirmResetTab() },
    });

    // Left: search and the sections. Right: the section's title, its settings, Reset and Done.
    this.modal = h('div', { class: 'modal settings-modal', attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Settings' } }, [
      h('nav', { class: 'settings-nav', attrs: { 'aria-label': 'Settings' } }, [searchBox, this.tabBar]),
      h('div', { class: 'settings-main' }, [
        h('div', { class: 'settings-header' }, [this.heading, this.results, this.c.iconButton('close', 'Close', close)]),
        this.body,
        h('div', { class: 'modal-footer' }, [
          this.resetTabBtn,
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn btn-primary', text: 'Done', on: { click: close } }),
        ]),
      ]),
    ]);

    this.search.addEventListener('input', () => this.applySearch());
    this.backdrop = h('div', { class: 'modal-backdrop' }, [this.modal]);
    this.backdrop.addEventListener('mousedown', (e) => {
      if (e.target === this.backdrop) close();
    });
    document.addEventListener('keydown', this.onKey, true);
    document.body.append(this.backdrop);
    this.releaseFocus = trapFocus(this.modal);
    this.sync();
    this.showTab(this.tab);
    this.search.focus();
  }

  destroy(): void {
    document.removeEventListener('keydown', this.onKey, true);
    this.releaseFocus();
    this.shortcuts.dispose(); // shortcuts work again even if one was being recorded
    const el = this.backdrop;
    el.classList.add('closing');
    setTimeout(() => el.remove(), 120);
  }

  sync(): void {
    if (this.languages.sync() && this.search.value.trim()) this.applySearch();
    for (const fn of this.syncers) fn();
    this.shortcuts.sync();
    this.fonts.sync();
  }

  private readonly onKey = (e: KeyboardEvent): void => {
    // Only handle Escape when no dialog is stacked above us (and no shortcut is being recorded).
    if (e.key !== 'Escape' || isCapturingShortcut() || this.fonts.handlesEscape()) return;
    const stack = document.querySelectorAll('.modal-backdrop');
    if (stack[stack.length - 1] !== this.backdrop) return;
    e.preventDefault();
    e.stopPropagation();
    if (this.search.value) {
      // First Escape clears the search (back to the tab); the next one closes.
      this.search.value = '';
      this.applySearch();
      this.search.focus();
      return;
    }
    this.close();
  };

  // --- Tabs and search ---------------------------------------------------------------------------

  /** A row for a setting from the catalog; switches and numbers get their control from it. */
  private setting(def: SettingDef, control?: HTMLElement): HTMLElement {
    let el = control;
    if (!el && def.kind === 'toggle') el = this.c.toggle(def.get, def.set);
    if (!el && def.kind === 'number') el = this.c.numberInput(def.min, def.max, def.get, def.set);
    if (!el) throw new Error(`${def.label}: no control`);
    return this.c.row(def.label, el, def.hint, def.keywords);
  }

  private addPane(tab: SettingsTab, children: HTMLElement[]): void {
    const label = TABS.find((t) => t.id === tab)?.label ?? tab;
    this.panes.set(
      tab,
      h(
        'section',
        {
          class: 'settings-pane',
          dataset: { tab },
          attrs: { role: 'tabpanel', id: `settings-pane-${tab}`, 'aria-labelledby': `settings-tab-${tab}` },
        },
        [h('h3', { class: 'settings-pane-title', text: label }), ...children],
      ),
    );
  }

  private showTab(tab: SettingsTab): void {
    this.tab = tab;
    rememberTab(tab);
    for (const [id, b] of this.tabButtons) {
      const on = id === tab;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
    }
    if (this.search.value.trim()) {
      this.search.value = '';
      this.applySearch();
    }
    for (const [id, pane] of this.panes) pane.hidden = id !== tab;
    this.heading.textContent = tabLabel(tab);
    this.body.scrollTop = 0;
    const active = this.tabButtons.get(tab);
    if (active) this.scrollTabIntoView(active);
  }

  private onTabKey(e: KeyboardEvent): void {
    const order = TABS.map((t) => t.id);
    let i = order.indexOf(this.tab);
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') i = (i + 1) % order.length;
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') i = (i - 1 + order.length) % order.length;
    else if (e.key === 'Home') i = 0;
    else if (e.key === 'End') i = order.length - 1;
    else return;
    e.preventDefault();
    this.showTab(order[i]);
    this.tabButtons.get(order[i])?.focus();
  }

  /** Scrolls only the tab row (on narrow windows) so the tab is visible. */
  private scrollTabIntoView(b: HTMLElement): void {
    const bar = this.tabBar;
    const left = b.offsetLeft - bar.offsetLeft;
    if (left < bar.scrollLeft) bar.scrollLeft = left - 8;
    else if (left + b.offsetWidth > bar.scrollLeft + bar.clientWidth) bar.scrollLeft = left + b.offsetWidth - bar.clientWidth + 24;
  }

  /** Search: every tab's matching settings, grouped under the tab's name. */
  private applySearch(): void {
    const q = this.search.value.trim().toLowerCase();
    const searching = q !== '';
    this.modal.classList.toggle('searching', searching);
    // While searching, results come from every section: none of them is the current one.
    this.tabBar.classList.toggle('searching', searching);
    this.heading.textContent = searching ? 'Search' : tabLabel(this.tab);
    this.results.hidden = !searching;
    this.resetTabBtn.hidden = searching;
    if (!searching) {
      for (const pane of this.panes.values()) {
        for (const el of pane.querySelectorAll<HTMLElement>(`${ITEM_SELECTOR}, .shortcut-group, .settings-hint, .shortcuts-footer`))
          el.hidden = false;
      }
      for (const [id, pane] of this.panes) pane.hidden = id !== this.tab;
      this.noResults.hidden = true;
      return;
    }
    const words = q.split(/\s+/);
    let total = 0;
    for (const [id, pane] of this.panes) {
      const section = tabLabel(id);
      let shown = 0;
      for (const el of pane.querySelectorAll<HTMLElement>(ITEM_SELECTOR)) {
        if (el.parentElement?.closest(ITEM_SELECTOR)) continue; // nested: follows its parent
        const text = `${el.textContent ?? ''} ${el.dataset.keywords ?? ''} ${section}`.toLowerCase();
        const match = words.every((w) => text.includes(w));
        el.hidden = !match;
        if (match) shown++;
      }
      // Headings and hints in between results would only get in the way.
      for (const el of pane.querySelectorAll<HTMLElement>('.shortcut-group, .settings-hint, .shortcuts-footer')) el.hidden = true;
      pane.hidden = shown === 0;
      total += shown;
    }
    this.results.textContent = `${total} result${total === 1 ? '' : 's'}`;
    this.noResults.hidden = total > 0;
    this.noResults.textContent = total > 0 ? '' : `No settings match “${this.search.value.trim()}”.`;
    this.body.scrollTop = 0;
  }

  // --- Reset ----------------------------------------------------------------------------------------

  private async confirmResetTab(): Promise<void> {
    const label = tabLabel(this.tab);
    const tab = this.tab;
    const choice = await confirmDialog({
      title: `Reset ${label} to its defaults?`,
      message: `${resetText(tab)} will be reset.`,
      buttons: [
        { label: 'Reset', value: 'reset', kind: 'danger' },
        { label: 'Cancel', value: 'cancel' },
      ],
      cancelValue: 'cancel',
    });
    if (choice === 'reset') resetTabs([tab]);
  }

  private async confirmResetAll(): Promise<void> {
    const choice = await confirmDialog({
      title: 'Reset all settings to their defaults?',
      message: RESET_ALL_TEXT,
      buttons: [
        { label: 'Reset All', value: 'reset', kind: 'danger' },
        { label: 'Cancel', value: 'cancel' },
      ],
      cancelValue: 'cancel',
    });
    if (choice === 'reset') resetTabs();
  }

  // --- Building blocks --------------------------------------------------------------------------
}

/** "Ctrl+` shows and hides it. ", as the shortcut is set ("" when it has none). */
function terminalKeyHint(): string {
  const key = formatCombo(bindingFor('toggleTerminal'));
  return key ? `${key} shows and hides it. ` : '';
}
