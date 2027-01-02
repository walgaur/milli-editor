// The command bar (Ctrl+K): one search for files, actions and settings. Type to filter;
// Enter opens a file, runs an action, toggles a switch, or opens a setting's values (theme,
// engine, tab size, …) to pick one; a number (font size, limits) is typed in. Escape goes
// back a step, then closes. Moving through the values of light/dark, color theme or font
// shows each one live; leaving without choosing puts the saved one back. Ctrl+Shift+P opens
// it at the settings only.
import * as api from '../../api/client';
import { showToast, store } from '../../state/appState';
import { bindingFor, formatCombo } from '../../state/keybindings';
import { effectiveLanguage } from '../../state/languages';
import { cancelPreview } from '../../state/settings';
import { h } from '../../util/dom';
import { highlighted } from '../../util/highlight';
import { fileIcon, icon } from '../../util/icons';
import { leave } from '../../util/motion';
import { claimPalette, releasePalette } from '../paletteSlot';
import { findFiles, refreshFileList } from '../quickOpen';
import { actionItems, fileItem, ITEMS, type Item, MAX_FILES, type Option, timerItem } from './items';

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

// ---------------------------------------------------------------- the palette

interface Row {
  el: HTMLElement;
  /** What it stands for, in the first step. */
  item?: Item;
  run: () => void;
  preview?: () => void;
}

let open: (() => void) | null = null; // closes the open palette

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
  // The folder's files: Go to file's list (kept, and refreshed now), searched its way.
  if (only === 'all' && store.get().workspace) {
    refreshFileList()
      .then(() => {
        if (!open || step.kind !== 'root' || !input.value.trim()) return;
        // Files found now come first: what was highlighted stays so, or Enter would open one of them.
        const was = rows[active]?.item;
        render();
        const at = was
          ? rows.findIndex((r) => r.item?.label === was.label && r.item.tab === was.tab && r.item.keywords === was.keywords)
          : -1;
        if (at > 0) setActive(at);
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
    h('div', { class: 'qs-field' }, [icon('search'), crumb, input]),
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
    leave(layer, 70);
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

  /** Its shortcut, so it's learnt where it's looked for. */
  function shortcutEl({ action }: Item): HTMLElement | null {
    const combo = action ? formatCombo(bindingFor(action)) : '';
    return combo ? h('kbd', { text: combo }) : null;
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
      const typed = only === 'all' ? timerItem(q) : null;
      const groups: [string, Item[], number][] = [
        ['Timer', typed ? [typed] : [], 1],
        ['Files', [], MAX_FILES],
        ['Actions', actions, q ? 6 : actions.length],
        ['Settings', ITEMS, ITEMS.length],
      ];
      let n = 0;
      for (const [title, items, limit] of groups) {
        // Files are found as Go to file finds them; the rest by their labels and keywords.
        const scored =
          title === 'Files'
            ? findFiles(q, limit).map((f) => ({ item: fileItem(f.path), m: { score: f.score, ranges: f.ranges } }))
            : items
                .map((item) => ({ item, m: match(item.label, `${item.keywords ?? ''} ${item.tab}`, q) }))
                .filter((x) => x.m.score >= 0 && (x.item.when?.() ?? true) && (q !== '' || !(x.item.kind === 'action' && x.item.quiet)))
                .sort((a, b) => b.m.score - a.m.score) // stable: list order within a score
                .slice(0, limit);
        if (scored.length === 0) continue;
        if (only === 'all') list.append(h('div', { class: 'qs-group', text: title }));
        for (const { item, m } of scored) {
          const r = row(
            `qs-${n++}`,
            [
              title === 'Files'
                ? fileIcon(effectiveLanguage(item.keywords ?? '')?.id)
                : item.kind === 'action' && item.icon
                  ? icon(item.icon)
                  : null,
              h('span', { class: 'qs-label' }, highlighted(item.label, m.ranges)),
              h('span', { class: 'qs-tab', text: item.tab }),
              valueEl(item),
              shortcutEl(item),
              item.kind === 'choice' ? icon('chevronRight', 11) : null,
            ],
            () => choose(item),
          );
          r.item = item;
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
              h('span', { class: 'qs-check' }, o.checked ? [icon('check', 13)] : []),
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
      const range = `${item.min}–${item.max}`;
      const n = Number(input.value);
      const valid = input.value.trim() !== '' && Number.isInteger(n) && n >= item.min && n <= item.max;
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
          if (!Number.isInteger(n) || n < item.min || n > item.max) return;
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
      case 'Tab': // closes it (a preview ends), rather than leaving it open with the focus behind it
        e.preventDefault();
        close();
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
