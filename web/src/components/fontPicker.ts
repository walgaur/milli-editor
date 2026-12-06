// Settings → Font: pick one of the fonts installed on this computer (listed by the server,
// which scans the OS font folders). A combobox: it shows the current font; typing lists the
// matches, ↓ or the chevron lists them all. Names can't be typed in freely.
import * as api from '../api/client';
import type { Font } from '../api/types';
import { cleanFamily } from '../engines/engine';
import { store } from '../state/appState';
import { installedFonts } from '../state/fonts';
import { cancelPreview, previewSettings, updateSettings } from '../state/settings';
import { h } from '../util/dom';
import { icon } from '../util/icons';

const SAMPLE = 'int main() { return 0O1lI; }';
const DEFAULT_LABEL = 'System monospace (default)';

export interface FontPicker {
  element: HTMLElement;
  sync(): void;
  /** True while Escape belongs to the picker (closes its list) rather than the dialog. */
  handlesEscape(): boolean;
}

interface Option {
  family: string; // '' = system monospace
  label: string;
}

let nextId = 0;

export function fontPicker(): FontPicker {
  const listId = `font-list-${++nextId}`;
  const field = h('input', {
    class: 'input font-field',
    attrs: {
      type: 'text',
      role: 'combobox',
      'aria-label': 'Editor font',
      'aria-autocomplete': 'list',
      'aria-expanded': 'false',
      'aria-controls': listId,
      autocomplete: 'off',
      spellcheck: 'false',
    },
  });
  const toggle = h(
    'button',
    {
      class: 'font-toggle',
      title: 'Show all fonts',
      attrs: { type: 'button', tabindex: '-1', 'aria-label': 'Show all fonts' },
    },
    [icon('chevronDown', 12)],
  );
  const menu = h('div', { class: 'popover font-menu', attrs: { id: listId, role: 'listbox', 'aria-label': 'Installed fonts' } });
  menu.hidden = true;
  const combo = h('div', { class: 'font-combo' }, [field, toggle]);

  const monoOnly = h('input', { attrs: { type: 'checkbox', checked: '' } });
  monoOnly.checked = true;
  const rescan = h('button', { class: 'btn btn-small', text: 'Rescan', title: 'Look for newly installed fonts' });
  const hint = h('span', { class: 'font-count' });
  const element = h('div', { class: 'font-picker' }, [
    h('div', { class: 'font-tools' }, [
      combo,
      h('label', { class: 'font-mono-toggle' }, [monoOnly, h('span', { text: 'Monospace only' })]),
      rescan,
      menu, // spans the whole row, so names and samples fit
    ]),
    hint,
  ]);

  let fonts: Font[] | null = null;
  let loading = false;
  let searching = false; // the field holds a query instead of the current font's name
  let shown: Option[] = [];
  let active = -1;

  async function load(refresh = false): Promise<void> {
    if (loading) return;
    loading = true;
    hint.textContent = 'Looking for installed fonts…';
    try {
      fonts = await installedFonts(refresh);
      if (!menu.hidden) render();
      updateHint();
    } catch (err) {
      hint.textContent = `Couldn't list fonts: ${api.errorMessage(err)}`;
    } finally {
      loading = false;
    }
  }

  function current(): string {
    return store.get().settings.editor.fontFamily;
  }

  function cssFamily(family: string): string {
    return family ? `"${cleanFamily(family)}", var(--font-mono)` : 'var(--font-mono)';
  }

  function available(): Font[] {
    return (fonts ?? []).filter((f) => !monoOnly.checked || f.monospace);
  }

  /** Fonts matching the query, best first: name starts with it, a word starts with it, contains it. */
  function matches(query: string): Option[] {
    const q = query.trim().toLowerCase();
    const options: Option[] = [];
    const cur = current();
    const known = new Set((fonts ?? []).map((f) => f.family.toLowerCase()));
    if (!q || 'system monospace default'.includes(q)) options.push({ family: '', label: DEFAULT_LABEL });
    if (cur && !known.has(cur.toLowerCase()) && (!q || cur.toLowerCase().includes(q))) {
      options.push({ family: cur, label: `${cur} (not installed)` });
    }
    const rank = (name: string): number => {
      const n = name.toLowerCase();
      if (n.startsWith(q)) return 0;
      if (n.split(/[\s_-]+/).some((w) => w.startsWith(q))) return 1;
      return n.includes(q) ? 2 : -1;
    };
    const fontsFound = available()
      .map((f) => ({ f, r: q ? rank(f.family) : 0 }))
      .filter((x) => x.r >= 0)
      .sort((a, b) => a.r - b.r); // stable: alphabetical within a rank
    for (const { f } of fontsFound) options.push({ family: f.family, label: f.family });
    return options;
  }

  function highlighted(label: string, query: string): (string | HTMLElement)[] {
    const q = query.trim();
    const i = q ? label.toLowerCase().indexOf(q.toLowerCase()) : -1;
    if (i < 0) return [label];
    return [label.slice(0, i), h('mark', { text: label.slice(i, i + q.length) }), label.slice(i + q.length)];
  }

  function render(): void {
    const query = searching ? field.value : '';
    shown = matches(query);
    const cur = current().toLowerCase();
    menu.replaceChildren();
    if (!fonts && loading) {
      menu.append(h('div', { class: 'font-empty', text: 'Looking for installed fonts…' }));
    } else if (shown.length === 0) {
      menu.append(
        h('div', { class: 'font-empty' }, [
          `No ${monoOnly.checked ? 'monospace ' : ''}fonts match “${query.trim()}”.`,
          monoOnly.checked ? ' Try turning off Monospace only.' : '',
        ]),
      );
    }
    shown.forEach((o, i) => {
      const selected = o.family.toLowerCase() === cur;
      const row = h(
        'div',
        {
          class: 'font-option',
          attrs: { id: `${listId}-${i}`, role: 'option', 'aria-selected': String(selected) },
          on: {
            mousedown: (e) => e.preventDefault(), // keep focus in the field
            click: () => pick(o.family),
            mousemove: () => setActive(i, false),
          },
        },
        [h('span', { class: 'font-name' }, highlighted(o.label, query)), h('span', { class: 'font-sample', text: SAMPLE })],
      );
      row.classList.toggle('selected', selected);
      row.style.fontFamily = cssFamily(o.family);
      menu.append(row);
    });
    if (active >= shown.length) active = shown.length - 1;
    setActive(active, true);
    updateHint();
  }

  /** The font being shown live (moving through the list), or null. */
  let previewed: string | null = null;

  function setActive(i: number, scroll: boolean): void {
    active = i;
    const rows = menu.querySelectorAll<HTMLElement>('.font-option');
    rows.forEach((r, j) => r.classList.toggle('active', j === i));
    if (i >= 0 && rows[i]) {
      field.setAttribute('aria-activedescendant', rows[i].id);
      if (scroll) rows[i].scrollIntoView({ block: 'nearest' });
      // Show the highlighted font in the editor (only when it changes: previews redraw this list).
      const family = shown[i]?.family;
      if (family !== undefined && !menu.hidden && family !== previewed) {
        previewed = family;
        previewSettings((d) => (d.editor.fontFamily = family));
      }
    } else {
      field.removeAttribute('aria-activedescendant');
    }
  }

  function open(): void {
    if (!fonts) void load();
    menu.hidden = false;
    combo.classList.add('open');
    field.setAttribute('aria-expanded', 'true');
    toggle.title = 'Hide the list';
    render();
  }

  function close(): void {
    menu.hidden = true; // first: the revert below redraws, and an open list would preview again
    // Closed without picking: the saved font comes back (picking saved it already).
    if (previewed !== null) {
      previewed = null;
      cancelPreview();
    }
    combo.classList.remove('open');
    field.setAttribute('aria-expanded', 'false');
    field.removeAttribute('aria-activedescendant');
    toggle.title = 'Show all fonts';
    active = -1;
    updateHint();
  }

  function currentLabel(): string {
    const cur = current();
    const known = !fonts || fonts.some((f) => f.family.toLowerCase() === cur.toLowerCase());
    return !cur ? DEFAULT_LABEL : known ? cur : `${cur} (not installed)`;
  }

  /** Back to showing the current font (not a query). */
  function showCurrent(): void {
    searching = false;
    const cur = current();
    field.value = currentLabel();
    field.style.fontFamily = cssFamily(cur);
    field.placeholder = '';
    combo.classList.remove('searching');
    updateHint();
  }

  function startSearch(clear: boolean): void {
    if (searching) return;
    searching = true;
    field.placeholder = currentLabel();
    if (clear) field.value = '';
    field.style.fontFamily = '';
    combo.classList.add('searching');
    updateHint();
  }

  function pick(family: string): void {
    previewed = null; // saving ends the preview
    updateSettings((d) => (d.editor.fontFamily = family));
    close();
    showCurrent();
    field.select();
  }

  function updateHint(): void {
    if (!fonts) return;
    const total = available().length;
    const kind = `${monoOnly.checked ? 'monospace ' : ''}font${total === 1 ? '' : 's'}`;
    if (searching && field.value.trim()) {
      const n = shown.filter((o) => o.family && o.label === o.family).length;
      hint.textContent = `${n} of ${total} ${kind} match.`;
    } else if (searching && menu.hidden) {
      hint.textContent = `Type to search ${total} installed ${kind}, or press ↓ to see them all.`;
    } else {
      hint.textContent = `${total} ${kind} installed.`;
    }
  }

  field.addEventListener('focus', () => startSearch(true));
  field.addEventListener('input', () => {
    startSearch(false);
    active = field.value.trim() ? 0 : -1;
    if (field.value.trim()) open();
    else close();
  });
  field.addEventListener('keydown', (e) => {
    switch (e.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        e.preventDefault();
        if (menu.hidden) {
          open();
          if (active < 0) setActive(e.key === 'ArrowDown' ? 0 : shown.length - 1, true);
          return;
        }
        const n = shown.length;
        if (n) setActive(e.key === 'ArrowDown' ? (active + 1) % n : (active - 1 + n) % n, true);
        return;
      }
      case 'Enter':
        if (!menu.hidden && shown[active]) {
          e.preventDefault();
          pick(shown[active].family);
        }
        return;
      case 'Escape':
        if (!menu.hidden) {
          e.preventDefault();
          close();
        } else if (searching && field.value) {
          e.preventDefault();
          field.value = '';
          updateHint();
        }
        return;
    }
  });
  combo.addEventListener('focusout', (e) => {
    if (combo.contains(e.relatedTarget as Node | null) || menu.contains(e.relatedTarget as Node | null)) return;
    close();
    showCurrent();
  });
  toggle.addEventListener('mousedown', (e) => e.preventDefault());
  toggle.addEventListener('click', () => {
    if (!menu.hidden) {
      close();
      return;
    }
    if (document.activeElement !== field) field.focus();
    open();
  });
  monoOnly.addEventListener('change', () => {
    if (!menu.hidden) render();
    updateHint();
  });
  rescan.addEventListener('click', () => void load(true));

  function sync(): void {
    if (!fonts) void load();
    if (!searching) showCurrent();
    else if (!menu.hidden) markSelected();
  }

  /**
   * Keeps the selected mark right without building the list again: sync runs on every store
   * change, and each preview step is one (a few hundred rows, each in its own font).
   */
  function markSelected(): void {
    const cur = current().toLowerCase();
    menu.querySelectorAll<HTMLElement>('.font-option').forEach((row, i) => {
      const selected = shown[i]?.family.toLowerCase() === cur;
      row.classList.toggle('selected', selected);
      row.setAttribute('aria-selected', String(selected));
    });
  }

  function handlesEscape(): boolean {
    return document.activeElement === field && (!menu.hidden || (searching && field.value !== ''));
  }

  showCurrent();
  return { element, sync, handlesEscape };
}
