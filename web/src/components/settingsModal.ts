// Settings modal: Editor, Languages and Limits sections. Changes apply instantly.
import type { EditorEngineId, Language, Settings } from '../api/types';
import { store } from '../state/appState';
import { resetSettings, updateSettings } from '../state/settings';
import {
  EDITOR_ENGINES,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  MEMORY_LIMIT_MIN_MB,
  OUTPUT_LIMIT_MIN_MB,
  TAB_SIZES,
} from '../state/settingsDefaults';
import { clearChildren, h } from '../util/dom';
import { icon } from '../util/icons';
import { confirmDialog } from './confirmDialog';
import { isCapturingShortcut } from '../state/keybindings';
import { shortcutsEditor } from './shortcutsEditor';
import { fontPicker } from './fontPicker';
import { resizeLayout } from '../state/layout';
import { colorThemeOptions, setColorTheme } from './colorThemes';
import { colorThemeId } from '../engines/themes';

export function mountSettingsModal(): void {
  let view: SettingsView | null = null;

  store.select(
    (s) => s.modal === 'settings',
    (open) => {
      if (open && !view) view = new SettingsView(() => store.set({ modal: null }));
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
  private readonly syncers: (() => void)[] = [];
  private readonly languageList = h('div', { class: 'settings-languages' });
  private readonly shortcuts = shortcutsEditor();
  private readonly fonts = fontPicker();
  private languagesKey = '';

  constructor(private readonly close: () => void) {
    const modal = h('div', { class: 'modal settings-modal', attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Settings' } }, [
      h('div', { class: 'modal-header' }, [
        h('h2', { text: 'Settings' }),
        this.iconButton('close', 'Close', close),
      ]),
      h('div', { class: 'modal-body' }, [
        this.section('Editor', [
          this.row('Editor engine', this.engineSelect(), 'Open files carry over; undo history restarts.'),
          this.row('Font size', this.fontSizeStepper()),
          h('div', { class: 'settings-block' }, [
            h('div', { class: 'settings-label' }, [
              h('span', { text: 'Font' }),
              h('small', { text: 'Fonts installed on this computer. Also used for STDIN and the output.' }),
            ]),
            this.fonts.element,
          ]),
          this.row('Theme', this.segmented(['light', 'dark'], ['Light', 'Dark'], (s) => s.editor.theme, (d, v) => (d.editor.theme = v))),
          this.row('Color theme', this.colorThemeSelect(), 'Each editor engine has its own themes and remembers its choice.'),
          this.row('Word wrap', this.toggle((s) => s.editor.wordWrap, (d, v) => (d.editor.wordWrap = v))),
          this.row(
            'Minimap',
            this.toggle((s) => s.editor.minimap, (d, v) => (d.editor.minimap = v)),
            'Code overview on the right edge. Click or drag it to scroll.',
          ),
          this.row(
            'Smooth caret',
            this.toggle((s) => s.editor.smoothCaret, (d, v) => (d.editor.smoothCaret = v)),
            'Animated cursor movement (Monaco, CodeMirror, Ace).',
          ),
          this.row(
            'Tab size',
            this.segmented(
              TAB_SIZES.map(String),
              TAB_SIZES.map(String),
              (s) => String(s.editor.tabSize),
              (d, v) => (d.editor.tabSize = Number(v)),
            ),
          ),
        ]),
        this.section('Running', [
          this.row(
            'Test cases',
            this.testCasesToggle(),
            'I/O tab: several inputs per file, each with its own output and an optional expected output to check it against. Same as the switch above the panel.',
          ),
        ]),
        this.section('Keyboard shortcuts', [this.shortcuts.element]),
        this.section('Languages', [this.languageList]),
        this.section('Limits', [
          this.row(
            'Memory limit (MB)',
            this.numberInput(MEMORY_LIMIT_MIN_MB, (s) => s.limits.memoryLimitMB, (d, v) => (d.limits.memoryLimitMB = v)),
            'Applies to the running program, not the compiler.',
          ),
          this.row(
            'Output limit (MB)',
            this.numberInput(OUTPUT_LIMIT_MIN_MB, (s) => s.limits.outputLimitMB, (d, v) => (d.limits.outputLimitMB = v)),
            'stdout and stderr combined.',
          ),
        ]),
      ]),
      h('div', { class: 'modal-footer' }, [
        h('button', { class: 'btn', text: 'Reset to defaults', on: { click: () => void this.confirmReset() } }),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn btn-primary', text: 'Done', on: { click: close } }),
      ]),
    ]);

    this.backdrop = h('div', { class: 'modal-backdrop' }, [modal]);
    this.backdrop.addEventListener('mousedown', (e) => {
      if (e.target === this.backdrop) close();
    });
    document.addEventListener('keydown', this.onKey, true);
    document.body.append(this.backdrop);
    this.sync();
    modal.querySelector<HTMLElement>('button, input, select')?.focus();
  }

  destroy(): void {
    document.removeEventListener('keydown', this.onKey, true);
    const el = this.backdrop;
    el.classList.add('closing');
    setTimeout(() => el.remove(), 120);
  }

  sync(): void {
    const languages = store.get().languages;
    const key = languages.map((l) => `${l.id}:${l.available}:${l.version}`).join('|');
    if (key !== this.languagesKey) {
      this.languagesKey = key;
      this.renderLanguages(languages);
    }
    for (const fn of this.syncers) fn();
    this.shortcuts.sync();
    this.fonts.sync();
  }

  private readonly onKey = (e: KeyboardEvent): void => {
    // Only handle Escape when no dialog is stacked above us (and no shortcut is being recorded).
    if (isCapturingShortcut() || this.fonts.handlesEscape()) return;
    const stack = document.querySelectorAll('.modal-backdrop');
    if (e.key === 'Escape' && stack[stack.length - 1] === this.backdrop) {
      e.preventDefault();
      e.stopPropagation();
      this.close();
    }
  };

  private async confirmReset(): Promise<void> {
    const choice = await confirmDialog({
      title: 'Reset all settings to their defaults?',
      message: 'Editor preferences, language flags and limits will be reset.',
      buttons: [
        { label: 'Reset', value: 'reset', kind: 'danger' },
        { label: 'Cancel', value: 'cancel' },
      ],
      cancelValue: 'cancel',
    });
    if (choice === 'reset') resetSettings();
  }

  // --- Building blocks --------------------------------------------------------------------------

  private section(title: string, children: HTMLElement[]): HTMLElement {
    return h('section', { class: 'settings-section' }, [h('h3', { text: title }), ...children]);
  }

  private row(label: string, control: HTMLElement, hint?: string): HTMLElement {
    return h('div', { class: 'settings-row' }, [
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
    const sw = h('button', { class: 'switch', attrs: { role: 'switch', 'aria-label': 'Test cases' } }, [h('span', { class: 'switch-knob' })]);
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

  private numberInput(min: number, get: (s: Settings) => number, set: (draft: Settings, value: number) => void): HTMLElement {
    const input = h('input', { class: 'input number-input', attrs: { type: 'number', min: String(min), step: '1' } });
    const commit = (): void => {
      const n = Math.round(Number(input.value));
      if (!Number.isFinite(n) || input.value.trim() === '') {
        input.value = String(get(store.get().settings));
        return;
      }
      updateSettings((d) => set(d, Math.max(min, n)));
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
    clearChildren(this.languageList);
    if (languages.length === 0) {
      this.languageList.append(h('p', { class: 'muted', text: 'Loading languages…' }));
      return;
    }
    for (const lang of languages) this.languageList.append(this.languageRow(lang));
  }

  private languageRow(lang: Language): HTMLElement {
    const flagsOf = (s: Settings): string => s.languages[lang.id]?.flags ?? lang.defaultFlags;
    const input = h('input', {
      class: 'input flags-input',
      attrs: { type: 'text', spellcheck: 'false', placeholder: 'no flags', 'aria-label': `${lang.name} flags` },
    });
    input.addEventListener('input', () =>
      updateSettings((d) => {
        d.languages[lang.id] = { flags: input.value };
      }),
    );
    const reset = this.iconButton('reset', 'Reset to default flags', () => {
      updateSettings((d) => {
        d.languages[lang.id] = { flags: lang.defaultFlags };
      });
      input.value = lang.defaultFlags;
    });
    this.syncers.push(() => {
      const flags = flagsOf(store.get().settings);
      if (document.activeElement !== input) input.value = flags;
      reset.disabled = flags === lang.defaultFlags;
    });

    const badge = lang.available
      ? h('span', { class: 'badge ok', text: 'Installed', title: lang.version || lang.name })
      : h('span', {
          class: 'badge missing',
          text: 'Not installed',
          title: `Install with: milli lang install ${lang.id}`,
        });

    return h('div', { class: 'language-row' }, [
      h('div', { class: 'language-info' }, [
        h('span', { class: 'language-name', text: lang.name }),
        badge,
        lang.available && lang.version ? h('small', { class: 'language-version', text: lang.version }) : null,
        !lang.available ? h('small', { class: 'language-version', text: `milli lang install ${lang.id}` }) : null,
      ]),
      h('div', { class: 'language-flags' }, [input, reset]),
    ]);
  }
}
