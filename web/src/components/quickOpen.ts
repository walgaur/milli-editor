// Quick open (Ctrl+P): find a file in the open folder by name and open it. Type part of the
// name ("bfs"; letters in order also match: "bfsit" → bfs_iterative.cpp). A path searches
// inside that folder: "hello/test" looks for "test" under hello/ (and its subfolders);
// "hello/" lists it. With nothing typed: recently opened files first.
import * as api from '../api/client';
import { fileAt, showToast, store } from '../state/appState';
import { openFile } from '../state/codeFiles';
import { effectiveLanguage } from '../state/languages';
import { h } from '../util/dom';
import { highlighted } from '../util/highlight';
import { fileIcon, icon } from '../util/icons';
import { leave } from '../util/motion';
import { basename } from '../util/paths';
import { claimPalette, releasePalette } from './paletteSlot';

const MAX_ROWS = 60;
const MAX_RECENT = 20;

// ---------------------------------------------------------------- the file list and recents

let files: string[] = [];
let truncated = false;
let listedRoot: string | null = null;

/** Fetches the folder's files (the box shows the last list meanwhile). */
async function refreshFiles(): Promise<void> {
  const root = store.get().workspace?.root ?? null;
  const list = await api.listFiles();
  if ((store.get().workspace?.root ?? null) !== root) return; // another folder opened meanwhile
  files = list.files;
  truncated = list.truncated;
  listedRoot = root;
}

/**
 * Recently opened files, most recent first. The server keeps them per folder (state.toml),
 * not this browser: a browser that signed out keeps no file names.
 */
let recent: string[] = [];
let recentRoot: string | null = null;

function loadRecent(): void {
  const root = store.get().workspace?.root ?? null;
  recentRoot = root;
  recent = root ? (store.get().recentFiles[root] ?? []).slice(0, MAX_RECENT) : [];
}

function rememberOpened(path: string): void {
  const root = recentRoot;
  if (!root || recent[0] === path) return;
  recent = [path, ...recent.filter((p) => p !== path)].slice(0, MAX_RECENT);
  store.set({ recentFiles: { ...store.get().recentFiles, [root]: recent } });
  void api.patchState({ recentFiles: { [root]: recent } }).catch(() => {}); // a convenience only
}

/** Starts tracking opened files (call once). */
export function initQuickOpen(): void {
  forgetBrowserRecents();
  store.select(
    (s) => s.workspace?.root ?? null,
    (root) => {
      loadRecent();
      if (root !== listedRoot) {
        files = [];
        truncated = false;
      }
    },
  );
  store.select((s) => s.recentFiles, loadRecent);
  store.select(
    (s) => s.activePath,
    (path) => {
      if (path) rememberOpened(path);
    },
  );
}

/** Older versions kept the recent files in this browser: file names that outlived signing out. */
function forgetBrowserRecents(): void {
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith('milli.recentFiles:')) localStorage.removeItem(key);
    }
  } catch {
    // Storage off: nothing kept there either.
  }
}

// ---------------------------------------------------------------- matching

export interface Match {
  path: string;
  score: number;
  /** Highlighted ranges in the file name. */
  ranges: [number, number][];
}

/** Letters of `q` in order in `text`: their positions, or null. */
function inOrder(text: string, q: string): number[] | null {
  const hits: number[] = [];
  let from = 0;
  for (const ch of q) {
    const i = text.indexOf(ch, from);
    if (i < 0) return null;
    hits.push(i);
    from = i + 1;
  }
  return hits;
}

/**
 * Scores `rel` (the path inside the searched folder) against `q`: the name starting with it,
 * containing it, or having its letters in order; then the same against the whole path.
 */
function score(path: string, rel: string, q: string): Match | null {
  const name = basename(rel).toLowerCase();
  if (!q) return { path, score: 0, ranges: [] };
  let s = -1;
  let ranges: [number, number][] = [];
  const at = name.indexOf(q);
  if (at === 0) {
    s = 1000 - name.length;
    ranges = [[0, q.length]];
  } else if (at > 0) {
    s = 800 - at * 4 - name.length;
    ranges = [[at, at + q.length]];
  } else {
    const hits = inOrder(name, q);
    if (hits) {
      const spread = hits[hits.length - 1] - hits[0];
      s = 500 - spread * 3 - name.length;
      ranges = hits.map((i): [number, number] => [i, i + 1]);
    } else {
      const lower = rel.toLowerCase();
      if (lower.includes(q)) s = 300 - rel.length;
      else if (inOrder(lower, q)) s = 100 - rel.length;
    }
  }
  return s < 0 ? null : { path, score: s, ranges };
}

type Result = { kind: 'files'; matches: Match[]; total: number; heading?: string } | { kind: 'message'; text: string };

/**
 * The files best matching `query` ("hello/test" searches hello/), from the list kept here,
 * as Go to file finds them: for the command bar's Files group. Nothing for an empty query.
 */
export function findFiles(query: string, limit: number): Match[] {
  if (!query.trim()) return [];
  const r = search(query);
  return r.kind === 'files' ? r.matches.slice(0, limit) : [];
}

/** Fetches the folder's file list again (findFiles answers from the last one meanwhile). */
export function refreshFileList(): Promise<void> {
  return refreshFiles();
}

/** "hello/test": the folder before the last "/" (case-insensitive) and the name after it. */
function search(query: string): Result {
  let q = query
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.?\//, '');
  let scope = '';
  const slash = q.lastIndexOf('/');
  if (slash >= 0) {
    const folder = q.slice(0, slash).replace(/\/+$/, '');
    q = q.slice(slash + 1);
    if (folder) {
      const wanted = folder.toLowerCase();
      // The folder as it is spelled on disk (from the file paths under it).
      const hit = files.find((f) => f.toLowerCase().startsWith(`${wanted}/`));
      if (!hit) return { kind: 'message', text: `No folder ${folder}/ in this folder.` };
      scope = hit.slice(0, folder.length);
    }
  }
  q = q.toLowerCase();
  const prefix = scope ? `${scope}/` : '';
  const inScope = scope ? files.filter((f) => f.startsWith(prefix)) : files;

  if (!q) {
    // Nothing to match: recent files first (when searching everywhere), then the rest A–Z.
    const recentHere = scope ? [] : recent.filter((p) => files.includes(p) || fileAt(p));
    const rest = inScope.filter((p) => !recentHere.includes(p));
    const all = [...recentHere, ...rest];
    return {
      kind: 'files',
      matches: all.slice(0, MAX_ROWS).map((path) => ({ path, score: 0, ranges: [] })),
      total: all.length,
      heading: recentHere.length ? 'recent' : undefined,
    };
  }
  const matches: Match[] = [];
  for (const path of inScope) {
    const m = score(path, path.slice(prefix.length), q);
    if (m) matches.push(m);
  }
  // Recently opened files win ties; then shorter paths, then A–Z.
  const recentRank = (p: string): number => {
    const i = recent.indexOf(p);
    return i < 0 ? 0 : MAX_RECENT - i;
  };
  matches.sort(
    (a, b) => b.score - a.score || recentRank(b.path) - recentRank(a.path) || a.path.length - b.path.length || a.path.localeCompare(b.path),
  );
  if (matches.length === 0)
    return { kind: 'message', text: scope ? `No files matching “${q}” in ${scope}/.` : `No files matching “${q}”.` };
  return { kind: 'files', matches: matches.slice(0, MAX_ROWS), total: matches.length };
}

// ---------------------------------------------------------------- the box

let closeOpen: (() => void) | null = null;

/** Opens quick open, or closes it if it is open (the same shortcut). */
export function toggleQuickOpen(): void {
  if (closeOpen) {
    closeOpen();
    return;
  }
  if (store.get().modal !== null || !store.get().workspace) return;
  showQuickOpen();
}

function showQuickOpen(): void {
  const previousFocus = document.activeElement as HTMLElement | null;
  const input = h('input', {
    class: 'qs-input',
    attrs: {
      type: 'text',
      spellcheck: 'false',
      autocomplete: 'off',
      placeholder: 'Search files by name (folder/name searches inside a folder)',
      'aria-label': 'Go to file',
      role: 'combobox',
      'aria-expanded': 'true',
      'aria-controls': 'qo-list',
    },
  });
  const list = h('div', { class: 'qs-list', attrs: { id: 'qo-list', role: 'listbox' } });
  const foot = h('div', { class: 'qs-foot' });
  const box = h('div', { class: 'qs qo', attrs: { role: 'dialog', 'aria-label': 'Go to file' } }, [
    h('div', { class: 'qs-field' }, [icon('search'), input]),
    list,
    foot,
  ]);
  const layer = h('div', { class: 'qs-layer' }, [box]);
  document.body.append(layer);

  let rows: { el: HTMLElement; path: string }[] = [];
  let active = 0;
  let loading = true;
  /** Why the list couldn't be loaded: shown in the footer instead of its hints. */
  let loadError = '';

  function close(): void {
    if (!layer.isConnected) return;
    releasePalette(close);
    leave(layer, 70);
    layer.remove();
    document.removeEventListener('pointerdown', onOutside, true);
    closeOpen = null;
    if (previousFocus?.isConnected) previousFocus.focus();
  }
  closeOpen = close;
  claimPalette(close);

  function onOutside(e: PointerEvent): void {
    if (!box.contains(e.target as Node)) close();
  }
  document.addEventListener('pointerdown', onOutside, true);

  function open(path: string): void {
    close();
    void openFile(path).catch((err: unknown) => showToast(`Couldn't open ${path}: ${api.errorMessage(err)}`));
  }

  function setActive(i: number): void {
    if (rows.length === 0) return;
    active = (i + rows.length) % rows.length;
    rows.forEach((r, j) => r.el.classList.toggle('active', j === active));
    rows[active].el.scrollIntoView({ block: 'nearest' });
    input.setAttribute('aria-activedescendant', rows[active].el.id);
  }

  function render(): void {
    const keep = rows[active]?.path;
    rows = [];
    list.replaceChildren();
    const result = search(input.value);
    if (result.kind === 'message') {
      foot.textContent = loadError || (loading && files.length === 0 ? 'Listing files…' : result.text);
      list.hidden = true;
      return;
    }
    const recentCount = result.heading === 'recent' ? recent.filter((p) => result.matches.some((m) => m.path === p)).length : 0;
    result.matches.forEach((m, i) => {
      if (i === 0 && recentCount > 0) list.append(h('div', { class: 'qs-group', text: 'Recently opened' }));
      if (i === recentCount && recentCount > 0) list.append(h('div', { class: 'qs-group', text: 'Files' }));
      const name = basename(m.path);
      const dir = m.path.slice(0, m.path.length - name.length).replace(/\/$/, '');
      const el = h('div', { class: 'qs-row qo-row', attrs: { id: `qo-${i}`, role: 'option' }, title: m.path }, [
        fileIcon(effectiveLanguage(m.path)?.id),
        h('span', { class: 'qs-label' }, highlighted(name, m.ranges)),
        h('span', { class: 'qs-tab', text: dir }),
        fileAt(m.path) ? h('span', { class: 'qo-open', text: 'open' }) : null,
      ]);
      el.addEventListener('mousedown', (e) => e.preventDefault());
      el.addEventListener('click', () => open(m.path));
      el.addEventListener('mousemove', () => {
        if (rows[active]?.el !== el) setActive(rows.findIndex((r) => r.el === el));
      });
      rows.push({ el, path: m.path });
      list.append(el);
    });
    list.hidden = rows.length === 0;
    const more = result.total > rows.length ? ` · showing ${rows.length} of ${result.total}` : '';
    foot.textContent = rows.length
      ? `Enter: open · Esc: close${more}${truncated ? ' · large folder: not every file is listed' : ''}`
      : loading
        ? 'Listing files…'
        : 'This folder has no files yet.';
    if (loadError) foot.textContent = loadError;
    const again = keep ? rows.findIndex((r) => r.path === keep) : -1;
    setActive(again >= 0 && input.value === lastQuery ? again : 0);
    lastQuery = input.value;
  }
  let lastQuery = '';

  input.addEventListener('input', () => render());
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
      case 'Enter':
        e.preventDefault();
        if (rows[active]) open(rows[active].path);
        return;
      case 'Escape':
      case 'Tab': // rather than leaving it open with the focus behind it
        e.preventDefault();
        e.stopPropagation();
        close();
    }
  });

  // Show what is known now, then the fresh list.
  render();
  input.focus();
  refreshFiles()
    .catch((err: unknown) => {
      loadError = `Couldn't list the files: ${api.errorMessage(err)}`;
    })
    .finally(() => {
      loading = false;
      if (layer.isConnected) render();
    });
}
