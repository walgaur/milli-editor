// Files: the folder's tree, loaded as it's opened, with naming in place and a menu of its own.
//
// The tree is a virtual list: the rows it would show are worked out as data (items), and only
// the ones on screen (and a few around) are drawn, so a folder with 50,000 files scrolls as
// smoothly as one with 5. Every row is the same height.
import * as api from '../api/client';
import { ErrorCode, type TreeEntry } from '../api/types';
import { absolutePath, showToast, store } from '../state/appState';
import { openFile } from '../state/codeFiles';
import { canShowChanges, GIT_LABELS, gitCode, gitFolderChanged, gitStore } from '../state/git';
import { effectiveLanguage } from '../state/languages';
import { setFilesDrawer } from '../state/layout';
import { newTerminal, terminalFolder } from '../state/terminal';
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
import { animate, moves } from '../util/motion';
import { basename, dirname, isWithin, validateName } from '../util/paths';
import { showChanges } from './changes';
import { confirmDialog } from './confirmDialog';
import { type MenuEntry, showMenu } from './menu';
import type { PartView } from './part';
import { workspaceInfo } from './workspaceHeader';

const INDENT_PX = 12;
/** Rows drawn above and below the ones on screen, so a quick scroll doesn't show blanks. */
const OVERSCAN = 12;

/** A row of the tree, before it's drawn. */
type Item =
  | { kind: 'entry'; entry: TreeEntry; depth: number; open: boolean }
  | { kind: 'input'; depth: number; type: 'newFile' | 'newFolder' }
  | { kind: 'loading'; depth: number };

/** How long the rows take to make room. */
const ROW_MS = 150;

/** Where each entry is in the list, and whether it's an open folder. */
const placesOf = (items: readonly Item[]): Map<string, { at: number; open: boolean }> =>
  new Map(items.flatMap((it, at) => (it.kind === 'entry' ? [[it.entry.path, { at, open: it.open }]] : [])));

/** What the inline name input is doing, if anything. */
type InlineEdit = { kind: 'newFile' | 'newFolder'; dir: string } | { kind: 'rename'; path: string; type: TreeEntry['type'] };

export function createFiles(): PartView {
  const info = workspaceInfo();
  const actionBtn = (name: 'newFile' | 'newFolder' | 'openFolder', label: string, onClick: () => void): HTMLButtonElement => {
    const b = h('button', { class: 'icon-btn', title: label, attrs: { 'aria-label': label }, on: { click: onClick } });
    b.append(icon(name));
    return b;
  };
  const buttons = h('div', { class: 'part-buttons' }, [
    actionBtn('newFile', 'New File', () => startEdit({ kind: 'newFile', dir: targetDir() })),
    actionBtn('newFolder', 'New Folder', () => startEdit({ kind: 'newFolder', dir: targetDir() })),
    actionBtn('openFolder', 'Open Folder…', () => store.set({ modal: 'openFolder' })),
  ]);
  const tree = h('div', { class: 'tree', attrs: { role: 'tree', tabindex: '-1', 'aria-label': 'Files' } });
  // The list's full height (so the scrollbar is right), and the rows drawn, moved to where
  // they belong in it.
  const listBody = h('div', { class: 'tree-body' });
  const listWindow = h('div', { class: 'tree-window' });
  listBody.append(listWindow);
  const el = h('div', { class: 'files' }, [info, tree]);

  // Inline name input, reused across renders so focus and typed text survive re-renders.
  const input = h('input', { class: 'tree-input', attrs: { type: 'text', spellcheck: 'false' } });
  const inputError = h('div', { class: 'tree-input-error' });
  let edit: InlineEdit | null = null;
  let committing = false;
  let rendering = false;
  /** Directory selected by the last click (target of header "New File/Folder"). */
  let selectedDir = '';

  /** The rows the tree shows (all of them, on screen or not), and how tall one is. */
  let items: Item[] = [];
  let rowHeight = 28;
  /** The row last focused (a click), focused again when it's drawn again. */
  let focusedPath: string | null = null;
  /** The frame a scroll asked to draw in. */
  let painting = 0;
  /**
   * The mouse button is down on a row. A row replaced meanwhile gets no click, so they all stay
   * as they are until it's up again (and the click was sent).
   */
  let pressed = false;
  /** Something changed meanwhile. */
  let waiting = false;
  /** The folder the terminal is in. */
  let terminalHere: string | null = null;
  /** The folder the rows are of. */
  let shownRoot: string | undefined;
  /** Where the rows were before they changed last, and when that was (they may be drawn again while they move). */
  let change: { at: number; was: ReturnType<typeof placesOf> } | null = null;

  function targetDir(): string {
    return selectedDir;
  }

  // --- Rendering ------------------------------------------------------------------------------

  store.select(
    (s) => s.workspace,
    () => {
      selectedDir = '';
      edit = null;
    },
  );
  store.select(
    (s) => [s.tree, s.languages, s.overrides] as const,
    () => render(),
    (a, b) => a.every((v, i) => v === b[i]),
  );
  // Switching tabs moves the highlight: only the rows on screen are drawn again.
  store.select(
    (s) => s.activePath,
    () => paint(),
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
  store.select(terminalFolder, (here) => {
    terminalHere = here;
    render();
  });

  function release(): void {
    pressed = false;
    if (waiting) render();
  }
  tree.addEventListener('pointerdown', (e) => {
    pressed = e.target instanceof Element && e.target.closest('.tree-row') !== null; // not the scrollbar
  });
  for (const up of ['pointerup', 'pointercancel'] as const) {
    window.addEventListener(up, () => {
      if (pressed) setTimeout(release); // the click comes right after the button is up
    });
  }

  /** Works out the rows again (the tree changed), and draws the ones on screen. */
  function render(): void {
    if (pressed) {
      waiting = true;
      return;
    }
    waiting = false;
    const { tree: state, workspace } = store.get();
    const before = items;
    items = [];
    if (workspace) {
      if (edit && edit.kind !== 'rename' && edit.dir === '') items.push({ kind: 'input', depth: 0, type: edit.kind });
      const rootEntries = state.children[''];
      if (rootEntries) for (const entry of rootEntries) addEntry(entry, 0);
      else items.push({ kind: 'loading', depth: 0 });
    }
    const empty = !!workspace && state.children['']?.length === 0 && !edit;
    if (empty) {
      const had = tree.contains(document.activeElement);
      tree.replaceChildren(h('div', { class: 'tree-empty', text: 'This folder is empty. Use New File to start.' }));
      if (had) tree.focus();
      return;
    }
    if (listBody.parentNode !== tree) tree.replaceChildren(listBody);
    // (Not when another folder comes, or this one for the first time.)
    if (shownRoot !== workspace?.root) change = null;
    else if (moves()) noteChange(before);
    shownRoot = workspace?.root;
    paint();
  }

  /** Notes what the rows are about to come from, if that's not what they are. */
  function noteChange(before: readonly Item[]): void {
    const was = placesOf(before);
    const now = placesOf(items);
    const same =
      was.size === now.size && [...now].every(([path, { at, open }]) => was.get(path)?.at === at && was.get(path)?.open === open);
    if (was.size > 0 && !same) change = { at: performance.now(), was };
  }

  /** Shows a row come, or slide to its place, as far as that has got. */
  function showMoving(row: HTMLElement, item: Item, at: number): void {
    const gone = change ? performance.now() - change.at : ROW_MS;
    if (!change || gone >= ROW_MS || item.kind !== 'entry') return;
    const was = change.was.get(item.entry.path);
    const arrow = row.querySelector('.tree-chevron');
    const moving = [
      !was && animate(row, { opacity: ['0', '1'], translate: ['0 -6px', '0 0'] }, 130),
      was && was.at !== at && animate(row, { translate: [`0 ${(was.at - at) * rowHeight}px`, '0 0'] }, ROW_MS),
      was && was.open !== item.open && arrow && animate(arrow, { rotate: [item.open ? '-90deg' : '90deg', '0deg'] }, ROW_MS),
    ];
    for (const one of moving) if (one) one.currentTime = gone;
  }

  function addEntry(entry: TreeEntry, depth: number): void {
    const state = store.get().tree;
    const open = entry.type === 'dir' && state.expanded[entry.path] === true;
    items.push({ kind: 'entry', entry, depth, open });
    if (!open) return;
    if (edit && edit.kind !== 'rename' && edit.dir === entry.path) items.push({ kind: 'input', depth: depth + 1, type: edit.kind });
    const children = state.children[entry.path];
    if (children) for (const child of children) addEntry(child, depth + 1);
    else items.push({ kind: 'loading', depth: depth + 1 });
  }

  /** Draws the rows on screen (and OVERSCAN around them), where they belong in the list. */
  function paint(): void {
    if (pressed) {
      waiting = true;
      return;
    }
    if (listBody.parentNode !== tree) return;
    const hadFocus = document.activeElement === input;
    const focusedRow = tree.contains(document.activeElement) && document.activeElement !== input;
    rendering = true;
    const top = Math.max(0, tree.scrollTop - listBody.offsetTop);
    const start = Math.max(0, Math.floor(top / rowHeight) - OVERSCAN);
    const end = Math.min(items.length, Math.ceil((top + tree.clientHeight) / rowHeight) + OVERSCAN);
    listBody.style.height = `${items.length * rowHeight}px`;
    listWindow.style.transform = `translateY(${start * rowHeight}px)`;
    clearChildren(listWindow);
    for (let i = start; i < end; i++) {
      const row = drawItem(items[i]);
      listWindow.append(row);
      showMoving(row, items[i], i);
    }
    if (hadFocus) input.focus();
    else if (focusedRow && focusedPath !== null) listWindow.querySelector<HTMLElement>(`[data-path="${CSS.escape(focusedPath)}"]`)?.focus();
    // The row that had the keyboard is gone (deleted), or the box for a name: it stays in here.
    if ((hadFocus || focusedRow) && !tree.contains(document.activeElement)) tree.focus({ preventScroll: true });
    rendering = false;
    // The rows' height follows the UI size: measured from a drawn row, and drawn again if it
    // wasn't what the list was laid out with.
    const drawn = listWindow.firstElementChild;
    const measured = drawn instanceof HTMLElement ? drawn.offsetHeight : 0;
    if (measured > 0 && measured !== rowHeight) {
      rowHeight = measured;
      paint();
    }
  }

  tree.addEventListener('scroll', () => {
    if (pressed) release(); // the row pressed moved away: the rows that came need drawing
    cancelAnimationFrame(painting);
    painting = requestAnimationFrame(paint);
  });
  new ResizeObserver(() => paint()).observe(tree);

  /** Scrolls so that the item at index is on screen (a new file's or rename's box). */
  function scrollToItem(index: number): void {
    if (index < 0) return;
    const rowTop = listBody.offsetTop + index * rowHeight;
    if (rowTop < tree.scrollTop) tree.scrollTop = rowTop;
    else if (rowTop + rowHeight > tree.scrollTop + tree.clientHeight) tree.scrollTop = rowTop + rowHeight - tree.clientHeight;
    paint();
  }

  function drawItem(item: Item): HTMLElement {
    if (item.kind === 'input') return inputRow(item.depth, item.type);
    if (item.kind === 'loading') {
      const row = h('div', { class: 'tree-empty nested tree-loading', text: 'Loading…' });
      row.style.paddingLeft = `${36 + (item.depth - 1) * INDENT_PX}px`;
      return row;
    }
    return entryRow(item.entry, item.depth);
  }

  function entryRow(entry: TreeEntry, depth: number): HTMLElement {
    const { tree: state, activePath } = store.get();
    const isDir = entry.type === 'dir';
    const expanded = isDir && state.expanded[entry.path] === true;
    const renaming = edit?.kind === 'rename' && edit.path === entry.path;
    // Git: a file's letter, or a dot on a folder with changes inside.
    const showGit = store.get().settings.editor.gitChanges && gitStore.get().repo;
    const gitFolderNew = isDir && showGit && gitCode(`${entry.path}/`) === 'U';
    const git = !showGit ? '' : isDir ? (gitFolderNew ? 'U' : gitFolderChanged(entry.path) ? 'dir' : '') : gitCode(entry.path);
    const chevron = h('span', { class: 'tree-chevron' });
    if (isDir) chevron.append(icon(expanded ? 'chevronDown' : 'chevronRight', 11));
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
          ? [h('span', { class: 'tree-term', title: 'The terminal is in this folder' }, [icon('terminal', 13)])]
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
    row.dataset.path = entry.path;

    if (!renaming) {
      if (name) marqueeOnHover(row, name);
      row.addEventListener('focus', () => {
        focusedPath = entry.path;
      });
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
    return row;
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
    // The box may be off screen (a folder far down): scroll to it, so it's drawn and focused.
    scrollToItem(
      items.findIndex((it) => (next.kind === 'rename' ? it.kind === 'entry' && it.entry.path === next.path : it.kind === 'input')),
    );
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
      entry.type !== 'dir' && canShowChanges(entry.path) ? [{ label: 'Show Changes', run: () => void showChanges(entry.path) }, null] : [];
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
    return [{ label: 'Open in Terminal', run: () => void newTerminal(dir) }];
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
    const openFiles = store.get().files.filter((f) => isWithin(f.path, entry.path)).length;
    const choice = await confirmDialog({
      title: `Delete "${entry.name}"?`,
      message:
        (isDir
          ? 'This folder and everything in it will be permanently deleted from disk.'
          : 'This file will be permanently deleted from disk.') + (openFiles > 0 ? ' Open tabs for it will be closed.' : ''),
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

  return { el, buttons, focus: () => tree.focus({ preventScroll: true }) };
}
