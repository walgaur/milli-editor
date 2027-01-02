// The Settings window: its sections on the left (a row of tabs on narrow windows), a search
// box that finds settings across every section, and each section's settings. Changes apply
// at once. The controls are built by controls.ts; the Languages pane by languages.ts.
import { hasPassword } from '../../state/access';
import { store } from '../../state/appState';
import { setBarHidden } from '../../state/dock';
import { bindingFor, formatCombo, isCapturingShortcut } from '../../state/keybindings';
import { AUTO_SAVES, TAB_SIZES } from '../../state/settingsDefaults';
import { h } from '../../util/dom';
import { icon } from '../../util/icons';
import { type Modal, openModal } from '../../util/modal';
import { animate, fadeOver, slidingChoice } from '../../util/motion';
import { confirmDialog } from '../confirmDialog';
import { fontPicker } from '../fontPicker';
import { layoutPictures, placesTable } from '../layouts';
import { shortcutsEditor } from '../shortcutsEditor';
import { aboutBlock } from './about';
import { SETTINGS, type SettingDef } from './catalog';
import { Controls, type Syncers } from './controls';
import { LanguagesPane } from './languages';
import { orphanCasesBlock } from './orphanCases';
import { RESET_ALL_TEXT, resetTabs, resetText } from './reset';
import { rememberTab, type SettingsTab, TABS, tabLabel } from './tabs';

/** Searchable pieces of a section: a setting row, a language, a shortcut. */
const ITEM_SELECTOR = '.settings-row, .settings-block, .language-row, .shortcut-row';

export class SettingsView {
  private readonly frame: Modal;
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
  private readonly slide = slidingChoice();
  private tab: SettingsTab;

  constructor(close: () => void, initialTab: SettingsTab) {
    this.tab = initialTab;

    // --- Header: title, search, close; then the tab row ---
    this.search = h('input', {
      class: 'settings-search-input',
      attrs: { type: 'search', placeholder: 'Search settings…', 'aria-label': 'Search settings', spellcheck: 'false', autocomplete: 'off' },
    });
    const searchBox = h('label', { class: 'settings-search' }, [icon('search'), this.search]);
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
          fadeOver,
        ),
      ),
      this.setting(SETTINGS.accent, this.c.accentPicker()),
      this.setting(SETTINGS.appFont, this.c.appFontSelect()),
      this.setting(SETTINGS.appFontSize),
      this.setting(SETTINGS.animations),
    ]);
    const layouts = layoutPictures();
    const places = placesTable();
    this.syncers.push(layouts.sync, places.sync);
    this.addPane('layout', [
      this.block(SETTINGS.layouts, layouts.el),
      this.block(SETTINGS.places, places.el),
      this.setting(
        SETTINGS.topBar,
        this.c.switch(
          () => !store.get().barHidden,
          (on) => setBarHidden(!on),
        ),
      ),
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
      this.block(SETTINGS.editorFont, this.fonts.element),
    ]);
    this.addPane('running', [
      this.setting(SETTINGS.timeLimit),
      this.setting(SETTINGS.memoryLimit),
      this.setting(SETTINGS.outputLimit),
      orphanCasesBlock(),
    ]);
    this.addPane('languages', [h('div', { class: 'languages-split' }, [this.languages.nav, this.languages.list])]);
    this.addPane('terminal', [
      // Its hint starts with the shortcut, as it's set now.
      this.c.row(
        SETTINGS.terminal.label,
        this.c.toggle(SETTINGS.terminal.get, SETTINGS.terminal.set),
        terminalKeyHint() + SETTINGS.terminal.hint,
        SETTINGS.terminal.keywords,
      ),
      this.setting(SETTINGS.terminalColorTheme, this.c.terminalThemeSelect()),
      this.setting(SETTINGS.terminalFontSize, this.c.terminalFontSizeSelect()),
      this.setting(SETTINGS.terminalFont, this.c.terminalFontSelect()),
      this.setting(
        SETTINGS.terminalCursor,
        this.c.segmented(
          ['block', 'bar', 'underline'],
          ['Block', 'Bar', 'Underline'],
          (s) => s.terminal.cursorStyle,
          (d, v) => (d.terminal.cursorStyle = v),
        ),
      ),
      this.setting(SETTINGS.terminalCursorBlink),
      this.setting(SETTINGS.copyOnSelect),
      this.setting(SETTINGS.scrollback),
      this.setting(SETTINGS.shell, this.c.shellInput()),
      this.setting(SETTINGS.terminalRemote),
    ]);
    this.addPane('keyboard', [this.shortcuts.element]);
    this.addPane('general', [
      this.setting(SETTINGS.systemUsage),
      this.block(SETTINGS.statusBar, this.c.statusItems()),
      this.setting(SETTINGS.gitChanges),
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

    // settings.toml can't be saved (written by a newer Milli, or a value Milli can't read):
    // why, over every tab, so a change that won't be kept is never a surprise.
    const problemText = h('span');
    const problem = h('div', { class: 'notice-bar settings-problem', attrs: { role: 'status' } }, [icon('warning'), problemText]);
    this.syncers.push(() => {
      const text = store.get().settings.problem ?? '';
      problemText.textContent = text;
      problem.hidden = text === '';
    });

    // Left: search and the sections. Right: the section's title, its settings, Reset and Done.
    this.modal = h('div', { class: 'modal settings-modal', attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Settings' } }, [
      h('nav', { class: 'settings-nav', attrs: { 'aria-label': 'Settings' } }, [searchBox, this.tabBar]),
      h('div', { class: 'settings-main' }, [
        h('div', { class: 'settings-header' }, [this.heading, this.results, this.c.iconButton('close', 'Close', close)]),
        problem,
        this.body,
        h('div', { class: 'modal-footer' }, [
          this.resetTabBtn,
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn btn-primary', text: 'Done', on: { click: close } }),
        ]),
      ]),
    ]);

    this.search.addEventListener('input', () => this.applySearch());
    this.frame = openModal(this.modal, {
      dismiss: close,
      escapeTaken: () => isCapturingShortcut() || this.fonts.handlesEscape() || document.activeElement?.matches('.name-box') === true,
      // The first Escape clears the search (back to the tab); the next one closes.
      escapeFirst: () => {
        if (!this.search.value) return false;
        this.search.value = '';
        this.applySearch();
        this.search.focus();
        return true;
      },
    });
    this.sync();
    this.showTab(this.tab);
    this.search.focus();
  }

  destroy(): void {
    this.frame.close();
    this.shortcuts.dispose(); // shortcuts work again even if one was being recorded
  }

  sync(): void {
    if (this.languages.sync() && this.search.value.trim()) this.applySearch();
    for (const fn of this.syncers) fn();
    this.shortcuts.sync();
    this.fonts.sync();
  }

  // --- Tabs and search ---------------------------------------------------------------------------

  /** A row for a setting from the catalog; switches and numbers get their control from it. */
  private setting(def: SettingDef, control?: HTMLElement): HTMLElement {
    let el = control;
    if (!el && def.kind === 'toggle') el = this.c.toggle(def.get, def.set);
    if (!el && def.kind === 'number') el = this.c.numberInput(def.min, def.max, def.get, def.set);
    if (!el) throw new Error(`${def.label}: no control`);
    return this.c.row(def.label, el, def.hint, def.keywords);
  }

  /** A setting whose control takes the whole width, under its label. */
  private block(def: SettingDef, control: HTMLElement): HTMLElement {
    return h('div', { class: 'settings-block', dataset: { keywords: def.keywords } }, [
      h('div', { class: 'settings-label' }, [h('span', { text: def.label }), def.hint ? h('small', { text: def.hint }) : null]),
      control,
    ]);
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
    const other = tab !== this.tab;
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
    this.slide(active);
    if (other) animate(this.body, { opacity: ['0', '1'], translate: ['0 4px', '0 0'] }, 120);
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
