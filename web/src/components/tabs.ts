// Tab bar: one tab per open file (unsaved dot, close button) and "+" to create a file in the root.
import * as api from '../api/client';
import { ErrorCode } from '../api/types';
import { runOf, store, type Tab } from '../state/appState';
import { effectiveLanguage } from '../state/languages';
import { activateTab, closeTab, isUnsaved } from '../state/tabs';
import { createFile, fileLocation } from '../state/workspace';
import { clearChildren, h, scrollIntoRow, wheelScrollsSideways } from '../util/dom';
import { fileIcon, icon } from '../util/icons';
import { basename, dirname, validateName } from '../util/paths';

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
  addBtn.append(icon('plus', 16));
  const input = h('input', {
    class: 'tab-name-input',
    attrs: { type: 'text', placeholder: 'name.ext', spellcheck: 'false', 'aria-label': 'New file name' },
  });
  const inputWrap = h('div', { class: 'tab-input-wrap' }, [input]);
  inputWrap.hidden = true;
  const bar = h('div', { class: 'tabbar' }, [list, inputWrap, addBtn]);
  parent.append(bar);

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
    clearChildren(list);
    const nameCounts = new Map<string, number>();
    for (const t of s.tabs) nameCounts.set(basename(t.path), (nameCounts.get(basename(t.path)) ?? 0) + 1);
    for (const tab of s.tabs) {
      list.append(renderTab(tab, tab.path === s.activePath, (nameCounts.get(basename(tab.path)) ?? 0) > 1));
    }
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
    closeBtn.append(icon('close', 12));
    const dir = dirname(tab.path);
    const running = runOf(tab.path).running;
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
        h('span', { class: 'tab-name', text: basename(tab.path) }),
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
    return el;
  }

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
  return fileLocation(path);
}
