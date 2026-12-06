// The open folder: its name in the top bar with a menu to switch folders, and in the Files
// card its path, or (with temporary files) a warning that they are deleted when milli stops
// and a button to save them to a folder.
import type { Workspace } from '../api/types';
import { showToast, store } from '../state/appState';
import { copyText, openFolder, revealInFileManager, shortPath, useTemporaryFiles } from '../state/workspace';
import { h } from '../util/dom';
import { icon } from '../util/icons';
import { absBasename } from '../util/paths';
import { closeContextMenu, contextMenuOpenFor, type MenuEntry, showContextMenu } from './contextMenu';

/** The folder's name, with the menu to switch folders (top bar). */
export function workspaceSwitcher(): HTMLButtonElement {
  const name = h('span', { class: 'ws-name' });
  const switcher = h(
    'button',
    { class: 'ws-switcher', attrs: { type: 'button', 'aria-haspopup': 'menu' }, on: { click: () => toggleMenu() } },
    [name, icon('chevronDown', 12)],
  );
  store.select(
    (s) => s.workspace,
    (ws) => {
      const temporary = !!ws?.temporary;
      switcher.classList.toggle('temporary', temporary);
      name.textContent = !ws ? 'No folder' : temporary ? 'Temporary files' : ws.name || ws.root;
      switcher.title = !ws
        ? ''
        : temporary
          ? 'Temporary files (deleted when milli stops). Click to open a folder.'
          : `Saving to ${ws.root}. Click to switch folders.`;
    },
  );

  /** A second click on the switcher closes its menu. */
  function toggleMenu(): void {
    if (contextMenuOpenFor(switcher)) closeContextMenu();
    else openMenu();
  }

  function openMenu(): void {
    const ws = store.get().workspace;
    if (!ws) return;
    const r = switcher.getBoundingClientRect();
    const entries: MenuEntry[] = [{ label: 'Open Folder…', action: () => store.set({ modal: 'openFolder' }) }];
    if (ws.temporary) entries.push({ label: 'Save to a Folder…', action: () => store.set({ modal: 'saveTemporary' }) });
    if (ws.recent.length > 0) {
      entries.push(null, { heading: 'Recent' });
      for (const folder of ws.recent) {
        entries.push({
          label: `${absBasename(folder, ws.sep)} — ${shortPath(folder, ws)}`,
          title: folder,
          action: () => void switchTo(folder),
        });
      }
    }
    entries.push(null);
    if (!ws.temporary) entries.push({ label: 'Copy Path', action: () => void copyRoot() });
    entries.push({ label: 'Open in File Manager', action: () => void revealInFileManager('') });
    if (!ws.temporary) entries.push({ label: 'Use Temporary Files', action: () => void runSafely(useTemporaryFiles) });
    showContextMenu(r.left, r.bottom + 4, entries, switcher);
  }

  return switcher;
}

/** Under the Files card's title: the folder's path, or the temporary-files warning. */
export function workspaceInfo(): HTMLElement {
  const path = h('button', {
    class: 'ws-path',
    attrs: { type: 'button' },
    on: { click: () => void copyRoot() },
  });
  const location = h('div', { class: 'ws-location' }, [path]);

  const saveBtn = h('button', {
    class: 'btn btn-small btn-primary ws-save',
    text: 'Save to a Folder…',
    on: { click: () => store.set({ modal: 'saveTemporary' }) },
  });
  const banner = h('div', { class: 'ws-temp', attrs: { role: 'note' } }, [
    h('div', { class: 'ws-temp-text' }, [
      icon('warning', 14),
      h('span', {}, [h('strong', { text: 'Not saved to a folder. ' }), 'These files are deleted when milli stops.']),
    ]),
    saveBtn,
  ]);
  const info = h('div', { class: 'ws-info' }, [location, banner]);

  store.select(
    (s) => s.workspace,
    (ws) => render(ws),
  );

  function render(ws: Workspace | null): void {
    const temporary = !!ws?.temporary;
    location.hidden = !ws || temporary;
    banner.hidden = !temporary;
    if (ws && !temporary) {
      path.textContent = shortPath(ws.root, ws);
      path.title = `${ws.root} (click to copy)`;
    }
  }

  async function copyRoot(): Promise<void> {
    const ws = store.get().workspace;
    if (ws) await copyText(ws.root, 'Folder path');
  }

  return info;
}

async function copyRoot(): Promise<void> {
  const ws = store.get().workspace;
  if (ws) await copyText(ws.root, 'Folder path');
}

async function switchTo(folder: string): Promise<void> {
  await runSafely(() => openFolder(folder));
}

async function runSafely(fn: () => Promise<unknown>): Promise<void> {
  try {
    await fn();
  } catch (err) {
    showToast(err instanceof Error ? err.message : String(err));
  }
}
