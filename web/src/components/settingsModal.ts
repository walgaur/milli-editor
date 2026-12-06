// Settings window: horizontal tabs (Appearance, Editor, Running, Languages, Terminal,
// Keyboard, General) and a search box that finds settings across all tabs. Changes apply instantly.
import * as api from '../api/client';
import type { EditorEngineId, Language, Settings } from '../api/types';
import { colorThemeId } from '../engines/themes';
import { store } from '../state/appState';
import { isCapturingShortcut } from '../state/keybindings';
import { effectiveLanguage, pickVersion, refreshLanguages } from '../state/languages';
import { resizeLayout } from '../state/layout';
import { resetSettings, updateSettings } from '../state/settings';
import {
  ACCENT_PRESETS,
  defaultSettings,
  EDITOR_ENGINES,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  folderProblem,
  MAX_TOOL_PATHS,
  MEMORY_LIMIT_MAX_MB,
  MEMORY_LIMIT_MIN_MB,
  OUTPUT_LIMIT_MAX_MB,
  OUTPUT_LIMIT_MIN_MB,
  SCROLLBACK_MAX,
  SCROLLBACK_MIN,
  STATUS_ITEMS,
  TAB_SIZES,
  TERMINAL_THEMES,
  toolPathProblem,
} from '../state/settingsDefaults';
import { clearChildren, h } from '../util/dom';
import { icon } from '../util/icons';
import { colorThemeOptions, setColorTheme } from './colorThemes';
import { confirmDialog } from './confirmDialog';
import { fontPicker } from './fontPicker';
import { shortcutsEditor } from './shortcutsEditor';

export type SettingsTab = 'appearance' | 'editor' | 'running' | 'languages' | 'terminal' | 'keyboard' | 'general';

const TABS: { id: SettingsTab; label: string }[] = [
  { id: 'appearance', label: 'Appearance' },
  { id: 'editor', label: 'Editor' },
  { id: 'running', label: 'Running' },
  { id: 'languages', label: 'Languages' },
  { id: 'terminal', label: 'Terminal' },
  { id: 'keyboard', label: 'Keyboard' },
  { id: 'general', label: 'General' },
];

const TAB_KEY = 'milli.settingsTab';

/** Searchable pieces of a tab: a setting row, a language, a shortcut. */
const ITEM_SELECTOR = '.settings-row, .settings-block, .language-row, .shortcut-row';

let requestedTab: SettingsTab | null = null;

/** Opens Settings, optionally at a given tab. */
export function openSettings(tab?: SettingsTab): void {
  requestedTab = tab ?? null;
  void refreshLanguages(); // a compiler may have been installed since the page loaded
  if (store.get().modal === 'settings') store.set({ modal: null });
  store.set({ modal: 'settings' });
}

function rememberedTab(): SettingsTab {
  try {
    const t = localStorage.getItem(TAB_KEY);
    if (TABS.some((x) => x.id === t)) return t as SettingsTab;
  } catch {
    // Per-browser convenience only.
  }
  return 'appearance';
}

function rememberTab(tab: SettingsTab): void {
  try {
    localStorage.setItem(TAB_KEY, tab);
  } catch {
    // Per-browser convenience only.
  }
}

export function mountSettingsModal(): void {
  let view: SettingsView | null = null;

  store.select(
    (s) => s.modal === 'settings',
    (open) => {
      if (open && !view) {
        view = new SettingsView(() => store.set({ modal: null }), requestedTab ?? rememberedTab());
        requestedTab = null;
      }
      if (!open && view) {
        view.destroy();
        view = null;
      }
    },
  );
  store.subscribe(() => view?.sync());
}

/** Builds the modal once and keeps its controls in sync without clobbering focused inputs. */
class SettingsView {
  private readonly backdrop: HTMLElement;
  private readonly modal: HTMLElement;
  private readonly syncers: (() => void)[] = [];
  // Languages: the list on the left, the chosen language's settings on the right.
  private readonly languageNav = h('div', {
    class: 'language-nav',
    attrs: { role: 'tablist', 'aria-orientation': 'vertical', 'aria-label': 'Languages' },
  });
  private readonly languageList = h('div', { class: 'settings-languages' });
  private languageId = '';
  private readonly shortcuts = shortcutsEditor();
  private readonly fonts = fontPicker();
  private languagesKey = '';

  private readonly search: HTMLInputElement;
  private readonly tabBar: HTMLElement;
  private readonly tabButtons = new Map<SettingsTab, HTMLButtonElement>();
  private readonly panes = new Map<SettingsTab, HTMLElement>();
  private readonly body: HTMLElement;
  private readonly results = h('div', { class: 'settings-results', attrs: { role: 'status' } });
  private readonly noResults = h('div', { class: 'settings-no-results' });
  private readonly heading = h('h2', { class: 'settings-heading' });
  private readonly resetTabBtn: HTMLButtonElement;
  private readonly resizeObserver: ResizeObserver;
  private tab: SettingsTab;

  constructor(
    private readonly close: () => void,
    initialTab: SettingsTab,
  ) {
    this.tab = initialTab;

    // --- Header: title, search, close; then the tab row ---
    this.search = h('input', {
      class: 'input settings-search-input',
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
    this.tabBar.addEventListener('scroll', () => this.updateTabFade(), { passive: true });
    this.resizeObserver = new ResizeObserver(() => this.updateTabFade());
    this.resizeObserver.observe(this.tabBar);

    // --- Panes ---
    this.addPane('appearance', [
      this.row(
        'Theme',
        this.segmented(
          ['light', 'dark'],
          ['Light', 'Dark'],
          (s) => s.editor.theme,
          (d, v) => (d.editor.theme = v),
        ),
        undefined,
        'dark light mode',
      ),
      this.row(
        'Accent colour',
        this.accentPicker(),
        'Run, the active tab, selection and focus. Shades are worked out for light and dark.',
        'color highlight tint',
      ),
      this.row(
        'App font',
        this.appFontSelect(),
        'Menus, panels and buttons. The editor and the terminal each have their own font.',
        'typeface interface ui inter',
      ),
    ]);
    this.addPane('editor', [
      this.row(
        'Editor engine',
        this.engineSelect(),
        'Open files carry over; undo history restarts.',
        'monaco codemirror ace prism lightweight',
      ),
      this.row(
        'Color theme',
        this.colorThemeSelect(),
        'Each editor engine has its own themes and remembers its choice.',
        'colour scheme syntax highlighting',
      ),
      this.row('Font size', this.fontSizeStepper(), 'The terminal has its own.', 'zoom text bigger smaller'),
      this.row(
        'Tab size',
        this.segmented(
          TAB_SIZES.map(String),
          TAB_SIZES.map(String),
          (s) => String(s.editor.tabSize),
          (d, v) => (d.editor.tabSize = Number(v)),
        ),
        undefined,
        'indent indentation spaces',
      ),
      this.row(
        'Word wrap',
        this.toggle(
          (s) => s.editor.wordWrap,
          (d, v) => (d.editor.wordWrap = v),
        ),
        'Long lines wrap instead of scrolling sideways.',
        'line wrapping',
      ),
      this.row(
        'Minimap',
        this.toggle(
          (s) => s.editor.minimap,
          (d, v) => (d.editor.minimap = v),
        ),
        'Code overview on the right edge. Click or drag it to scroll.',
        'overview',
      ),
      this.row(
        'Smooth caret',
        this.toggle(
          (s) => s.editor.smoothCaret,
          (d, v) => (d.editor.smoothCaret = v),
        ),
        'Animated cursor movement (Monaco, CodeMirror, Ace).',
        'cursor animation',
      ),
      h('div', { class: 'settings-block', dataset: { keywords: 'typeface family monospace' } }, [
        h('div', { class: 'settings-label' }, [
          h('span', { text: 'Font' }),
          h('small', { text: 'Fonts installed on this computer. Also used for STDIN and the output; the terminal has its own.' }),
        ]),
        this.fonts.element,
      ]),
    ]);
    this.addPane('running', [
      this.row(
        'Test cases',
        this.testCasesToggle(),
        'I/O tab: several inputs per file, each with its own output and an optional expected output to check it against. Same as the switch above the panel.',
        'leetcode expected output input stdin',
      ),
      this.row(
        'Memory limit (MB)',
        this.numberInput(
          MEMORY_LIMIT_MIN_MB,
          MEMORY_LIMIT_MAX_MB,
          (s) => s.limits.memoryLimitMB,
          (d, v) => (d.limits.memoryLimitMB = v),
        ),
        'Applies to the running program, not the compiler.',
        'ram limits',
      ),
      this.row(
        'Output limit (MB)',
        this.numberInput(
          OUTPUT_LIMIT_MIN_MB,
          OUTPUT_LIMIT_MAX_MB,
          (s) => s.limits.outputLimitMB,
          (d, v) => (d.limits.outputLimitMB = v),
        ),
        'stdout and stderr combined.',
        'limits stdout stderr',
      ),
    ]);
    this.addPane('languages', [h('div', { class: 'languages-split' }, [this.languageNav, this.languageList])]);
    this.addPane('terminal', [
      this.row(
        'Terminal',
        this.toggle(
          (s) => s.terminal.enabled,
          (d, v) => (d.terminal.enabled = v),
        ),
        'Ctrl+` shows and hides it. Turning it off closes the terminals that are open.',
        'shell console bash zsh enable',
      ),
      this.row(
        'Mode',
        this.segmented(
          ['dropdown', 'panel'],
          ['Drop-down', 'Bottom panel'],
          (s) => s.terminal.mode,
          (d, v) => (d.terminal.mode = v),
        ),
        'Drop-down slides down over the editor and hides again; Bottom panel sits below the editor.',
        'quake dropdown panel dock position',
      ),
      this.row('Color theme', this.terminalThemeSelect(), 'Match editor uses the editor’s colors.', 'colour scheme palette'),
      this.row(
        'Font size',
        this.terminalFontSizeSelect(),
        'Its own, apart from the editor’s. Zoom keys and Ctrl+wheel in the terminal change it.',
        'text bigger smaller zoom',
      ),
      this.row('Font', this.terminalFontSelect(), 'Its own, apart from the editor’s.', 'typeface family monospace'),
      this.row(
        'Cursor',
        this.segmented(
          ['block', 'bar', 'underline'],
          ['Block', 'Bar', 'Underline'],
          (s) => s.terminal.cursorStyle,
          (d, v) => (d.terminal.cursorStyle = v),
        ),
        undefined,
        'caret',
      ),
      this.row(
        'Cursor blinks',
        this.toggle(
          (s) => s.terminal.cursorBlink,
          (d, v) => (d.terminal.cursorBlink = v),
        ),
        undefined,
        'caret blink',
      ),
      this.row(
        'Copy on select',
        this.toggle(
          (s) => s.terminal.copyOnSelect,
          (d, v) => (d.terminal.copyOnSelect = v),
        ),
        'Selected text is copied right away. Ctrl+Shift+C copies and Ctrl+Shift+V pastes either way.',
        'clipboard',
      ),
      this.row(
        'Scrollback (lines)',
        this.numberInput(
          SCROLLBACK_MIN,
          SCROLLBACK_MAX,
          (s) => s.terminal.scrollback,
          (d, v) => (d.terminal.scrollback = v),
        ),
        `How much output each terminal keeps (${SCROLLBACK_MIN.toLocaleString()} to ${SCROLLBACK_MAX.toLocaleString()}).`,
        'history buffer lines',
      ),
      this.row(
        'Shell',
        this.shellInput(),
        'A program and its arguments, like /usr/bin/fish or bash --login. Used by new terminals.',
        'bash zsh fish program',
      ),
      this.row(
        'Allow over remote access',
        this.toggle(
          (s) => s.terminal.allowRemote,
          (d, v) => (d.terminal.allowRemote = v),
        ),
        'While Milli can be reached from other machines, the terminal stays off unless this is on: anyone with the link gets a shell on this computer.',
        'remote security network host',
      ),
    ]);
    this.addPane('keyboard', [this.shortcuts.element]);
    this.addPane('general', [
      this.row(
        'System usage',
        this.toggle(
          (s) => s.editor.showSystemUsage,
          (d, v) => (d.editor.showSystemUsage = v),
        ),
        'Live CPU and memory use and the open folder’s size in the status bar, and the running program’s CPU and memory.',
        'status bar cpu memory disk folder size',
      ),
      h('div', { class: 'settings-block', dataset: { keywords: 'status bar items show hide' } }, [
        h('div', { class: 'settings-label' }, [
          h('span', { text: 'Status bar' }),
          h('small', { text: 'What shows along the bottom. Right-clicking the status bar changes this too.' }),
        ]),
        this.statusItems(),
      ]),
      this.row(
        'Git changes',
        this.toggle(
          (s) => s.editor.gitChanges,
          (d, v) => (d.editor.gitChanges = v),
        ),
        'In a git repository, files changed since the last commit are marked in the explorer, and right-clicking one offers Show Changes.',
        'git diff modified version control',
      ),
      this.row(
        'Reset all settings',
        h('button', {
          class: 'btn btn-danger-outline',
          text: 'Reset All…',
          attrs: { type: 'button' },
          on: { click: () => void this.confirmResetAll() },
        }),
        'Every tab back to its defaults: appearance, editor, limits, language flags, terminal and shortcuts.',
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
        h('div', { class: 'settings-header' }, [this.heading, this.results, this.iconButton('close', 'Close', close)]),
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
    this.sync();
    this.showTab(this.tab);
    this.search.focus();
  }

  destroy(): void {
    document.removeEventListener('keydown', this.onKey, true);
    this.resizeObserver.disconnect();
    const el = this.backdrop;
    el.classList.add('closing');
    setTimeout(() => el.remove(), 120);
  }

  sync(): void {
    const languages = store.get().languages;
    // Rows are rebuilt only when the set of languages changes; their found/not-found status
    // updates in place, so typing a path isn't interrupted when the status refreshes.
    const key = languages.map((l) => l.id).join('|');
    if (key !== this.languagesKey) {
      this.languagesKey = key;
      this.renderLanguages(languages);
      if (this.search.value.trim()) this.applySearch();
    }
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
    this.heading.textContent = TABS.find((t) => t.id === tab)?.label ?? '';
    this.body.scrollTop = 0;
    const active = this.tabButtons.get(tab);
    if (active) this.scrollTabIntoView(active);
    this.updateTabFade();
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

  /** Fades the tab row's edges when it scrolls sideways (narrow windows). */
  private updateTabFade(): void {
    const bar = this.tabBar;
    bar.classList.toggle('fade-right', bar.scrollLeft + bar.clientWidth < bar.scrollWidth - 2);
    bar.classList.toggle('fade-left', bar.scrollLeft > 2);
  }

  /** Search: every tab's matching settings, grouped under the tab's name. */
  private applySearch(): void {
    const q = this.search.value.trim().toLowerCase();
    const searching = q !== '';
    this.modal.classList.toggle('searching', searching);
    // While searching, results come from every section: none of them is the current one.
    this.tabBar.classList.toggle('searching', searching);
    this.heading.textContent = searching ? 'Search' : (TABS.find((t) => t.id === this.tab)?.label ?? '');
    this.results.hidden = !searching;
    this.resetTabBtn.hidden = searching;
    if (!searching) {
      for (const pane of this.panes.values()) {
        for (const el of pane.querySelectorAll<HTMLElement>(`${ITEM_SELECTOR}, .shortcut-group, .settings-hint, .shortcuts-footer`))
          el.hidden = false;
      }
      for (const [id, pane] of this.panes) pane.hidden = id !== this.tab;
      this.noResults.hidden = true;
      this.updateTabFade();
      return;
    }
    const words = q.split(/\s+/);
    let total = 0;
    for (const [id, pane] of this.panes) {
      const tabLabel = TABS.find((t) => t.id === id)?.label ?? '';
      let shown = 0;
      for (const el of pane.querySelectorAll<HTMLElement>(ITEM_SELECTOR)) {
        if (el.parentElement?.closest(ITEM_SELECTOR)) continue; // nested: follows its parent
        const text = `${el.textContent ?? ''} ${el.dataset.keywords ?? ''} ${tabLabel}`.toLowerCase();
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
    const label = TABS.find((t) => t.id === this.tab)?.label ?? '';
    const what: Record<SettingsTab, string> = {
      appearance: 'Theme, accent colour, app font, color theme, font and font size',
      editor: 'Editor engine, tab size, word wrap, minimap and smooth caret',
      running: 'Test cases (off) and the memory and output limits',
      languages: 'Every language’s flags, and versions back to Latest (your paths and skipped folders stay)',
      terminal: 'Every terminal setting (turned on, drop-down, Match editor colors)',
      keyboard: 'Every keyboard shortcut',
      general: 'The status bar’s items, system usage and git changes',
    };
    const choice = await confirmDialog({
      title: `Reset ${label} to its defaults?`,
      message: `${what[this.tab]} will be reset.`,
      buttons: [
        { label: 'Reset', value: 'reset', kind: 'danger' },
        { label: 'Cancel', value: 'cancel' },
      ],
      cancelValue: 'cancel',
    });
    if (choice !== 'reset') return;
    const d = defaultSettings();
    switch (this.tab) {
      case 'appearance':
        updateSettings((s) => {
          s.editor.theme = d.editor.theme;
          s.editor.accent = d.editor.accent;
          s.editor.uiFont = d.editor.uiFont;
        });
        break;
      case 'editor':
        updateSettings((s) => {
          s.editor.colorThemes = {};
          s.editor.fontFamily = d.editor.fontFamily;
          s.editor.fontSize = d.editor.fontSize;
          s.editor.engine = d.editor.engine;
          s.editor.tabSize = d.editor.tabSize;
          s.editor.wordWrap = d.editor.wordWrap;
          s.editor.minimap = d.editor.minimap;
          s.editor.smoothCaret = d.editor.smoothCaret;
        });
        break;
      case 'running':
        updateSettings((s) => {
          s.limits = { ...d.limits };
        });
        resizeLayout({ testCases: false });
        break;
      case 'languages':
        updateSettings((s) => {
          // Flags back to default and versions back to Latest; added paths and skipped folders stay.
          const kept: Settings['languages'] = {};
          for (const lang of store.get().languages) {
            const { paths, skip } = s.languages[lang.id] ?? {};
            kept[lang.id] = { flags: lang.defaultFlags, ...(paths?.length ? { paths } : {}), ...(skip?.length ? { skip } : {}) };
          }
          s.languages = kept;
        });
        void refreshLanguages();
        break;
      case 'keyboard':
        updateSettings((s) => {
          s.keybindings = {};
        });
        break;
      case 'general':
        updateSettings((s) => {
          s.editor.showSystemUsage = d.editor.showSystemUsage;
          s.editor.statusBarHidden = [];
          s.editor.gitChanges = d.editor.gitChanges;
        });
        break;
      case 'terminal':
        updateSettings((s) => {
          s.terminal = d.terminal;
        });
        break;
    }
  }

  private async confirmResetAll(): Promise<void> {
    const choice = await confirmDialog({
      title: 'Reset all settings to their defaults?',
      message: 'Appearance, editor preferences, limits, language flags, the terminal and keyboard shortcuts will be reset.',
      buttons: [
        { label: 'Reset All', value: 'reset', kind: 'danger' },
        { label: 'Cancel', value: 'cancel' },
      ],
      cancelValue: 'cancel',
    });
    if (choice === 'reset') resetSettings();
  }

  // --- Building blocks --------------------------------------------------------------------------

  /** A setting: label (and hint) on the left, its control on the right. `keywords` help search. */
  private row(label: string, control: HTMLElement, hint?: string, keywords = ''): HTMLElement {
    return h('div', { class: 'settings-row', dataset: { keywords } }, [
      h('div', { class: 'settings-label' }, [h('span', { text: label }), hint ? h('small', { text: hint }) : null]),
      control,
    ]);
  }

  private iconButton(name: 'close' | 'reset' | 'minus' | 'plus', label: string, onClick: () => void): HTMLButtonElement {
    const b = h('button', { class: 'icon-btn', title: label, attrs: { 'aria-label': label }, on: { click: onClick } });
    b.append(icon(name, 14));
    return b;
  }

  private fontSizeStepper(): HTMLElement {
    const value = h('span', { class: 'stepper-value' });
    const step = (delta: number) => () =>
      updateSettings((d) => {
        d.editor.fontSize = Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, d.editor.fontSize + delta));
      });
    const minus = this.iconButton('minus', 'Decrease font size', step(-1));
    const plus = this.iconButton('plus', 'Increase font size', step(1));
    this.syncers.push(() => {
      const size = store.get().settings.editor.fontSize;
      value.textContent = String(size);
      minus.disabled = size <= FONT_SIZE_MIN;
      plus.disabled = size >= FONT_SIZE_MAX;
    });
    return h('div', { class: 'stepper' }, [minus, value, plus]);
  }

  private segmented<V extends string>(
    values: readonly V[],
    labels: readonly string[],
    get: (s: Settings) => string,
    set: (draft: Settings, value: V) => void,
  ): HTMLElement {
    const buttons = values.map((v, i) =>
      h('button', {
        class: 'segment',
        text: labels[i] ?? v,
        on: { click: () => updateSettings((d) => set(d, v)) },
      }),
    );
    this.syncers.push(() => {
      const current = get(store.get().settings);
      buttons.forEach((b, i) => {
        const on = values[i] === current;
        b.classList.toggle('active', on);
        b.setAttribute('aria-pressed', String(on));
      });
    });
    return h('div', { class: 'segmented', attrs: { role: 'group' } }, buttons);
  }

  private toggle(get: (s: Settings) => boolean, set: (draft: Settings, value: boolean) => void): HTMLElement {
    const sw = h('button', { class: 'switch', attrs: { role: 'switch' } }, [h('span', { class: 'switch-knob' })]);
    sw.addEventListener('click', () => updateSettings((d) => set(d, !get(d))));
    this.syncers.push(() => {
      const on = get(store.get().settings);
      sw.classList.toggle('on', on);
      sw.setAttribute('aria-checked', String(on));
    });
    return sw;
  }

  /** Test case mode is panel state (not a setting), shared with the switch in the I/O tab. */
  private testCasesToggle(): HTMLElement {
    const sw = h('button', { class: 'switch', attrs: { role: 'switch', 'aria-label': 'Test cases' } }, [
      h('span', { class: 'switch-knob' }),
    ]);
    sw.addEventListener('click', () => resizeLayout({ testCases: !store.get().layout.testCases }));
    this.syncers.push(() => {
      const on = store.get().layout.testCases;
      sw.classList.toggle('on', on);
      sw.setAttribute('aria-checked', String(on));
    });
    return sw;
  }

  private engineSelect(): HTMLElement {
    const select = h(
      'select',
      { class: 'select engine-select' },
      EDITOR_ENGINES.map((e) => h('option', { text: e.name, attrs: { value: e.id, title: e.hint } })),
    );
    select.addEventListener('change', () =>
      updateSettings((d) => {
        d.editor.engine = select.value as EditorEngineId;
      }),
    );
    this.syncers.push(() => {
      select.value = store.get().settings.editor.engine;
    });
    return select;
  }

  /** The active engine's color themes; the list changes with the engine. */
  private colorThemeSelect(): HTMLElement {
    const select = h('select', { class: 'select color-theme-select' });
    let listedEngine: EditorEngineId | null = null;
    select.addEventListener('change', () => setColorTheme(store.get().settings.editor.engine, select.value));
    this.syncers.push(() => {
      const editor = store.get().settings.editor;
      if (listedEngine !== editor.engine) {
        listedEngine = editor.engine;
        select.replaceChildren(...colorThemeOptions(editor.engine));
      }
      select.value = colorThemeId(editor);
    });
    return select;
  }

  private terminalThemeSelect(): HTMLElement {
    const select = h(
      'select',
      { class: 'select' },
      TERMINAL_THEMES.map((t) => h('option', { text: t.name, attrs: { value: t.id } })),
    );
    select.addEventListener('change', () => updateSettings((d) => (d.terminal.colorTheme = select.value)));
    this.syncers.push(() => {
      select.value = store.get().settings.terminal.colorTheme;
    });
    return select;
  }

  private terminalFontSizeSelect(): HTMLElement {
    const select = h('select', { class: 'select' });
    const sizes: number[] = [];
    for (let n = FONT_SIZE_MIN; n <= FONT_SIZE_MAX; n++) sizes.push(n);
    select.addEventListener('change', () => updateSettings((d) => (d.terminal.fontSize = Number(select.value))));
    this.syncers.push(() => {
      select.replaceChildren(...sizes.map((n) => h('option', { text: String(n), attrs: { value: String(n) } })));
      select.value = String(store.get().settings.terminal.fontSize);
    });
    return select;
  }

  /** The presets, and any colour from the picker. */
  private accentPicker(): HTMLElement {
    const pick = (color: string): void => updateSettings((d) => (d.editor.accent = color.toLowerCase()));
    const swatches = ACCENT_PRESETS.map((p) => {
      const b = h('button', {
        class: 'accent-swatch',
        title: p.name,
        attrs: { type: 'button', 'aria-label': p.name },
        on: { click: () => pick(p.color) },
      });
      b.style.setProperty('--swatch', p.color);
      return b;
    });
    const custom = h('input', {
      class: 'accent-custom-input',
      attrs: { type: 'color', 'aria-label': 'Another colour', title: 'Another colour' },
    });
    custom.addEventListener('input', () => pick(custom.value));
    const customWrap = h('label', { class: 'accent-swatch accent-custom' }, [custom, icon('plus', 12)]);
    this.syncers.push(() => {
      const accent = store.get().settings.editor.accent;
      let preset = false;
      ACCENT_PRESETS.forEach((p, i) => {
        const on = p.color === accent;
        preset ||= on;
        swatches[i].classList.toggle('on', on);
        swatches[i].setAttribute('aria-pressed', String(on));
      });
      customWrap.classList.toggle('on', !preset);
      customWrap.style.setProperty('--swatch', preset ? 'transparent' : accent);
      custom.value = accent;
    });
    return h('div', { class: 'accent-swatches', attrs: { role: 'group', 'aria-label': 'Accent colour' } }, [...swatches, customWrap]);
  }

  /** A tick for each status bar item. */
  private statusItems(): HTMLElement {
    const boxes = STATUS_ITEMS.map((item) => {
      const box = h('input', { attrs: { type: 'checkbox' } });
      box.addEventListener('change', () =>
        updateSettings((d) => {
          const rest = d.editor.statusBarHidden.filter((x) => x !== item.id);
          d.editor.statusBarHidden = box.checked ? rest : [...rest, item.id];
        }),
      );
      return { id: item.id, box, el: h('label', { class: 'status-choice' }, [box, h('span', { text: item.label })]) };
    });
    this.syncers.push(() => {
      const hidden = store.get().settings.editor.statusBarHidden;
      for (const b of boxes) b.box.checked = !hidden.includes(b.id);
    });
    return h(
      'div',
      { class: 'status-choices' },
      boxes.map((b) => b.el),
    );
  }

  /** Inter (built in), or an installed font. */
  private appFontSelect(): HTMLElement {
    const select = h('select', { class: 'select', attrs: { 'aria-label': 'App font' } });
    let families: string[] = [];
    const fill = (): void => {
      const current = store.get().settings.editor.uiFont;
      const list = current && !families.includes(current) ? [current, ...families] : families;
      select.replaceChildren(
        h('option', { text: 'Inter (built in)', attrs: { value: '' } }),
        ...list.map((f) => h('option', { text: f, attrs: { value: f } })),
      );
      select.value = current;
    };
    select.addEventListener('change', () => updateSettings((d) => (d.editor.uiFont = select.value)));
    void api
      .getFonts()
      .then((list) => {
        families = list.fonts.filter((f) => !f.monospace).map((f) => f.family);
        fill();
      })
      .catch(() => {});
    this.syncers.push(fill);
    return select;
  }

  /** The terminal's own font: the system monospace one, or an installed monospaced one. */
  private terminalFontSelect(): HTMLElement {
    const select = h('select', { class: 'select' });
    let families: string[] = [];
    const fill = (): void => {
      const current = store.get().settings.terminal.fontFamily;
      const list = current && !families.includes(current) ? [current, ...families] : families;
      select.replaceChildren(
        h('option', { text: 'System monospace (default)', attrs: { value: '' } }),
        ...list.map((f) => h('option', { text: f, attrs: { value: f } })),
      );
      select.value = current;
    };
    select.addEventListener('change', () => updateSettings((d) => (d.terminal.fontFamily = select.value)));
    void api
      .getFonts()
      .then((list) => {
        families = list.fonts.filter((f) => f.monospace).map((f) => f.family);
        fill();
      })
      .catch(() => {});
    this.syncers.push(fill);
    return select;
  }

  private shellInput(): HTMLElement {
    const input = h('input', {
      class: 'input',
      attrs: { type: 'text', spellcheck: 'false', placeholder: 'Your login shell ($SHELL)', 'aria-label': 'Shell' },
    });
    const commit = (): void => {
      const v = input.value.trim();
      if (v !== store.get().settings.terminal.shell) updateSettings((d) => (d.terminal.shell = v));
    };
    input.addEventListener('change', commit);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') commit();
    });
    this.syncers.push(() => {
      if (document.activeElement !== input) input.value = store.get().settings.terminal.shell;
    });
    return input;
  }

  /** A whole number from min to max; anything outside is brought into range. */
  private numberInput(min: number, max: number, get: (s: Settings) => number, set: (draft: Settings, value: number) => void): HTMLElement {
    const input = h('input', { class: 'input number-input', attrs: { type: 'number', min: String(min), max: String(max), step: '1' } });
    const commit = (): void => {
      const n = Math.round(Number(input.value));
      if (!Number.isFinite(n) || input.value.trim() === '') {
        input.value = String(get(store.get().settings));
        return;
      }
      updateSettings((d) => set(d, Math.min(max, Math.max(min, n))));
      input.value = String(get(store.get().settings));
    };
    input.addEventListener('change', commit);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') commit();
    });
    this.syncers.push(() => {
      if (document.activeElement !== input) input.value = String(get(store.get().settings));
    });
    return input;
  }

  private renderLanguages(languages: Language[]): void {
    clearChildren(this.languageNav);
    clearChildren(this.languageList);
    if (languages.length === 0) {
      this.languageList.append(h('p', { class: 'muted', text: 'Loading languages…' }));
      return;
    }
    if (!languages.some((l) => l.id === this.languageId)) {
      // Open on the active file's language.
      const path = store.get().activePath;
      this.languageId = (path && effectiveLanguage(path)?.id) || languages[0].id;
    }
    for (const lang of languages) {
      this.languageNav.append(this.languageNavItem(lang));
      this.languageList.append(this.languageRow(lang));
    }
    this.showLanguage(this.languageId);
  }

  private showLanguage(id: string): void {
    this.languageId = id;
    for (const b of this.languageNav.querySelectorAll<HTMLButtonElement>('.language-nav-item')) {
      const on = b.dataset.id === id;
      b.classList.toggle('selected', on);
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
    }
    for (const row of this.languageList.querySelectorAll<HTMLElement>('.language-row'))
      row.classList.toggle('current', row.dataset.id === id);
  }

  private languageNavItem(lang: Language): HTMLElement {
    const b = h(
      'button',
      {
        class: 'language-nav-item',
        dataset: { id: lang.id },
        attrs: { type: 'button', role: 'tab', 'aria-controls': `language-${lang.id}` },
        on: {
          click: () => this.showLanguage(lang.id),
          keydown: (e) => {
            const items = [...this.languageNav.querySelectorAll<HTMLButtonElement>('.language-nav-item')];
            let i = items.indexOf(b);
            if (e.key === 'ArrowDown') i = (i + 1) % items.length;
            else if (e.key === 'ArrowUp') i = (i - 1 + items.length) % items.length;
            else if (e.key === 'Home') i = 0;
            else if (e.key === 'End') i = items.length - 1;
            else return;
            e.preventDefault();
            items[i].focus();
            this.showLanguage(items[i].dataset.id ?? '');
          },
        },
      },
      [h('span', { class: 'language-nav-name', text: lang.name })],
    );
    return b;
  }

  private languageRow(lang: Language): HTMLElement {
    const current = (): Language => store.get().languages.find((l) => l.id === lang.id) ?? lang;
    const settingsOf = (s: Settings) => s.languages[lang.id] ?? { flags: lang.defaultFlags };

    // --- Version: Latest or a picked one (the same choice as the top bar) ---
    const status = h('p', { class: 'language-status' });
    const versionSelect = h('select', { class: 'input language-version-select', attrs: { 'aria-label': `${lang.name} version` } });
    versionSelect.addEventListener('change', () => pickVersion(current(), versionSelect.value || null));
    const refresh = h(
      'button',
      {
        class: 'icon-btn version-refresh',
        title: 'Look for installed versions again',
        attrs: { type: 'button', 'aria-label': 'Look for installed versions again' },
        on: {
          click: () => {
            if (refresh.classList.contains('spinning')) return;
            refresh.classList.add('spinning');
            void refreshLanguages(true).finally(() => refresh.classList.remove('spinning'));
          },
        },
      },
      [icon('reset', 14)],
    );

    // --- Found: everything listed, the user's paths included ---
    const found = h('div', { class: 'language-found' });

    // --- Your paths: programs added by hand ---
    const added = h('div', { class: 'language-added' });
    const pathInput = h('input', {
      class: 'input',
      attrs: {
        type: 'text',
        spellcheck: 'false',
        placeholder: `~/…/bin/${lang.defaultProgram}`,
        'aria-label': `Add a ${lang.name} program`,
      },
    });
    const pathError = h('small', { class: 'language-path-error' });
    const addPath = (): void => {
      const p = pathInput.value.trim();
      const problem = addPathProblem(p, settingsOf(store.get().settings).paths ?? []);
      pathError.textContent = problem;
      if (problem) return;
      updateSettings((d) => {
        const ls = (d.languages[lang.id] ??= { flags: lang.defaultFlags });
        ls.paths = [...(ls.paths ?? []), p];
      });
      pathInput.value = '';
      void refreshLanguages();
    };
    pathInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        addPath();
      }
    });
    pathInput.addEventListener('input', () => (pathError.textContent = ''));
    const addBtn = h('button', { class: 'btn btn-small', text: 'Add', attrs: { type: 'button' }, on: { click: addPath } });
    const removePath = (p: string): void => {
      const version = current().versions.find((v) => v.addedAs === p);
      updateSettings((d) => {
        const ls = d.languages[lang.id];
        if (!ls) return;
        ls.paths = (ls.paths ?? []).filter((x) => x !== p);
        if (ls.program && (ls.program === p || ls.program === version?.id)) delete ls.program; // it was picked: back to Latest
      });
      void refreshLanguages();
    };

    // --- Skip folders: places not to look in ---
    const skipList = h('div', { class: 'language-added' });
    const skipInput = h('input', {
      class: 'input',
      attrs: {
        type: 'text',
        spellcheck: 'false',
        placeholder: '~/.local/share/uv or */uv/*',
        'aria-label': `A folder or pattern to skip for ${lang.name}`,
      },
    });
    const skipError = h('small', { class: 'language-path-error' });
    const addSkip = (): void => {
      const p = skipInput.value.trim().replace(/(.)\/+$/, '$1');
      const problem = addFolderProblem(p, settingsOf(store.get().settings).skip ?? []);
      skipError.textContent = problem;
      if (problem) return;
      updateSettings((d) => {
        const ls = (d.languages[lang.id] ??= { flags: lang.defaultFlags });
        ls.skip = [...(ls.skip ?? []), p];
      });
      skipInput.value = '';
      void refreshLanguages();
    };
    skipInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        addSkip();
      }
    });
    skipInput.addEventListener('input', () => (skipError.textContent = ''));
    const skipBtn = h('button', { class: 'btn btn-small', text: 'Skip', attrs: { type: 'button' }, on: { click: addSkip } });
    const removeSkip = (p: string): void => {
      updateSettings((d) => {
        const ls = d.languages[lang.id];
        if (ls) ls.skip = (ls.skip ?? []).filter((x) => x !== p);
      });
      void refreshLanguages();
    };

    // --- Flags ---
    const flags = h('input', {
      class: 'input flags-input',
      attrs: { type: 'text', spellcheck: 'false', placeholder: 'no flags', 'aria-label': `${lang.name} flags` },
    });
    flags.addEventListener('input', () =>
      updateSettings((d) => {
        d.languages[lang.id] = { ...settingsOf(d), flags: flags.value };
      }),
    );
    const resetFlags = this.iconButton('reset', 'Reset to default flags', () => {
      updateSettings((d) => {
        d.languages[lang.id] = { ...settingsOf(d), flags: lang.defaultFlags };
      });
      flags.value = lang.defaultFlags;
    });

    let listKey = '';
    this.syncers.push(() => {
      const st = settingsOf(store.get().settings);
      if (document.activeElement !== flags) flags.value = st.flags;
      resetFlags.disabled = st.flags === lang.defaultFlags;

      const l = current();
      const pinned = !!st.program;
      const key = JSON.stringify([l.versions, l.selected, l.addedPaths, l.skipped, st.paths, st.skip, pinned]);
      if (key === listKey) return;
      listKey = key;

      const used = l.versions.find((v) => v.id === l.selected);
      status.textContent = used
        ? `Runs with ${lang.name} ${used.label} (${pinned ? 'picked' : 'the latest'}): ${used.program}`
        : `Nothing found. Install ${l.defaultProgram}, or add its path below.`;
      status.classList.toggle('missing', !used);

      clearChildren(versionSelect);
      versionSelect.disabled = l.versions.length === 0;
      if (l.versions.length === 0) versionSelect.append(h('option', { text: 'None found', attrs: { value: '' } }));
      else versionSelect.append(h('option', { text: `Latest (${l.versions[0].label})`, attrs: { value: '' } }));
      for (const v of l.versions) versionSelect.append(h('option', { text: `${v.label} — ${v.program}`, attrs: { value: v.id } }));
      versionSelect.value = pinned && used ? used.id : '';

      clearChildren(found);
      if (l.versions.length === 0)
        found.append(
          h('p', {
            class: 'muted',
            text: `None on this machine (looked for ${l.defaultProgram} and similar names on PATH and in the usual install folders).`,
          }),
        );
      for (const v of l.versions) {
        found.append(
          h('div', { class: `language-found-row${v.id === l.selected ? ' used' : ''}`, title: v.line }, [
            h('span', { class: 'language-found-label', text: v.label }),
            h('span', { class: 'language-found-path', text: v.program, title: v.program }),
            v.added ? h('span', { class: 'language-tag', text: 'added' }) : null,
            v.id === l.selected ? h('span', { class: 'language-tag used', text: 'runs' }) : null,
          ]),
        );
      }

      clearChildren(added);
      for (const p of st.paths ?? []) {
        const problem = l.addedPaths.find((a) => a.path === p)?.problem;
        const version = l.versions.find((v) => v.addedAs === p);
        const known = l.addedPaths.some((a) => a.path === p);
        const state = problem
          ? h('span', { class: 'language-added-state bad', text: problem })
          : version
            ? h('span', { class: 'language-added-state ok', text: version.label })
            : h('span', { class: 'language-added-state', text: known ? 'same program as another path' : 'checking…' });
        const remove = this.iconButton('close', `Remove ${p}`, () => removePath(p));
        added.append(
          h('div', { class: 'language-added-row' }, [h('span', { class: 'language-added-path', text: p, title: p }), state, remove]),
        );
      }

      clearChildren(skipList);
      for (const p of st.skip ?? []) {
        const f = l.skipped.find((x) => x.path === p);
        const text = !f ? 'checking…' : f.hidden === 0 ? 'hides nothing' : `hides ${f.hidden}`;
        const remove = this.iconButton('close', `Look in ${p} again`, () => removeSkip(p));
        skipList.append(
          h('div', { class: 'language-added-row' }, [
            h('span', { class: 'language-added-path', text: p, title: p }),
            h('span', {
              class: `language-added-state${f && f.hidden === 0 ? ' warn' : ''}`,
              text,
              title: f && f.hidden === 0 ? 'Nothing found there: check the folder' : '',
            }),
            remove,
          ]),
        );
      }
    });

    const section = (label: string, ...content: (HTMLElement | null)[]): HTMLElement =>
      h('div', { class: 'language-section' }, [
        h('span', { class: 'language-section-label', text: label }),
        h('div', { class: 'language-section-body' }, content),
      ]);

    return h(
      'div',
      {
        class: 'language-row',
        dataset: { id: lang.id, keywords: 'version compiler interpreter program path flags latest' },
        attrs: { id: `language-${lang.id}`, role: 'tabpanel' },
      },
      [
        h('div', { class: 'language-head' }, [h('h4', { class: 'language-name', text: lang.name }), status]),
        section('Version', h('div', { class: 'language-inline' }, [versionSelect, refresh])),
        section('Found', found),
        section(
          'Your paths',
          added,
          h('div', { class: 'language-inline' }, [pathInput, addBtn]),
          pathError,
          h('small', {
            class: 'language-hint',
            text: `One program each: a full path (~/venvs/ml/bin/${lang.defaultProgram}) or a name on your PATH. It's listed with the ones found, and replaces a found one with the same version.`,
          }),
        ),
        section(
          'Skip folders',
          skipList,
          h('div', { class: 'language-inline' }, [skipInput, skipBtn]),
          skipError,
          h('small', {
            class: 'language-hint',
            text: 'A folder, or a pattern: * matches part of a name, ** any folders. Without a leading / or ~/ it matches anywhere: uv or */uv/* skips every uv folder. Versions in them (or linking into them) aren’t listed. Your paths always are.',
          }),
        ),
        section('Flags', h('div', { class: 'language-inline' }, [flags, resetFlags])),
      ],
    );
  }
}

/** A rule's problem as a sentence: "must be a single line" → "Must be a single line." */
function sentence(problem: string): string {
  return `${problem.charAt(0).toUpperCase()}${problem.slice(1)}.`;
}

/** Why a path can't be added ("" if it can): the server's rules, plus no duplicates. */
function addPathProblem(p: string, existing: string[]): string {
  if (p === '') return 'Type a path first.';
  const problem = toolPathProblem(p);
  if (problem) return sentence(problem);
  if (existing.includes(p)) return 'Already added.';
  if (existing.length >= MAX_TOOL_PATHS) return `At most ${MAX_TOOL_PATHS} paths.`;
  return '';
}

/** Why a folder can't be skipped ("" if it can): the server's rules, plus no duplicates. */
function addFolderProblem(p: string, existing: string[]): string {
  if (p === '') return 'Type a folder or pattern first.';
  const problem = folderProblem(p);
  if (problem) return sentence(problem);
  if (existing.includes(p)) return 'Already skipped.';
  if (existing.length >= MAX_TOOL_PATHS) return `At most ${MAX_TOOL_PATHS} folders.`;
  return '';
}
