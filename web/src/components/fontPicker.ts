// Settings → Font: pick one of the fonts installed on this computer (listed by the server,
// which scans the OS font folders). Search narrows the list; names can't be typed in.
import * as api from '../api/client';
import type { Font } from '../api/types';
import { store } from '../state/appState';
import { updateSettings } from '../state/settings';
import { h } from '../util/dom';

const SAMPLE = 'int main() { return 0O1lI; }';

export interface FontPicker {
  element: HTMLElement;
  sync(): void;
}

export function fontPicker(): FontPicker {
  const search = h('input', {
    class: 'input font-search',
    attrs: { type: 'search', placeholder: 'Search installed fonts…', 'aria-label': 'Search installed fonts', spellcheck: 'false' },
  });
  const monoOnly = h('input', { attrs: { type: 'checkbox', checked: '' } });
  monoOnly.checked = true;
  const rescan = h('button', { class: 'btn btn-small', text: 'Rescan', title: 'Look for newly installed fonts' });
  const count = h('span', { class: 'font-count' });
  const list = h('div', { class: 'font-list', attrs: { role: 'listbox', 'aria-label': 'Editor font' } });
  const element = h('div', { class: 'font-picker' }, [
    h('div', { class: 'font-tools' }, [
      search,
      h('label', { class: 'font-mono-toggle' }, [monoOnly, h('span', { text: 'Monospace only' })]),
      rescan,
    ]),
    list,
    count,
  ]);

  let fonts: Font[] | null = null;
  let loading = false;
  let rows: { family: string; monospace: boolean; el: HTMLButtonElement }[] = [];

  async function load(refresh = false): Promise<void> {
    if (loading) return;
    loading = true;
    count.textContent = 'Looking for installed fonts…';
    try {
      fonts = (await api.getFonts(refresh)).fonts;
      build();
    } catch (err) {
      count.textContent = `Couldn't list fonts: ${api.errorMessage(err)}`;
    } finally {
      loading = false;
    }
  }

  function row(family: string, label: string, monospace: boolean): HTMLButtonElement {
    const preview = family ? `"${family.replace(/["\\]/g, '')}", monospace` : 'var(--font-mono)';
    const b = h('button', { class: 'font-option', attrs: { type: 'button', role: 'option' }, on: { click: () => pick(family) } }, [
      h('span', { class: 'font-name', text: label }),
      h('span', { class: 'font-sample', text: SAMPLE }),
    ]);
    b.style.fontFamily = preview;
    rows.push({ family, monospace, el: b });
    return b;
  }

  function build(): void {
    rows = [];
    list.replaceChildren();
    list.append(row('', 'System monospace (default)', true));
    const current = store.get().settings.editor.fontFamily;
    const known = new Set((fonts ?? []).map((f) => f.family.toLowerCase()));
    if (current && !known.has(current.toLowerCase())) list.append(row(current, `${current} (not installed)`, true));
    for (const f of fonts ?? []) list.append(row(f.family, f.family, f.monospace));
    filter();
    sync();
  }

  function filter(): void {
    const q = search.value.trim().toLowerCase();
    let shown = 0;
    for (const r of rows) {
      const visible = (r.family === '' || !monoOnly.checked || r.monospace) && (!q || r.family.toLowerCase().includes(q));
      r.el.hidden = !visible;
      if (visible && r.family) shown++;
    }
    const kind = monoOnly.checked ? 'monospace font' : 'font';
    count.textContent = fonts ? `${shown} ${kind}${shown === 1 ? '' : 's'}${search.value.trim() ? ' match' : ''}` : '';
  }

  function pick(family: string): void {
    updateSettings((d) => (d.editor.fontFamily = family));
  }

  function sync(): void {
    if (!fonts) {
      void load();
      return;
    }
    const current = store.get().settings.editor.fontFamily.toLowerCase();
    for (const r of rows) {
      const selected = r.family.toLowerCase() === current;
      r.el.classList.toggle('selected', selected);
      r.el.setAttribute('aria-selected', String(selected));
    }
  }

  search.addEventListener('input', filter);
  monoOnly.addEventListener('change', filter);
  rescan.addEventListener('click', () => void load(true));
  return { element, sync };
}
