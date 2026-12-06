// Folder picker: a server-backed directory browser. Two uses: Open Folder (switch the
// workspace) and Save to a Folder (move the temporary files into a folder).
import * as api from '../api/client';
import type { BrowseResult } from '../api/types';
import { store } from '../state/appState';
import { openFolder, saveTemporaryTo } from '../state/workspace';
import { clearChildren, h, trapFocus } from '../util/dom';
import { folderIcon, icon } from '../util/icons';
import { validateName } from '../util/paths';

type PickerMode = 'open' | 'saveTemporary';

export function mountOpenFolderDialog(): void {
  let view: OpenFolderView | null = null;
  store.select(
    (s) => (s.modal === 'openFolder' ? 'open' : s.modal === 'saveTemporary' ? 'saveTemporary' : null),
    (mode: PickerMode | null) => {
      view?.destroy();
      view = mode ? new OpenFolderView(mode, () => store.set({ modal: null })) : null;
    },
  );
}

const TEXT: Record<PickerMode, { title: string; button: string; note: string }> = {
  open: { title: 'Open Folder', button: 'Open', note: 'milli saves your files in this folder. Open tabs will be closed.' },
  saveTemporary: {
    title: 'Save to a Folder',
    button: 'Move Files Here',
    note: 'Your temporary files move into this folder, and milli keeps saving there.',
  },
};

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
  private readonly releaseFocus: () => void;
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

  private readonly newFolderBtn: HTMLButtonElement;
  private readonly newFolderRow: HTMLElement;
  private readonly newFolderInput = h('input', {
    class: 'input new-folder-input',
    attrs: { type: 'text', spellcheck: 'false', placeholder: 'New folder name', 'aria-label': 'New folder name' },
  });

  constructor(
    private readonly mode: PickerMode,
    private readonly close: () => void,
  ) {
    const text = TEXT[mode];
    this.upBtn = h('button', { class: 'btn btn-small', title: 'Parent folder', on: { click: () => this.goUp() } }, [
      icon('up', 14),
      h('span', { text: 'Up' }),
    ]);
    const homeBtn = h('button', { class: 'btn btn-small', text: 'Home', on: { click: () => void this.browse('') } });
    this.openBtn = h('button', { class: 'btn btn-primary', text: text.button, on: { click: () => void this.select() } });
    this.newFolderBtn = h(
      'button',
      { class: 'btn btn-small', title: 'Create a folder here', on: { click: () => this.showNewFolder(true) } },
      [icon('newFolder', 14), h('span', { text: 'New Folder' })],
    );
    const createBtn = h('button', { class: 'btn btn-small btn-primary', text: 'Create', on: { click: () => void this.createFolder() } });
    const cancelNew = h('button', { class: 'btn btn-small', text: 'Cancel', on: { click: () => this.showNewFolder(false) } });
    this.newFolderRow = h('div', { class: 'new-folder-row' }, [folderIcon(), this.newFolderInput, createBtn, cancelNew]);
    this.newFolderRow.hidden = true;
    this.newFolderInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void this.createFolder();
      }
    });

    this.pathInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void this.browse(this.pathInput.value.trim());
      }
    });

    const modal = h('div', { class: 'modal folder-modal', attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': text.title } }, [
      h('div', { class: 'modal-header' }, [h('h2', { text: text.title }), this.closeButton()]),
      h('div', { class: 'modal-body' }, [
        h('div', { class: 'folder-toolbar' }, [this.upBtn, homeBtn, this.newFolderBtn, this.pathInput]),
        this.crumbs,
        this.newFolderRow,
        this.list,
        this.error,
      ]),
      h('div', { class: 'modal-footer' }, [
        h('span', { class: 'muted small', text: text.note }),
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
    this.releaseFocus = trapFocus(modal);
    this.pathInput.focus(); // typing goes to the dialog, not the editor behind it
    this.error.hidden = true;

    // Start in the open folder; from temporary files (in the OS temp dir), at home.
    const ws = store.get().workspace;
    void this.browse(ws && !ws.temporary ? ws.root : '');
  }

  private showNewFolder(show: boolean): void {
    this.newFolderRow.hidden = !show;
    this.newFolderBtn.disabled = show;
    if (show) {
      this.newFolderInput.value = '';
      this.newFolderInput.focus();
    }
  }

  /** Creates a folder in the current one and goes into it. */
  private async createFolder(): Promise<void> {
    if (!this.current) return;
    const name = this.newFolderInput.value.trim();
    const invalid = validateName(name);
    if (invalid) {
      this.showError(invalid);
      return;
    }
    try {
      const path = await api.makeFolder(this.current.path, name);
      this.showNewFolder(false);
      await this.browse(path);
    } catch (err) {
      this.showError(`Couldn't create the folder: ${api.errorMessage(err)}`);
    }
  }

  destroy(): void {
    document.removeEventListener('keydown', this.onKey, true);
    this.releaseFocus();
    const el = this.backdrop;
    el.classList.add('closing');
    setTimeout(() => el.remove(), 120);
  }

  private readonly onKey = (e: KeyboardEvent): void => {
    const stack = document.querySelectorAll('.modal-backdrop');
    if (e.key === 'Escape' && stack[stack.length - 1] === this.backdrop) {
      e.preventDefault();
      e.stopPropagation();
      if (!this.newFolderRow.hidden) this.showNewFolder(false);
      else this.close();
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
    // Temporary files go into a folder of their own, never straight into home or a drive root.
    const ws = store.get().workspace;
    const tooBroad = this.mode === 'saveTemporary' && (!result.parent || result.path === ws?.home);
    this.openBtn.disabled = tooBroad;
    this.openBtn.title = tooBroad ? 'Choose a folder inside this one, or create one with New Folder' : '';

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
    if (!this.current || this.busy || this.openBtn.disabled) return;
    this.busy = true;
    this.openBtn.disabled = true;
    this.showError(null);
    try {
      const done = this.mode === 'open' ? await openFolder(this.current.path) : await saveTemporaryTo(this.current.path);
      if (done) this.close();
    } catch (err) {
      const what = this.mode === 'open' ? "Couldn't open folder" : "Couldn't move the files";
      this.showError(`${what}: ${api.errorMessage(err)}`);
    } finally {
      this.busy = false;
      this.render();
    }
  }

  private showError(message: string | null): void {
    this.error.textContent = message ?? '';
    this.error.hidden = message === null;
  }
}
