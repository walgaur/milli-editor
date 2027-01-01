// The Settings window's controls: rows, switches, segmented choices, selects, number fields
// and the like. Each one keeps itself in step with the settings through the window's list
// of syncers (run on every store change while the window is open).
import type { EditorEngineId, Settings, TerminalThemeId } from '../../api/types';
import { colorThemeId } from '../../engines/themes';
import { store } from '../../state/appState';
import { installedFonts } from '../../state/fonts';
import { changeFontSize } from '../../state/keybindings';
import { resizeLayout } from '../../state/layout';
import { updateSettings } from '../../state/settings';
import { ACCENT_PRESETS, EDITOR_ENGINES, FONT_SIZE_MAX, FONT_SIZE_MIN, STATUS_ITEMS, TERMINAL_THEMES } from '../../state/settingsDefaults';
import { h } from '../../util/dom';
import { icon } from '../../util/icons';
import { colorThemeOptions, setColorTheme } from '../colorThemes';

export type Syncers = (() => void)[];

/** Rows made so far: each label has an id of its own. */
let rows = 0;

export class Controls {
  constructor(private readonly syncers: Syncers) {}

  /** A setting: label (and hint) on the left, its control on the right. `keywords` help search. */
  row(label: string, control: HTMLElement, hint?: string, keywords = ''): HTMLElement {
    // The label names the control too; one made of several is a group of that name.
    const id = `setting-${++rows}`;
    const fields = control.matches('button, input, select') ? [control] : [...control.querySelectorAll('input, select')];
    if (fields.length === 1) fields[0].setAttribute('aria-labelledby', id);
    if (fields[0] !== control) {
      control.setAttribute('role', 'group');
      control.setAttribute('aria-labelledby', id);
    }
    return h('div', { class: 'settings-row', dataset: { keywords } }, [
      h('div', { class: 'settings-label' }, [h('span', { text: label, attrs: { id } }), hint ? h('small', { text: hint }) : null]),
      control,
    ]);
  }

  iconButton(name: 'close' | 'reset' | 'minus' | 'plus', label: string, onClick: () => void): HTMLButtonElement {
    const b = h('button', { class: 'icon-btn', title: label, attrs: { 'aria-label': label }, on: { click: onClick } });
    b.append(icon(name));
    return b;
  }

  fontSizeStepper(): HTMLElement {
    const value = h('span', { class: 'stepper-value' });
    const step = (delta: number) => () => changeFontSize(delta);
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

  segmented<V extends string>(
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

  toggle(get: (s: Settings) => boolean, set: (draft: Settings, value: boolean) => void): HTMLElement {
    const sw = h('button', { class: 'switch', attrs: { role: 'switch' } }, [h('span', { class: 'switch-knob' })]);
    sw.addEventListener('click', () => {
      const on = !get(store.get().settings);
      updateSettings((d) => set(d, on));
    });
    this.syncers.push(() => {
      const on = get(store.get().settings);
      sw.classList.toggle('on', on);
      sw.setAttribute('aria-checked', String(on));
    });
    return sw;
  }

  /** Test case mode is panel state (not a setting), shared with the switch in the I/O tab. */
  testCasesToggle(): HTMLElement {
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

  engineSelect(): HTMLElement {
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
  colorThemeSelect(): HTMLElement {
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

  terminalThemeSelect(): HTMLElement {
    const select = h(
      'select',
      { class: 'select' },
      TERMINAL_THEMES.map((t) => h('option', { text: t.name, attrs: { value: t.id } })),
    );
    select.addEventListener('change', () => updateSettings((d) => (d.terminal.colorTheme = select.value as TerminalThemeId)));
    this.syncers.push(() => {
      select.value = store.get().settings.terminal.colorTheme;
    });
    return select;
  }

  terminalFontSizeSelect(): HTMLElement {
    const select = h('select', { class: 'select' });
    const sizes: number[] = [];
    for (let n = FONT_SIZE_MIN; n <= FONT_SIZE_MAX; n++) sizes.push(n);
    select.addEventListener('change', () => updateSettings((d) => (d.terminal.fontSize = Number(select.value))));
    select.replaceChildren(...sizes.map((n) => h('option', { text: String(n), attrs: { value: String(n) } })));
    this.syncers.push(() => {
      const value = String(store.get().settings.terminal.fontSize);
      if (select.value !== value) select.value = value;
    });
    return select;
  }

  /** The presets, and any colour from the picker. */
  accentPicker(): HTMLElement {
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
    const customWrap = h('label', { class: 'accent-swatch accent-custom' }, [custom, icon('plus', 11)]);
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
  statusItems(): HTMLElement {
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
  appFontSelect(): HTMLElement {
    return this.fontSelect(
      'Inter (built in)',
      false,
      (s) => s.editor.uiFont,
      (d, f) => (d.editor.uiFont = f),
      'App font',
    );
  }

  /** The terminal's own font: the system monospace one, or an installed monospaced one. */
  terminalFontSelect(): HTMLElement {
    return this.fontSelect(
      'System monospace (default)',
      true,
      (s) => s.terminal.fontFamily,
      (d, f) => (d.terminal.fontFamily = f),
    );
  }

  /** "" (the default, named `defaultLabel`) or an installed font (`monospace`: only those). */
  fontSelect(
    defaultLabel: string,
    monospace: boolean,
    get: (s: Settings) => string,
    set: (draft: Settings, family: string) => void,
    label?: string,
  ): HTMLElement {
    const select = h('select', { class: 'select', attrs: label ? { 'aria-label': label } : {} });
    let families: string[] = [];
    // What the options were built from: they're rebuilt only when that changes (there can be
    // hundreds, and sync runs on every store change).
    let built: { families: string[]; extra: string } | null = null;
    const fill = (): void => {
      const current = get(store.get().settings);
      const extra = current && !families.includes(current) ? current : ''; // chosen, not installed
      if (built?.families !== families || built.extra !== extra) {
        built = { families, extra };
        select.replaceChildren(
          h('option', { text: defaultLabel, attrs: { value: '' } }),
          ...(extra ? [extra, ...families] : families).map((f) => h('option', { text: f, attrs: { value: f } })),
        );
      }
      if (select.value !== current) select.value = current;
    };
    select.addEventListener('change', () => updateSettings((d) => set(d, select.value)));
    void installedFonts()
      .then((list) => {
        families = list.filter((f) => f.monospace === monospace).map((f) => f.family);
        fill();
      })
      .catch(() => {});
    this.syncers.push(fill);
    return select;
  }

  shellInput(): HTMLElement {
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
  numberInput(min: number, max: number, get: (s: Settings) => number, set: (draft: Settings, value: number) => void): HTMLElement {
    const input = h('input', { class: 'input number-input', attrs: { type: 'number', min: String(min), max: String(max), step: '1' } });
    const commit = (): void => {
      const n = Math.round(Number(input.value));
      if (!Number.isFinite(n) || input.value.trim() === '') {
        input.value = String(get(store.get().settings));
        return;
      }
      const value = Math.min(max, Math.max(min, n));
      // Enter commits, and so does the change event that follows it: save once.
      if (value !== get(store.get().settings)) updateSettings((d) => set(d, value));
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
}
