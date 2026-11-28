// Open Folder dialog: a server-backed, read-only directory browser.
import * as api from '../api/client';
import type { BrowseResult } from '../api/types';
import { store } from '../state/appState';
import { openFolder } from '../state/workspace';
import { clearChildren, h } from '../util/dom';
import { folderIcon, icon } from '../util/icons';

export function mountOpenFolderDialog(): void {
  let view: OpenFolderView | null = null;
  store.select(
    (s) => s.modal === 'openFolder',
    (open) => {
      if (open && !view) view = new OpenFolderView(() => store.set({ modal: null }));
      if (!open && view) {
        view.destroy();
        view = null;
      }
    },
  );
}

interface Crumb {
  label: string;
  path: string;
}

/** Splits an absolute path into clickable breadcrumbs ("/" roots and "C:\" drives both work). */
function breadcrumbs(path: string, sep: string): Crumb[] {
  const crumbs: Crumb[] = [];
  const parts = path.split(sep);
  let acc = '';
  parts.forEach((part, i) => {
    if (i === 0) {
      acc = part === '' ? sep : part + sep; // "/" on Unix, "C:\" on Windows
      crumbs.push({ label: part === '' ? sep : part, path: acc });
      return;
    }
    if (part === '') return;
    acc = acc.endsWith(sep) ? acc + part : acc + sep + part;
    crumbs.push({ label: part, path: acc });
  });
  return crumbs;
}

class OpenFolderView {
  private readonly backdrop: HTMLElement;
  private readonly crumbs = h('nav', { class: 'breadcrumbs', attrs: { 'aria-label': 'Path' } });
  private readonly list = h('div', { class: 'dir-list', attrs: { role: 'listbox' } });
  private readonly pathInput = h('input', {
    class: 'input path-input',
    attrs: { type: 'text', spellcheck: 'false', 'aria-label': 'Folder path' },
  });
  private readonly error = h('div', { class: 'dialog-error' });
  private readonly upBtn: HTMLButtonElement;
  private readonly openBtn: HTMLButtonElement;
  private current: BrowseResult | null = null;
  private busy = false;
  private requestSeq = 0;

  constructor(private readonly close: () => void) {
    this.upBtn = h('button', { class: 'btn btn-small', title: 'Parent folder', on: { click: () => this.goUp() } }, [
      icon('up', 14),
      h('span', { text: 'Up' }),
    ]);
    const homeBtn = h('button', { class: 'btn btn-small', text: 'Home', on: { click: () => void this.browse('') } });
    this.openBtn = h('button', { class: 'btn btn-primary', text: 'Open', on: { click: () => void this.select() } });

    this.pathInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void this.browse(this.pathInput.value.trim());
      }
    });

    const modal = h('div', { class: 'modal folder-modal', attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Open Folder' } }, [
      h('div', { class: 'modal-header' }, [h('h2', { text: 'Open Folder' }), this.closeButton()]),
      h('div', { class: 'modal-body' }, [
        h('div', { class: 'folder-toolbar' }, [this.upBtn, homeBtn, this.pathInput]),
        this.crumbs,
        this.list,
        this.error,
      ]),
      h('div', { class: 'modal-footer' }, [
        h('span', { class: 'muted small', text: 'Open tabs will be closed.' }),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn', text: 'Cancel', on: { click: close } }),
        this.openBtn,
      ]),
    ]);
    this.backdrop = h('div', { class: 'modal-backdrop' }, [modal]);
    this.backdrop.addEventListener('mousedown', (e) => {
      if (e.target === this.backdrop) close();
    });
    document.addEventListener('keydown', this.onKey, true);
    document.body.append(this.backdrop);
    this.error.hidden = true;

    void this.browse(store.get().workspace?.root ?? '');
  }

  destroy(): void {
    document.removeEventListener('keydown', this.onKey, true);
    const el = this.backdrop;
    el.classList.add('closing');
    setTimeout(() => el.remove(), 120);
  }

  private readonly onKey = (e: KeyboardEvent): void => {
    const stack = document.querySelectorAll('.modal-backdrop');
    if (e.key === 'Escape' && stack[stack.length - 1] === this.backdrop) {
      e.preventDefault();
      e.stopPropagation();
      this.close();
    }
  };

  private closeButton(): HTMLButtonElement {
    const b = h('button', { class: 'icon-btn', title: 'Close', attrs: { 'aria-label': 'Close' }, on: { click: this.close } });
    b.append(icon('close', 14));
    return b;
  }

  private sep(): string {
    return store.get().workspace?.sep ?? '/';
  }

  private async browse(path: string): Promise<void> {
    const seq = ++this.requestSeq;
    this.showError(null);
    try {
      const result = await api.browse(path);
      if (seq !== this.requestSeq) return;
      this.current = result;
      this.render();
    } catch (err) {
      if (seq !== this.requestSeq) return;
      this.showError(api.errorMessage(err));
      if (this.current) this.pathInput.value = this.current.path;
    }
  }

  private goUp(): void {
    if (this.current?.parent) void this.browse(this.current.parent);
  }

  private render(): void {
    const result = this.current;
    if (!result) return;
    this.pathInput.value = result.path;
    this.upBtn.disabled = !result.parent;

    clearChildren(this.crumbs);
    const crumbs = breadcrumbs(result.path, this.sep());
    crumbs.forEach((c, i) => {
      if (i > 0) this.crumbs.append(h('span', { class: 'crumb-sep', text: '›' }));
      this.crumbs.append(
        h('button', {
          class: `crumb${i === crumbs.length - 1 ? ' current' : ''}`,
          text: c.label,
          on: { click: () => void this.browse(c.path) },
        }),
      );
    });

    clearChildren(this.list);
    if (result.entries.length === 0) {
      this.list.append(h('div', { class: 'dir-empty muted', text: 'No subfolders' }));
    }
    for (const entry of result.entries) {
      this.list.append(
        h(
          'button',
          {
            class: 'dir-item',
            title: entry.path,
            attrs: { role: 'option' },
            on: { click: () => void this.browse(entry.path) },
          },
          [folderIcon(), h('span', { text: entry.name })],
        ),
      );
    }
    this.list.scrollTop = 0;
  }

  private async select(): Promise<void> {
    if (!this.current || this.busy) return;
    this.busy = true;
    this.openBtn.disabled = true;
    this.showError(null);
    try {
      const opened = await openFolder(this.current.path);
      if (opened) this.close();
    } catch (err) {
      this.showError(`Couldn't open folder: ${api.errorMessage(err)}`);
    } finally {
      this.busy = false;
      this.openBtn.disabled = false;
    }
  }

  private showError(message: string | null): void {
    this.error.textContent = message ?? '';
    this.error.hidden = message === null;
  }
}
