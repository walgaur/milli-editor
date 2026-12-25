// Explorer panel: folder header actions, lazy file tree, inline create/rename, context menu, resize.
import * as api from '../api/client';
import { ErrorCode, type TreeEntry } from '../api/types';
import { absolutePath, showToast, store } from '../state/appState';
import { canShowChanges, GIT_LABELS, gitCode, gitFolderChanged, gitStore } from '../state/git';
import { effectiveLanguage } from '../state/languages';
import { onFilesDrawer, resizeLayout, setFilesDrawer } from '../state/layout';
import { openFile } from '../state/tabs';
import { newTab, terminalFolder, terminalStore } from '../state/terminal';
import {
  copyText,
  createFile,
  createFolder,
  deleteEntry,
  duplicateEntry,
  fileLocation,
  nameAndFolder,
  renameEntry,
  revealInFileManager,
  toggleDir,
} from '../state/workspace';
import { clearChildren, h } from '../util/dom';
import { fileIcon, folderIcon, icon } from '../util/icons';
import { marqueeName, marqueeOnHover } from '../util/marquee';
import { basename, dirname, isWithin, validateName } from '../util/paths';
import { clamp, makeResizable } from '../util/resize';
import { confirmDialog } from './confirmDialog';
import { showChanges } from './diffView';
import { type MenuEntry, showMenu } from './menu';
import { workspaceInfo } from './workspaceHeader';

const MIN_WIDTH = 160;
const MAX_WIDTH = 640;
const INDENT_PX = 12;

/** What the inline name input is doing, if anything. */
type InlineEdit = { kind: 'newFile' | 'newFolder'; dir: string } | { kind: 'rename'; path: string; type: TreeEntry['type'] };

export function mountExplorer(parent: HTMLElement): void {
  const info = workspaceInfo();
  const actionBtn = (name: 'newFile' | 'newFolder' | 'openFolder', label: string, onClick: () => void): HTMLButtonElement => {
    const b = h('button', { class: 'icon-btn', title: label, attrs: { 'aria-label': label }, on: { click: onClick } });
    b.append(icon(name, 16));
    return b;
  };
  const header = h('div', { class: 'explorer-header card-head' }, [
    h('span', { class: 'card-title', text: 'Files' }),
    h('div', { class: 'explorer-actions' }, [
      actionBtn('newFile', 'New File', () => startEdit({ kind: 'newFile', dir: targetDir() })),
      actionBtn('newFolder', 'New Folder', () => startEdit({ kind: 'newFolder', dir: targetDir() })),
      actionBtn('openFolder', 'Open Folder…', () => store.set({ modal: 'openFolder' })),
    ]),
  ]);
  const tree = h('div', { class: 'tree', attrs: { role: 'tree', tabindex: '-1' } });
  const panel = h('aside', { class: 'explorer card' }, [header, info, tree]);
  const handle = h('div', { class: 'resize-handle resize-x', attrs: { 'aria-hidden': 'true' } });
  parent.append(panel, handle);

  // Inline name input, reused across renders so focus and typed text survive re-renders.
  const input = h('input', { class: 'tree-input', attrs: { type: 'text', spellcheck: 'false' } });
  const inputError = h('div', { class: 'tree-input-error' });
  let edit: InlineEdit | null = null;
  let committing = false;
  let rendering = false;
  /** Directory selected by the last click (target of header "New File/Folder"). */
  let selectedDir = '';

  function targetDir(): string {
    return selectedDir;
  }

  // --- Layout ---------------------------------------------------------------------------------

  // Phone widths: Files as a drawer over the editor; a tap outside it (or its button) closes it.
  const closeOutside = (e: PointerEvent): void => {
    const t = e.target as Element | null;
    if (t?.closest('.explorer, .top-btn[aria-label="Files"], .context-menu')) return;
    setFilesDrawer(false);
  };
  onFilesDrawer((open) => {
    document.body.classList.toggle('files-drawer', open);
    document.removeEventListener('pointerdown', closeOutside, true);
    if (open) document.addEventListener('pointerdown', closeOutside, true);
  });
  store.select(
    (s) => s.layout.explorerVisible,
    (visible) => {
      panel.hidden = !visible;
      handle.hidden = !visible;
    },
  );
  store.select(
    (s) => s.layout.explorerWidth,
    (width) => panel.style.setProperty('--explorer-w', `${width}px`), // a variable: narrow widths override it
  );
  let startWidth = 0;
  makeResizable(handle, {
    axis: 'x',
    onStart: () => (startWidth = store.get().layout.explorerWidth),
    onDrag: (delta) => resizeLayout({ explorerWidth: clamp(startWidth + delta, MIN_WIDTH, MAX_WIDTH) }),
  });

  // --- Rendering ------------------------------------------------------------------------------

  store.select(
    (s) => s.workspace,
    () => {
      selectedDir = '';
      edit = null;
    },
  );
  /** The file rows on screen, and the one marked as the active file. */
  const fileRows = new Map<string, HTMLElement>();
  let marked: string | null = null;
  store.select(
    (s) => [s.tree, s.languages, s.overrides] as const,
    () => render(),
    (a, b) => a.every((v, i) => v === b[i]),
  );
  // Switching tabs only moves the highlight: no need to build the tree again.
  store.select(
    (s) => s.activePath,
    (path) => {
      if (marked !== null) fileRows.get(marked)?.classList.remove('active');
      if (path !== null) fileRows.get(path)?.classList.add('active');
      marked = path;
    },
  );
  // Changes since the last commit (git): coloured names, a letter, a dot on folders.
  gitStore.select(
    (g) => g,
    () => render(),
  );
  store.select(
    (s) => s.settings.editor.gitChanges,
    () => render(),
  );
  // The folder the terminal is in (when it's in the open folder) is marked.
  let terminalHere: string | null = null;
  terminalStore.select(
    () => terminalFolder(),
    (here) => {
      terminalHere = here;
      render();
    },
  );

  function render(): void {
    const hadFocus = document.activeElement === input;
    rendering = true;
    const { tree: state, workspace } = store.get();
    clearChildren(tree);
    fileRows.clear();
    marked = store.get().activePath;
    if (!workspace) {
      rendering = false;
      return;
    }
    if (edit && edit.kind !== 'rename' && edit.dir === '') tree.append(inputRow(0, edit.kind));
    const rootEntries = state.children[''];
    if (rootEntries) {
      for (const entry of rootEntries) appendEntry(entry, 0);
      if (rootEntries.length === 0 && !edit) {
        tree.append(h('div', { class: 'tree-empty', text: 'This folder is empty. Use New File to start.' }));
      }
    } else {
      tree.append(h('div', { class: 'tree-empty', text: 'Loading…' }));
    }
    if (hadFocus) input.focus();
    rendering = false;
  }

  function appendEntry(entry: TreeEntry, depth: number): void {
    const { tree: state, activePath } = store.get();
    const isDir = entry.type === 'dir';
    const expanded = isDir && state.expanded[entry.path] === true;
    const renaming = edit?.kind === 'rename' && edit.path === entry.path;

    // Git: a file's letter, or a dot on a folder with changes inside.
    const showGit = store.get().settings.editor.gitChanges && gitStore.get().repo;
    const gitFolderNew = isDir && showGit && gitCode(`${entry.path}/`) === 'U';
    const git = !showGit ? '' : isDir ? (gitFolderNew ? 'U' : gitFolderChanged(entry.path) ? 'dir' : '') : gitCode(entry.path);
    const chevron = h('span', { class: 'tree-chevron' });
    if (isDir) chevron.append(icon(expanded ? 'chevronDown' : 'chevronRight', 12));
    const langId = isDir ? undefined : effectiveLanguage(entry.path)?.id;

    const name = renaming ? null : marqueeName(entry.name, 'tree-name');
    const row = h(
      'div',
      {
        class: `tree-row${!isDir && entry.path === activePath ? ' active' : ''}${isDir && entry.path === terminalHere ? ' term-here' : ''}${git ? ` git git-${git}` : ''}`,
        title: git && !isDir ? `${nameAndFolder(entry.path)} · ${GIT_LABELS[git] ?? 'Changed'}` : nameAndFolder(entry.path),
        attrs: {
          role: 'treeitem',
          tabindex: '-1',
          ...(isDir ? { 'aria-expanded': String(expanded) } : {}),
        },
      },
      [
        chevron,
        isDir ? folderIcon() : fileIcon(langId),
        name ?? inputWithError(),
        ...(isDir && entry.path === terminalHere
          ? [h('span', { class: 'tree-term', title: 'The terminal is in this folder' }, [icon('terminal', 12)])]
          : []),
        ...(git
          ? [
              h('span', {
                class: 'git-badge',
                text: isDir ? '' : git,
                title: isDir
                  ? git === 'U'
                    ? 'New folder (not in git yet)'
                    : 'Has changes since the last commit'
                  : (GIT_LABELS[git] ?? ''),
              }),
            ]
          : []),
      ],
    );
    row.style.paddingLeft = `${8 + depth * INDENT_PX}px`;
    if (!isDir) fileRows.set(entry.path, row);

    if (!renaming) {
      if (name) marqueeOnHover(row, name);
      row.addEventListener('click', () => {
        if (isDir) {
          selectedDir = entry.path;
          toggleDir(entry.path).catch((err: unknown) => showToast(`Couldn't open folder: ${api.errorMessage(err)}`));
        } else {
          selectedDir = dirname(entry.path);
          void openFile(entry.path);
          setFilesDrawer(false);
        }
      });
      row.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        showMenu(entryMenu(entry), e.clientX, e.clientY);
      });
      row.addEventListener('keydown', (e) => {
        if (e.key === 'F2') startEdit({ kind: 'rename', path: entry.path, type: entry.type });
        else if (e.key === 'Delete') void confirmDelete(entry);
        else if (e.key === 'Enter') row.click();
      });
    }
    tree.append(row);

    if (expanded) {
      if (edit && edit.kind !== 'rename' && edit.dir === entry.path) tree.append(inputRow(depth + 1, edit.kind));
      const children = state.children[entry.path];
      if (children) for (const child of children) appendEntry(child, depth + 1);
      else tree.append(h('div', { class: 'tree-empty nested', text: 'Loading…' }));
    }
  }

  function inputWithError(): HTMLElement {
    return h('div', { class: 'tree-input-wrap' }, [input, inputError]);
  }

  function inputRow(depth: number, kind: 'newFile' | 'newFolder'): HTMLElement {
    const chevron = h('span', { class: 'tree-chevron' });
    const row = h('div', { class: 'tree-row editing' }, [
      chevron,
      kind === 'newFolder' ? folderIcon() : fileIcon(undefined),
      inputWithError(),
    ]);
    row.style.paddingLeft = `${8 + depth * INDENT_PX}px`;
    return row;
  }

  // --- Inline create / rename -----------------------------------------------------------------

  async function startEdit(next: InlineEdit): Promise<void> {
    if (!store.get().workspace) return;
    if (next.kind !== 'rename' && next.dir !== '') {
      try {
        await toggleDir(next.dir, true);
      } catch (err) {
        showToast(`Couldn't open folder: ${api.errorMessage(err)}`);
        return;
      }
    }
    edit = next;
    input.value = next.kind === 'rename' ? basename(next.path) : '';
    // Say where it will be created (the folder last clicked, or the top level).
    const where = next.kind === 'rename' ? '' : next.dir ? ` in ${next.dir}/` : '';
    input.placeholder = next.kind === 'newFolder' ? `folder name${where}` : next.kind === 'newFile' ? `name.ext${where}` : '';
    input.title = next.kind === 'rename' ? '' : `Creates it in ${fileLocation(next.dir)}`;
    setInputError(null);
    render();
    input.focus();
    if (next.kind === 'rename') {
      // Select the name without its extension, like most editors.
      const dot = input.value.lastIndexOf('.');
      input.setSelectionRange(0, next.type === 'file' && dot > 0 ? dot : input.value.length);
    }
  }

  function endEdit(): void {
    edit = null;
    setInputError(null);
    render();
  }

  function setInputError(message: string | null): void {
    inputError.textContent = message ?? '';
    inputError.hidden = message === null;
    input.classList.toggle('invalid', message !== null);
  }

  async function commitEdit(): Promise<void> {
    if (!edit || committing) return;
    const current = edit;
    const name = input.value.trim();
    if (name === '' || (current.kind === 'rename' && name === basename(current.path))) {
      endEdit();
      return;
    }
    const invalid = validateName(name);
    if (invalid) {
      setInputError(invalid);
      return;
    }
    committing = true;
    try {
      if (current.kind === 'newFile') await createFile(current.dir, name);
      else if (current.kind === 'newFolder') await createFolder(current.dir, name);
      else if (current.kind === 'rename') await renameEntry(current.path, name);
      committing = false;
      endEdit();
    } catch (err) {
      committing = false;
      setInputError(api.isApiError(err, ErrorCode.Exists) ? `"${name}" already exists here.` : api.errorMessage(err));
      input.focus();
    }
  }

  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') {
      e.preventDefault();
      void commitEdit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      endEdit();
    }
  });
  input.addEventListener('input', () => setInputError(null));
  input.addEventListener('blur', () => {
    if (rendering || committing || !edit) return;
    // Clicking away cancels (keeps the tree tidy); Enter commits.
    endEdit();
  });

  // --- Context menu and delete ----------------------------------------------------------------

  function entryMenu(entry: TreeEntry): MenuEntry[] {
    const where: MenuEntry[] = [
      { label: 'Copy Path', run: () => void copyText(absolutePath(entry.path) ?? entry.path, 'Path') },
      { label: 'Copy Relative Path', run: () => void copyText(entry.path, 'Relative path') },
      { label: 'Open in File Manager', run: () => void revealInFileManager(entry.path) },
      ...terminalEntry(entry.type === 'dir' ? entry.path : dirname(entry.path)),
    ];
    const common: MenuEntry[] = [
      { label: 'Duplicate', run: () => void duplicate(entry) },
      { label: 'Rename', run: () => void startEdit({ kind: 'rename', path: entry.path, type: entry.type }) },
      { label: 'Delete', danger: true, run: () => void confirmDelete(entry) },
    ];
    const changes: MenuEntry[] =
      entry.type !== 'dir' && canShowChanges(entry.path) ? [{ label: 'Show Changes', run: () => showChanges(entry.path) }, null] : [];
    if (entry.type !== 'dir') return [...changes, ...where, null, ...common];
    return [
      { label: 'New File', run: () => void startEdit({ kind: 'newFile', dir: entry.path }) },
      { label: 'New Folder', run: () => void startEdit({ kind: 'newFolder', dir: entry.path }) },
      null,
      ...where,
      null,
      ...common,
    ];
  }

  /** "Open in Terminal": a new terminal tab in that folder (when the terminal is on). */
  function terminalEntry(dir: string): MenuEntry[] {
    if (!store.get().settings.terminal.enabled) return [];
    return [{ label: 'Open in Terminal', run: () => void newTab(dir) }];
  }

  /** Copies it next to itself ("_copy"), opens a copied file, and offers to rename the copy. */
  async function duplicate(entry: TreeEntry): Promise<void> {
    let copy: string;
    try {
      copy = await duplicateEntry(entry.path);
    } catch (err) {
      showToast(`Couldn't duplicate ${entry.name}: ${api.errorMessage(err)}`);
      return;
    }
    if (entry.type === 'file') await openFile(copy);
    await startEdit({ kind: 'rename', path: copy, type: entry.type });
  }

  tree.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (!store.get().workspace) return;
    showMenu(
      [
        { label: 'New File', run: () => void startEdit({ kind: 'newFile', dir: '' }) },
        { label: 'New Folder', run: () => void startEdit({ kind: 'newFolder', dir: '' }) },
        ...terminalEntry(''),
      ],
      e.clientX,
      e.clientY,
    );
  });
  tree.addEventListener('click', (e) => {
    if (e.target === tree) selectedDir = '';
  });

  async function confirmDelete(entry: TreeEntry): Promise<void> {
    const isDir = entry.type === 'dir';
    const openTabs = store.get().tabs.filter((t) => isWithin(t.path, entry.path)).length;
    const choice = await confirmDialog({
      title: `Delete "${entry.name}"?`,
      message:
        (isDir
          ? 'This folder and everything in it will be permanently deleted from disk.'
          : 'This file will be permanently deleted from disk.') + (openTabs > 0 ? ' Open tabs for it will be closed.' : ''),
      buttons: [
        { label: 'Delete', value: 'delete', kind: 'danger' },
        { label: 'Cancel', value: 'cancel' },
      ],
      cancelValue: 'cancel',
    });
    if (choice !== 'delete') return;
    try {
      await deleteEntry(entry.path);
      if (isWithin(selectedDir, entry.path)) selectedDir = '';
    } catch (err) {
      showToast(`Couldn't delete "${entry.name}": ${api.errorMessage(err)}`);
    }
  }
}
