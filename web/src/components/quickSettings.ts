// The command bar (Ctrl+K): one search for files, actions and settings. Type to filter;
// Enter opens a file, runs an action, toggles a switch, or opens a setting's values (theme,
// engine, tab size, …) to pick one; a number (font size, limits) is typed in. Escape goes
// back a step, then closes. Moving through the values of light/dark, color theme or font
// shows each one live; leaving without choosing puts the saved one back. Ctrl+Shift+P opens
// it at the settings only.
import * as api from '../api/client';
import type { EditorEngineId, Settings } from '../api/types';
import { colorThemeName } from '../engines/themes';
import { activeRun, showToast, store } from '../state/appState';
import { canShowChanges } from '../state/git';
import { effectiveLanguage } from '../state/languages';
import { resizeLayout, toggleExplorer } from '../state/layout';
import { toggleRun } from '../state/run';
import { newScratch } from '../state/scratch';
import { cancelPreview, previewSettings, updateSettings } from '../state/settings';
import {
  EDITOR_ENGINES,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  MEMORY_LIMIT_MAX_MB,
  MEMORY_LIMIT_MIN_MB,
  OUTPUT_LIMIT_MAX_MB,
  OUTPUT_LIMIT_MIN_MB,
  TAB_SIZES,
} from '../state/settingsDefaults';
import { openFile } from '../state/tabs';
import { newTab, showOrHideTerminal } from '../state/terminal';
import { isZen, toggleZen } from '../state/zen';
import { h } from '../util/dom';
import { fileIcon, icon } from '../util/icons';
import { basename, dirname } from '../util/paths';
import { colorThemeMenu } from './colorThemes';
import { showChanges } from './diffView';
import { claimPalette, releasePalette } from './paletteSlot';
import { toggleQuickOpen } from './quickOpen';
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
    label: 'App font',
    tab: 'Appearance',
    keywords: 'typeface interface ui inter menus',
    value: () => s().editor.uiFont || 'Inter',
    options: async () => {
      const current = s().editor.uiFont;
      const fonts = (await api.getFonts()).fonts.filter((f) => !f.monospace);
      const pick = (family: string) => () => updateSettings((d) => (d.editor.uiFont = family));
      const show = (family: string) => () => previewSettings((d) => (d.editor.uiFont = family));
      return [
        { label: 'Inter (built in)', checked: current === '', apply: pick(''), preview: show('') },
        ...fonts.map((f) => ({ label: f.family, checked: f.family === current, apply: pick(f.family), preview: show(f.family) })),
      ];
    },
  },
  {
    kind: 'choice',
    label: 'Color theme',
    tab: 'Editor',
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
    label: 'Editor font size',
    tab: 'Editor',
    keywords: 'zoom text bigger smaller',
    unit: 'px',
    min: FONT_SIZE_MIN,
    max: FONT_SIZE_MAX,
    value: () => s().editor.fontSize,
    set: (n) => updateSettings((d) => (d.editor.fontSize = n)),
  },
  {
    kind: 'choice',
    label: 'Editor font',
    tab: 'Editor',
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
    kind: 'number',
    label: 'Terminal font size',
    tab: 'Terminal',
    keywords: 'zoom text bigger smaller shell',
    unit: 'px',
    min: FONT_SIZE_MIN,
    max: FONT_SIZE_MAX,
    value: () => s().terminal.fontSize,
    set: (n) => updateSettings((d) => (d.terminal.fontSize = n)),
  },
  {
    kind: 'choice',
    label: 'Terminal font',
    tab: 'Terminal',
    keywords: 'typeface family monospace shell',
    value: () => s().terminal.fontFamily || 'System monospace',
    options: async () => {
      const current = s().terminal.fontFamily;
      const fonts = (await api.getFonts()).fonts.filter((f) => f.monospace);
      const pick = (family: string) => () => updateSettings((d) => (d.terminal.fontFamily = family));
      const show = (family: string) => () => previewSettings((d) => (d.terminal.fontFamily = family));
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
    max: MEMORY_LIMIT_MAX_MB,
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
    max: OUTPUT_LIMIT_MAX_MB,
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

/** Things to do: run, new scratch files, the terminal, Files, Show Changes. */
function actionItems(): Item[] {
  const action = (label: string, keywords: string, run: () => void): Item => ({
    kind: 'action',
    label,
    tab: '',
    keywords,
    run,
  });
  const path = store.get().activePath;
  const items: Item[] = [];
  if (path)
    items.push(action(activeRun().running ? `Stop ${basename(path)}` : `Run ${basename(path)}`, 'run execute compile start', toggleRun));
  for (const lang of store.get().languages) {
    items.push(action(`New ${lang.name} file`, `scratch create ${lang.extensions.join(' ')}`, () => void newScratch(lang.id)));
  }
  items.push(
    action('Go to a file…', 'open find search quick', toggleQuickOpen),
    action('Show or hide the terminal', 'shell console', showOrHideTerminal),
    action('New terminal', 'shell tab', () => void newTab()),
    action('Show or hide Files', 'explorer tree sidebar', toggleExplorer),
    action(isZen() ? 'Leave Zen mode' : 'Zen mode', 'focus distraction free only code', toggleZen),
  );
  if (path && canShowChanges(path))
    items.push(action(`Show Changes of ${basename(path)}`, 'git diff compare commit', () => showChanges(path)));
  return items;
}

/** Files of the open folder, as items that open them (only while searching). */
function fileItems(files: string[]): Item[] {
  return files.map((p) => ({ kind: 'action', label: basename(p), tab: dirname(p), keywords: p, run: () => void openFile(p) }));
}

/** At most this many files are listed while searching. */
const MAX_FILES = 6;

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
/** Opens the command bar (or closes it). `settings`: only the settings, as Ctrl+Shift+P. */
export function toggleQuickSettings(only: 'all' | 'settings' = 'all'): void {
  if (open) {
    open();
    return;
  }
  if (store.get().modal !== null) return; // a dialog is open
  showPalette(only);
}

function showPalette(only: 'all' | 'settings'): void {
  // The folder's files, fetched once per opening; searching lists the best few.
  let files: string[] = [];
  if (only === 'all' && store.get().workspace) {
    api
      .listFiles()
      .then((list) => {
        files = list.files;
        if (open && step.kind === 'root' && input.value.trim()) render();
      })
      .catch(() => {});
  }
  const actions = only === 'all' ? actionItems() : [];
  const previousFocus = document.activeElement as HTMLElement | null;
  const input = h('input', {
    class: 'qs-input',
    attrs: {
      type: 'text',
      spellcheck: 'false',
      autocomplete: 'off',
      'aria-label': only === 'all' ? 'Search files, actions and settings' : 'Search settings',
      role: 'combobox',
      'aria-expanded': 'true',
      'aria-controls': 'qs-list',
    },
  });
  const crumb = h('span', { class: 'qs-crumb' });
  const list = h('div', { class: 'qs-list', attrs: { id: 'qs-list', role: 'listbox' } });
  const foot = h('div', { class: 'qs-foot' });
  const box = h('div', { class: 'qs', attrs: { role: 'dialog', 'aria-label': only === 'all' ? 'Command bar' : 'Settings' } }, [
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
  /** Counts choices opened: choices that load slowly show only if nothing happened since. */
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
            if (seq === loading && open) foot.textContent = `Couldn't load the choices: ${api.errorMessage(err)}`;
          });
        } else show(got);
      }
    }
  }

  function back(): void {
    loading++; // choices still loading aren't shown any more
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
      input.placeholder = only === 'all' ? 'Search files, actions and settings…' : 'Search settings (word wrap, theme, editor font…)';
      const groups: [string, Item[], number][] = [
        ['Files', q ? fileItems(files) : [], MAX_FILES],
        ['Actions', actions, q ? 6 : actions.length],
        ['Settings', ITEMS, ITEMS.length],
      ];
      let n = 0;
      for (const [title, items, limit] of groups) {
        const scored = items
          .map((item) => ({ item, m: match(item.label, `${item.keywords ?? ''} ${item.tab}`, q) }))
          .filter((x) => x.m.score >= 0)
          .sort((a, b) => b.m.score - a.m.score) // stable: list order within a score
          .slice(0, limit);
        if (scored.length === 0) continue;
        if (only === 'all') list.append(h('div', { class: 'qs-group', text: title }));
        for (const { item, m } of scored) {
          const r = row(
            `qs-${n++}`,
            [
              title === 'Files' ? fileIcon(effectiveLanguage(item.keywords ?? '')?.id) : null,
              h('span', { class: 'qs-label' }, highlighted(item.label, m.ranges)),
              h('span', { class: 'qs-tab', text: item.tab }),
              valueEl(item),
              item.kind === 'choice' ? icon('chevronRight', 12) : null,
            ],
            () => choose(item),
          );
          list.append(r.el);
          rows.push(r);
        }
      }
      foot.textContent = rows.length ? '↑ ↓ move · Enter: open or choose · Esc: close' : `Nothing matches “${q}”.`;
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

  input.addEventListener('input', () => {
    if (step.kind === 'root') loading++; // typed on: a choice still loading isn't wanted
    render();
  });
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
