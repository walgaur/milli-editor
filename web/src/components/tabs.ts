// Tab bar: one tab per open file (unsaved dot, close button, a right-click menu) and "+" to
// create a file in the root.
import * as api from '../api/client';
import { ErrorCode } from '../api/types';
import { absolutePath, runOf, showToast, store, type Tab } from '../state/appState';
import { canShowChanges } from '../state/git';
import { effectiveLanguage } from '../state/languages';
import { activateTab, closeAllTabs, closeTab, closeTabs, isUnsaved } from '../state/tabs';
import { copyText, createFile, nameAndFolder, renameEntry, revealInFileManager } from '../state/workspace';
import { clearChildren, h, scrollIntoRow, wheelScrollsSideways } from '../util/dom';
import { fileIcon, icon } from '../util/icons';
import { marqueeName, marqueeOnHover } from '../util/marquee';
import { basename, dirname, validateName } from '../util/paths';
import { showChanges } from './diffView';
import { type MenuEntry, showMenu } from './menu';

export function mountTabs(parent: HTMLElement): void {
  // One row that scrolls sideways (thin scrollbar under it, a mouse wheel moves it) when
  // more files are open than fit; the open one is kept in view.
  const list = h('div', { class: 'tab-list', attrs: { role: 'tablist' } });
  wheelScrollsSideways(list);
  const addBtn = h('button', {
    class: 'icon-btn tab-add',
    title: 'New file',
    attrs: { 'aria-label': 'New file' },
    on: { click: () => startNewFile() },
  });
  addBtn.append(icon('plus'));
  const input = h('input', {
    class: 'tab-name-input',
    attrs: { type: 'text', placeholder: 'name.ext', spellcheck: 'false', 'aria-label': 'New file name' },
  });
  const inputWrap = h('div', { class: 'tab-input-wrap' }, [input]);
  inputWrap.hidden = true;
  const bar = h('div', { class: 'tabbar' }, [list, inputWrap, addBtn]);
  parent.append(bar);

  // Rename in place: the tab's name becomes a box (Enter renames, Esc or clicking away doesn't).
  let renaming: string | null = null;
  let rendering = false;
  let renameBusy = false;
  const renameInput = h('input', {
    class: 'tab-name-input tab-rename-input',
    attrs: { type: 'text', spellcheck: 'false', 'aria-label': 'New name' },
  });

  // Re-render when anything visible on a tab changes.
  store.select(
    (s) => {
      // Each tab's language (its icon) is in the key: an override or a rename changes it.
      const tabs = s.tabs
        .map((t) => `${t.path}|${t.status}|${isUnsaved(t)}|${s.runs[t.path]?.running ?? false}|${effectiveLanguage(t.path)?.id ?? ''}`)
        .join('\n');
      const ws = s.workspace ? `${s.workspace.root}|${s.workspace.temporary}` : '';
      return `${tabs}\u0000${s.activePath ?? ''}\u0000${ws}`;
    },
    () => render(),
  );

  function render(): void {
    const s = store.get();
    if (renaming !== null && !s.tabs.some((t) => t.path === renaming)) renaming = null; // its tab was closed
    rendering = true; // taking the rename box out of the page blurs it: that's no cancel
    clearChildren(list);
    const nameCounts = new Map<string, number>();
    for (const t of s.tabs) nameCounts.set(basename(t.path), (nameCounts.get(basename(t.path)) ?? 0) + 1);
    for (const tab of s.tabs) {
      list.append(renderTab(tab, tab.path === s.activePath, (nameCounts.get(basename(tab.path)) ?? 0) > 1));
    }
    rendering = false;
    if (renaming && renameInput.isConnected && document.activeElement !== renameInput) renameInput.focus();
    const active = list.querySelector<HTMLElement>('.tab.active');
    if (active) queueMicrotask(() => scrollIntoRow(list, active));
  }

  function renderTab(tab: Tab, active: boolean, showDir: boolean): HTMLElement {
    const closeBtn = h('button', {
      class: 'tab-close',
      title: 'Close',
      attrs: { 'aria-label': `Close ${basename(tab.path)}` },
      on: {
        click: (e) => {
          e.stopPropagation();
          void closeTab(tab.path);
        },
      },
    });
    closeBtn.append(icon('closeSmall', 11));
    const dir = dirname(tab.path);
    const running = runOf(tab.path).running;
    const name = tab.path === renaming ? null : marqueeName(basename(tab.path), 'tab-name');
    const el = h(
      'div',
      {
        class: `tab${active ? ' active' : ''}${isUnsaved(tab) ? ' unsaved' : ''}${running ? ' running' : ''}`,
        title: running ? `${tabTooltip(tab.path)}\nRunning` : tabTooltip(tab.path),
        attrs: { role: 'tab', 'aria-selected': String(active), tabindex: active ? '0' : '-1' },
      },
      [
        fileIcon(effectiveLanguage(tab.path)?.id),
        running ? h('span', { class: 'tab-running', attrs: { 'aria-label': 'Running' } }) : null,
        name ?? renameInput,
        showDir && dir ? h('span', { class: 'tab-dir', text: dir }) : null,
        h('span', { class: 'tab-dot', attrs: { 'aria-hidden': 'true' } }),
        closeBtn,
      ],
    );
    el.addEventListener('mousedown', (e) => {
      if (e.button === 1) e.preventDefault(); // no autoscroll on middle click
    });
    el.addEventListener('auxclick', (e) => {
      if (e.button === 1) void closeTab(tab.path);
    });
    el.addEventListener('click', () => activateTab(tab.path));
    if (name) marqueeOnHover(el, name);
    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      showMenu(tabMenu(tab.path), e.clientX, e.clientY);
    });
    return el;
  }

  /** A tab's right-click menu: closing tabs, then the file's own actions (as in Files). */
  function tabMenu(path: string): MenuEntry[] {
    const paths = store.get().tabs.map((t) => t.path);
    const others = paths.filter((p) => p !== path);
    const right = paths.slice(paths.indexOf(path) + 1);
    const status = store.get().tabs.find((t) => t.path === path)?.status;
    const canRename = status !== undefined && status !== 'loading' && status !== 'error';
    const changes: MenuEntry[] = canShowChanges(path) ? [{ label: 'Show Changes', run: () => showChanges(path) }] : [];
    return [
      { label: 'Close', run: () => void closeTab(path) },
      ...(others.length ? [{ label: 'Close Others', run: () => void closeTabs(others) }] : []),
      ...(right.length ? [{ label: 'Close to the Right', run: () => void closeTabs(right) }] : []),
      { label: 'Close All', run: () => void closeAllTabs() },
      null,
      ...changes,
      { label: 'Copy Path', run: () => void copyText(absolutePath(path) ?? path, 'Path') },
      { label: 'Copy Relative Path', run: () => void copyText(path, 'Relative path') },
      { label: 'Open in File Manager', run: () => void revealInFileManager(path) },
      ...(canRename ? [null, { label: 'Rename', run: () => startRename(path) }] : []),
    ];
  }

  function startRename(path: string): void {
    activateTab(path);
    renaming = path;
    renameInput.value = basename(path);
    setRenameError(null);
    render();
    renameInput.focus();
    // The name without its extension is selected, as in Files.
    const dot = renameInput.value.lastIndexOf('.');
    renameInput.setSelectionRange(0, dot > 0 ? dot : renameInput.value.length);
  }

  function endRename(): void {
    if (renaming === null) return;
    renaming = null;
    setRenameError(null);
    render();
  }

  function setRenameError(message: string | null): void {
    renameInput.classList.toggle('invalid', message !== null);
    renameInput.title = message ?? '';
    if (message) showToast(message);
  }

  async function commitRename(): Promise<void> {
    const path = renaming;
    if (path === null || renameBusy) return;
    const name = renameInput.value.trim();
    if (name === '' || name === basename(path)) {
      endRename();
      return;
    }
    const invalid = validateName(name);
    if (invalid) {
      setRenameError(invalid);
      return;
    }
    renameBusy = true;
    try {
      await renameEntry(path, name);
      renameBusy = false;
      endRename();
    } catch (err) {
      renameBusy = false;
      setRenameError(
        api.isApiError(err, ErrorCode.Exists) ? `"${name}" already exists here.` : `Couldn't rename: ${api.errorMessage(err)}`,
      );
      renameInput.focus();
    }
  }

  renameInput.addEventListener('keydown', (e) => {
    e.stopPropagation(); // typing a name runs no shortcuts
    if (e.key === 'Enter') {
      e.preventDefault();
      void commitRename();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      endRename();
    }
  });
  renameInput.addEventListener('input', () => {
    renameInput.classList.remove('invalid');
    renameInput.title = '';
  });
  renameInput.addEventListener('click', (e) => e.stopPropagation());
  renameInput.addEventListener('contextmenu', (e) => e.stopPropagation()); // the box's own menu (paste)
  renameInput.addEventListener('blur', () => {
    if (!rendering && !renameBusy) endRename();
  });

  // Inline "new file in root" prompt.
  let committing = false;

  function startNewFile(): void {
    if (!store.get().workspace) return;
    input.value = '';
    setError(null);
    inputWrap.hidden = false;
    addBtn.hidden = true;
    input.focus();
  }

  function endNewFile(): void {
    inputWrap.hidden = true;
    addBtn.hidden = false;
    setError(null);
  }

  function setError(message: string | null): void {
    input.classList.toggle('invalid', message !== null);
    input.title = message ?? '';
    inputWrap.dataset.error = message ?? '';
  }

  async function commit(): Promise<void> {
    if (committing) return;
    const name = input.value.trim();
    if (name === '') {
      endNewFile();
      return;
    }
    const invalid = validateName(name);
    if (invalid) {
      setError(invalid);
      return;
    }
    committing = true;
    try {
      await createFile('', name);
      endNewFile();
    } catch (err) {
      setError(api.isApiError(err, ErrorCode.Exists) ? `"${name}" already exists.` : `Couldn't create file: ${api.errorMessage(err)}`);
      input.focus();
    } finally {
      committing = false;
    }
  }

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void commit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      endNewFile();
    }
  });
  input.addEventListener('input', () => setError(null));
  input.addEventListener('blur', () => {
    // Clicking away cancels the prompt.
    if (!committing) endNewFile();
  });
}

/** Where the file is saved; temporary files say they are deleted when milli stops. */
function tabTooltip(path: string): string {
  if (store.get().workspace?.temporary) return `${path}\nTemporary file: deleted when milli stops. Save to a folder to keep it.`;
  return nameAndFolder(path);
}
