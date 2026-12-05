// Quick settings (Ctrl+Shift+P): a small search box at the top, like VS Code's command
// palette, for changing a setting without opening Settings. Type to filter; Enter toggles a
// switch, or opens the setting's values (theme, engine, tab size, …) to pick one; a number
// (font size, limits) is typed in. Escape goes back a step, then closes. Moving through the
// values of light/dark, color theme or font shows each one live; leaving without choosing
// puts the saved one back.
import * as api from '../api/client';
import type { EditorEngineId, Settings } from '../api/types';
import { colorThemeName } from '../engines/themes';
import { showToast, store } from '../state/appState';
import { resizeLayout } from '../state/layout';
import { cancelPreview, previewSettings, updateSettings } from '../state/settings';
import {
  EDITOR_ENGINES,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  MEMORY_LIMIT_MIN_MB,
  OUTPUT_LIMIT_MIN_MB,
  TAB_SIZES,
} from '../state/settingsDefaults';
import { h } from '../util/dom';
import { icon } from '../util/icons';
import { colorThemeMenu } from './colorThemes';
import { claimPalette, releasePalette } from './paletteSlot';
import { openSettings, type SettingsTab } from './settingsModal';

// ---------------------------------------------------------------- the settings offered

interface Option {
  label: string;
  hint?: string;
  group?: string;
  checked: boolean;
  apply: () => void;
  /** Shows it live without saving (while it is the highlighted value). */
  preview?: () => void;
}

interface Base {
  label: string;
  /** Settings tab it lives in (shown, and searchable). */
  tab: string;
  keywords?: string;
}

type Item =
  | (Base & { kind: 'toggle'; get: () => boolean; set: (on: boolean) => void })
  | (Base & { kind: 'choice'; value: () => string; options: () => Option[] | Promise<Option[]> })
  | (Base & { kind: 'number'; value: () => number; unit: string; min: number; max?: number; set: (n: number) => void })
  | (Base & { kind: 'action'; run: () => void });

const s = (): Settings => store.get().settings;

function toggle(label: string, tab: string, keywords: string, get: () => boolean, set: (on: boolean) => void): Item {
  return { kind: 'toggle', label, tab, keywords, get, set };
}

const ITEMS: Item[] = [
  {
    kind: 'choice',
    label: 'Theme',
    tab: 'Appearance',
    keywords: 'light dark mode',
    value: () => (s().editor.theme === 'dark' ? 'Dark' : 'Light'),
    options: () =>
      (['light', 'dark'] as const).map((t) => ({
        label: t === 'dark' ? 'Dark' : 'Light',
        checked: s().editor.theme === t,
        apply: () => updateSettings((d) => (d.editor.theme = t)),
        preview: () => previewSettings((d) => (d.editor.theme = t)),
      })),
  },
  {
    kind: 'choice',
    label: 'Color theme',
    tab: 'Appearance',
    keywords: 'colour scheme syntax highlighting',
    value: () => colorThemeName(s().editor),
    options: () =>
      colorThemeMenu(s().editor.engine).map((m) => ({
        label: m.label,
        hint: m.hint,
        group: m.group,
        checked: !!m.checked,
        apply: m.onSelect,
        preview: m.preview,
      })),
  },
  {
    kind: 'number',
    label: 'Font size',
    tab: 'Appearance',
    keywords: 'zoom text bigger smaller',
    unit: 'px',
    min: FONT_SIZE_MIN,
    max: FONT_SIZE_MAX,
    value: () => s().editor.fontSize,
    set: (n) => updateSettings((d) => (d.editor.fontSize = n)),
  },
  {
    kind: 'choice',
    label: 'Font',
    tab: 'Appearance',
    keywords: 'typeface family monospace',
    value: () => s().editor.fontFamily || 'System monospace',
    options: async () => {
      const current = s().editor.fontFamily;
      const fonts = (await api.getFonts()).fonts.filter((f) => f.monospace);
      const pick = (family: string) => () => updateSettings((d) => (d.editor.fontFamily = family));
      const show = (family: string) => () => previewSettings((d) => (d.editor.fontFamily = family));
      return [
        { label: 'System monospace (default)', checked: current === '', apply: pick(''), preview: show('') },
        ...fonts.map((f) => ({ label: f.family, checked: f.family === current, apply: pick(f.family), preview: show(f.family) })),
      ];
    },
  },
  {
    kind: 'choice',
    label: 'Editor engine',
    tab: 'Editor',
    keywords: 'monaco codemirror ace prism lightweight',
    value: () => EDITOR_ENGINES.find((e) => e.id === s().editor.engine)?.name ?? s().editor.engine,
    options: () =>
      EDITOR_ENGINES.map((e) => ({
        label: e.name,
        hint: e.hint,
        checked: s().editor.engine === e.id,
        apply: () => updateSettings((d) => (d.editor.engine = e.id as EditorEngineId)),
      })),
  },
  {
    kind: 'choice',
    label: 'Tab size',
    tab: 'Editor',
    keywords: 'indent indentation spaces',
    value: () => String(s().editor.tabSize),
    options: () =>
      TAB_SIZES.map((n) => ({
        label: `${n} spaces`,
        checked: s().editor.tabSize === n,
        apply: () => updateSettings((d) => (d.editor.tabSize = n)),
      })),
  },
  toggle(
    'Word wrap',
    'Editor',
    'line wrapping long lines',
    () => s().editor.wordWrap,
    (on) => updateSettings((d) => (d.editor.wordWrap = on)),
  ),
  toggle(
    'Minimap',
    'Editor',
    'overview',
    () => s().editor.minimap,
    (on) => updateSettings((d) => (d.editor.minimap = on)),
  ),
  toggle(
    'Smooth caret',
    'Editor',
    'cursor animation',
    () => s().editor.smoothCaret,
    (on) => updateSettings((d) => (d.editor.smoothCaret = on)),
  ),
  toggle(
    'Test cases',
    'Running',
    'leetcode expected output input stdin',
    () => store.get().layout.testCases,
    (on) => resizeLayout({ testCases: on }),
  ),
  {
    kind: 'number',
    label: 'Memory limit',
    tab: 'Running',
    keywords: 'ram limits',
    unit: 'MB',
    min: MEMORY_LIMIT_MIN_MB,
    value: () => s().limits.memoryLimitMB,
    set: (n) => updateSettings((d) => (d.limits.memoryLimitMB = n)),
  },
  {
    kind: 'number',
    label: 'Output limit',
    tab: 'Running',
    keywords: 'limits stdout stderr',
    unit: 'MB',
    min: OUTPUT_LIMIT_MIN_MB,
    value: () => s().limits.outputLimitMB,
    set: (n) => updateSettings((d) => (d.limits.outputLimitMB = n)),
  },
  toggle(
    'System usage',
    'General',
    'status bar cpu memory disk folder size',
    () => s().editor.showSystemUsage,
    (on) => updateSettings((d) => (d.editor.showSystemUsage = on)),
  ),
  ...(
    [
      ['Open Settings', 'appearance', 'preferences all'],
      ['Open Settings: Languages', 'languages', 'compiler flags install'],
      ['Open Settings: Keyboard shortcuts', 'keyboard', 'keybindings keys'],
    ] as [string, SettingsTab, string][]
  ).map(([label, tab, keywords]): Item => ({ kind: 'action', label, tab: 'Settings', keywords, run: () => openSettings(tab) })),
];

// ---------------------------------------------------------------- matching

/**
 * Scores `text` against the query (higher is better; -1 = no match) and returns the matched
 * character ranges in the label for highlighting. Every query word must match: as a substring
 * (best at a word start), or else as letters in order ("wwr" → "Word wrap").
 */
function match(label: string, extra: string, query: string): { score: number; ranges: [number, number][] } {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return { score: 0, ranges: [] };
  const l = label.toLowerCase();
  const all = `${l} ${extra.toLowerCase()}`;
  let score = 0;
  const ranges: [number, number][] = [];
  for (const w of words) {
    const i = l.indexOf(w);
    if (i >= 0) {
      score += i === 0 ? 30 : /\s/.test(l[i - 1] ?? '') ? 20 : 10;
      ranges.push([i, i + w.length]);
      continue;
    }
    if (all.includes(w)) {
      score += 4; // a keyword or the tab name
      continue;
    }
    // Letters in order in the label.
    let from = 0;
    const hits: number[] = [];
    for (const ch of w) {
      const j = l.indexOf(ch, from);
      if (j < 0) return { score: -1, ranges: [] };
      hits.push(j);
      from = j + 1;
    }
    score += 2;
    for (const j of hits) ranges.push([j, j + 1]);
  }
  return { score, ranges };
}

function highlighted(text: string, ranges: [number, number][]): (string | HTMLElement)[] {
  if (ranges.length === 0) return [text];
  const marks = new Array<boolean>(text.length).fill(false);
  for (const [a, b] of ranges) for (let i = a; i < b; i++) marks[i] = true;
  const out: (string | HTMLElement)[] = [];
  let i = 0;
  while (i < text.length) {
    const on = marks[i];
    let j = i;
    while (j < text.length && marks[j] === on) j++;
    out.push(on ? h('mark', { text: text.slice(i, j) }) : text.slice(i, j));
    i = j;
  }
  return out;
}

// ---------------------------------------------------------------- the palette

interface Row {
  el: HTMLElement;
  run: () => void;
  preview?: () => void;
}

let open: (() => void) | null = null; // closes the open palette

/** Opens quick settings, or closes it if it is open (the same shortcut). */
export function toggleQuickSettings(): void {
  if (open) {
    open();
    return;
  }
  if (store.get().modal !== null) return; // a dialog is open
  showPalette();
}

function showPalette(): void {
  const previousFocus = document.activeElement as HTMLElement | null;
  const input = h('input', {
    class: 'qs-input',
    attrs: {
      type: 'text',
      spellcheck: 'false',
      autocomplete: 'off',
      'aria-label': 'Search settings',
      role: 'combobox',
      'aria-expanded': 'true',
      'aria-controls': 'qs-list',
    },
  });
  const crumb = h('span', { class: 'qs-crumb' });
  const list = h('div', { class: 'qs-list', attrs: { id: 'qs-list', role: 'listbox' } });
  const foot = h('div', { class: 'qs-foot' });
  const box = h('div', { class: 'qs', attrs: { role: 'dialog', 'aria-label': 'Quick settings' } }, [
    h('div', { class: 'qs-field' }, [icon('search', 14), crumb, input]),
    list,
    foot,
  ]);
  const layer = h('div', { class: 'qs-layer' }, [box]);
  document.body.append(layer);

  /** The step: all settings, or one setting's values / number. */
  let step:
    | { kind: 'root' }
    | { kind: 'choice'; item: Item & { kind: 'choice' }; options: Option[] }
    | { kind: 'number'; item: Item & { kind: 'number' } } = { kind: 'root' };
  let rows: Row[] = [];
  let active = 0;
  let loading = 0;

  function close(): void {
    if (!layer.isConnected) return;
    cancelPreview(); // left without choosing: the saved value comes back
    releasePalette(close);
    layer.remove();
    document.removeEventListener('pointerdown', onOutside, true);
    open = null;
    if (previousFocus?.isConnected) previousFocus.focus();
  }
  open = close;
  claimPalette(close);

  function onOutside(e: PointerEvent): void {
    if (!box.contains(e.target as Node)) close();
  }
  document.addEventListener('pointerdown', onOutside, true);

  function done(message: string): void {
    close();
    showToast(message, 'info');
  }

  function setActive(i: number): void {
    if (rows.length === 0) return;
    active = (i + rows.length) % rows.length;
    rows.forEach((r, j) => r.el.classList.toggle('active', j === active));
    const el = rows[active].el;
    el.scrollIntoView({ block: 'nearest' });
    input.setAttribute('aria-activedescendant', el.id);
    rows[active].preview?.();
  }

  function row(id: string, content: (string | Element | null)[], run: () => void): Row {
    const el = h('div', { class: 'qs-row', attrs: { id, role: 'option' } }, content);
    const r: Row = { el, run };
    el.addEventListener('mousedown', (e) => e.preventDefault()); // keep focus in the input
    el.addEventListener('click', () => run());
    el.addEventListener('mousemove', () => {
      const i = rows.indexOf(r);
      if (i !== active) setActive(i);
    });
    return r;
  }

  function valueEl(item: Item): HTMLElement | null {
    switch (item.kind) {
      case 'toggle': {
        const on = item.get();
        return h('span', { class: `qs-value qs-switch${on ? ' on' : ''}`, text: on ? 'On' : 'Off' });
      }
      case 'choice':
        return h('span', { class: 'qs-value', text: item.value() });
      case 'number':
        return h('span', { class: 'qs-value', text: `${item.value()} ${item.unit}` });
      default:
        return null;
    }
  }

  function choose(item: Item): void {
    switch (item.kind) {
      case 'toggle': {
        const on = !item.get();
        item.set(on);
        done(`${item.label}: ${on ? 'On' : 'Off'}`);
        return;
      }
      case 'action':
        close();
        item.run();
        return;
      case 'number':
        step = { kind: 'number', item };
        input.value = String(item.value());
        render();
        input.select();
        return;
      case 'choice': {
        const seq = ++loading;
        const got = item.options();
        const show = (options: Option[]): void => {
          if (seq !== loading || !open) return;
          step = { kind: 'choice', item, options };
          input.value = '';
          render();
          const current = options.findIndex((o) => o.checked);
          if (current >= 0) setActive(current);
        };
        if (got instanceof Promise) {
          foot.textContent = 'Loading…';
          got.then(show).catch((err: unknown) => {
            foot.textContent = `Couldn't load the choices: ${api.errorMessage(err)}`;
          });
        } else show(got);
      }
    }
  }

  function back(): void {
    cancelPreview();
    step = { kind: 'root' };
    input.value = '';
    render();
  }

  function render(): void {
    const q = input.value.trim();
    rows = [];
    list.replaceChildren();
    crumb.hidden = step.kind === 'root';
    // While previewing, keep the box short so most of the editor stays visible below it.
    box.classList.toggle('previewing', step.kind === 'choice' && step.options.some((o) => o.preview));
    if (step.kind === 'root') {
      input.placeholder = 'Search settings (word wrap, theme, font size…)';
      const scored = ITEMS.map((item) => ({ item, m: match(item.label, `${item.keywords ?? ''} ${item.tab}`, q) }))
        .filter((x) => x.m.score >= 0)
        .sort((a, b) => b.m.score - a.m.score); // stable: list order within a score
      scored.forEach(({ item, m }, i) =>
        rows.push(
          row(
            `qs-${i}`,
            [
              h('span', { class: 'qs-label' }, highlighted(item.label, m.ranges)),
              h('span', { class: 'qs-tab', text: item.tab }),
              valueEl(item),
              item.kind === 'choice' ? icon('chevronRight', 12) : null,
            ],
            () => choose(item),
          ),
        ),
      );
      foot.textContent = rows.length ? 'Enter: toggle or choose · Esc: close' : `No settings match “${q}”.`;
    } else if (step.kind === 'choice') {
      const { item, options } = step;
      crumb.textContent = item.label;
      input.placeholder = `Choose ${item.label.toLowerCase()}…`;
      let lastGroup: string | undefined;
      options
        .map((o) => ({ o, m: match(o.label, `${o.hint ?? ''} ${o.group ?? ''}`, q) }))
        .filter((x) => x.m.score >= 0)
        .sort((a, b) => (q ? b.m.score - a.m.score : 0))
        .forEach(({ o, m }, i) => {
          if (!q && o.group && o.group !== lastGroup) {
            list.append(h('div', { class: 'qs-group', text: o.group }));
            lastGroup = o.group;
          }
          const r = row(
            `qs-${i}`,
            [
              h('span', { class: 'qs-check' }, o.checked ? [icon('check', 12)] : []),
              h('span', { class: 'qs-label' }, highlighted(o.label, m.ranges)),
              o.hint ? h('span', { class: 'qs-tab', text: o.hint }) : null,
            ],
            () => {
              o.apply();
              done(`${item.label}: ${o.label}`);
            },
          );
          r.preview = o.preview;
          rows.push(r);
          list.append(r.el); // right after its group heading
        });
      foot.textContent = rows.length ? 'Enter: choose · Esc: back' : `Nothing matches “${q}”.`;
    } else {
      const { item } = step;
      crumb.textContent = item.label;
      input.placeholder = `${item.label} in ${item.unit}`;
      const range = item.max !== undefined ? `${item.min}–${item.max}` : `at least ${item.min}`;
      const n = Number(input.value);
      const valid = input.value.trim() !== '' && Number.isInteger(n) && n >= item.min && (item.max === undefined || n <= item.max);
      foot.textContent = valid
        ? `Enter: set ${item.label.toLowerCase()} to ${n} ${item.unit} · Esc: back`
        : `Type a whole number, ${range} ${item.unit}.`;
      foot.classList.toggle('invalid', !valid && input.value.trim() !== '');
    }
    for (const r of rows) if (!r.el.isConnected) list.append(r.el);
    list.hidden = rows.length === 0;
    if (step.kind !== 'number') foot.classList.remove('invalid');
    active = 0;
    setActive(0);
  }

  input.addEventListener('input', () => render());
  input.addEventListener('keydown', (e) => {
    switch (e.key) {
      case 'ArrowDown':
      case 'ArrowUp':
        e.preventDefault();
        setActive(active + (e.key === 'ArrowDown' ? 1 : -1));
        return;
      case 'PageDown':
      case 'PageUp':
        e.preventDefault();
        setActive(Math.max(0, Math.min(rows.length - 1, active + (e.key === 'PageDown' ? 8 : -8))));
        return;
      case 'Enter': {
        e.preventDefault();
        if (step.kind === 'number') {
          const { item } = step;
          const n = Number(input.value);
          if (!Number.isInteger(n) || n < item.min || (item.max !== undefined && n > item.max)) return;
          item.set(n);
          done(`${item.label}: ${n} ${item.unit}`);
          return;
        }
        rows[active]?.run();
        return;
      }
      case 'Escape':
        e.preventDefault();
        e.stopPropagation();
        if (step.kind !== 'root') back();
        else close();
        return;
      case 'Backspace':
        if (step.kind !== 'root' && input.value === '') {
          e.preventDefault();
          back();
        }
    }
  });

  render();
  input.focus();
}
