// Show Changes: a file next to what it was in the last commit, side by side (or in one
// column when narrow, or when chosen). A card beside the editor, never over it: it shows
// what's in the editor, unsaved edits included, and follows them as you type. Closed by
// Esc, ×, or opening another file; clicking a line goes there in the editor.
import * as api from '../api/client';
import type { GitOriginal } from '../api/types';
import { activeFile, fileAt, showToast, store } from '../state/appState';
import { openFile } from '../state/codeFiles';
import { getContent, onDocumentEdit } from '../state/documents';
import { goTo } from '../state/editorBridge';
import { gitCode, gitStore } from '../state/git';
import {
  changedSpan,
  countChanges,
  type DiffLine,
  diffLines,
  type Fold,
  foldLines,
  type SplitRow,
  splitLines,
  splitRows,
  unseenChange,
} from '../util/diff';
import { h } from '../util/dom';
import { icon } from '../util/icons';

type Layout = 'split' | 'inline';
const LAYOUT_KEY = 'milli.diffLayout';
/** Below this width the diff is in one column, whatever was chosen. */
const NARROW = 480;

let show: (path: string) => void = () => {};

/** Opens the file and shows its changes since the last commit. */
export function showChanges(path: string): void {
  show(path);
}

export function mountDiffView(editorArea: HTMLElement): void {
  const title = h('span', { class: 'diff-title' });
  const stats = h('span', { class: 'diff-stats' });
  const layoutBtns = (['split', 'inline'] as const).map((l) =>
    h('button', {
      class: 'diff-layout-btn',
      text: l === 'split' ? 'Side by side' : 'Inline',
      attrs: { type: 'button', 'aria-pressed': 'false' },
      on: { click: () => setLayout(l) },
    }),
  );
  const close = h('button', {
    class: 'diff-close',
    title: 'Close (Esc)',
    attrs: { type: 'button', 'aria-label': 'Close' },
    on: { click: () => hide() },
  });
  close.append(icon('close'));
  const header = h('div', { class: 'diff-header' }, [
    h('div', { class: 'diff-heading' }, [title, h('span', { class: 'diff-sub', text: 'changes since the last commit' }), stats]),
    h('div', { class: 'diff-layout', attrs: { role: 'group', 'aria-label': 'Layout' } }, layoutBtns),
    close,
  ]);
  const body = h('div', { class: 'diff-body', attrs: { tabindex: '-1' } });
  const view = h('section', { class: 'diff-view card', attrs: { 'aria-label': 'Changes' } }, [header, body]);
  view.hidden = true;
  editorArea.after(view); // to the right of the editor: the code stays where it was

  let path: string | null = null;
  let original: GitOriginal | null = null;
  let open = new Set<number>();
  let layout: Layout = readLayout();
  let token = 0;

  show = (p: string) => {
    void (async () => {
      await openFile(p);
      if (store.get().activePath !== p) return;
      path = p;
      open = new Set();
      title.textContent = p;
      view.hidden = false;
      await loadOriginal();
      body.focus({ preventScroll: true });
    })();
  };

  async function loadOriginal(): Promise<void> {
    if (!path) return;
    const mine = ++token;
    try {
      const o = await api.getGitOriginal(path);
      if (mine !== token) return;
      original = o;
      render();
    } catch (err) {
      showToast(`Couldn't show the changes: ${api.errorMessage(err)}`);
      hide();
    }
  }

  function hide(): void {
    if (view.hidden) return;
    view.hidden = true;
    path = null;
    original = null;
    token++;
    body.replaceChildren();
  }

  function readLayout(): Layout {
    try {
      return localStorage.getItem(LAYOUT_KEY) === 'inline' ? 'inline' : 'split';
    } catch {
      return 'split';
    }
  }

  function setLayout(l: Layout): void {
    layout = l;
    try {
      localStorage.setItem(LAYOUT_KEY, l);
    } catch {
      // only a preference
    }
    render();
  }

  function effectiveLayout(): Layout {
    return layout === 'split' && view.clientWidth > 0 && view.clientWidth < NARROW ? 'inline' : layout;
  }

  function render(): void {
    if (!path || !original) return;
    const shown = effectiveLayout();
    layoutBtns.forEach((b, i) => {
      const on = (i === 0 ? 'split' : 'inline') === layout;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    view.classList.toggle('narrow', shown !== layout);
    const scroll = body.scrollTop;
    body.replaceChildren();
    if (original.binary) {
      message('A binary file: its changes can’t be shown.');
      return;
    }
    if (original.tooLarge) {
      message('Too large to compare (over 2 MB in the last commit).');
      return;
    }
    const current = getContent(path) ?? '';
    const lines = diffLines(original.exists ? splitLines(original.content) : [], splitLines(current));
    const { added, removed } = countChanges(lines);
    stats.replaceChildren(h('span', { class: 'diff-added', text: `+${added}` }), h('span', { class: 'diff-removed', text: `−${removed}` }));
    if (added === 0 && removed === 0) {
      // Asked of git too: it may be set to convert line endings, and then they're no change.
      const changed = original.exists && (gitCode(path) !== '' || fileAt(path)?.dirty);
      message((changed && unseenChange(original.content, current)) || 'No changes since the last commit.');
      return;
    }
    const items = foldLines(lines, open);
    body.append(shown === 'split' ? renderSplit(splitRows(items)) : renderInline(items));
    body.scrollTop = scroll;
  }

  function message(text: string): void {
    body.append(h('div', { class: 'diff-message', text }));
  }

  // ---- rows

  function foldRow(f: Fold, columns: number): HTMLElement {
    const row = h(
      'button',
      {
        class: 'diff-fold',
        title: 'Show these lines',
        attrs: { type: 'button' },
        on: {
          click: () => {
            open.add(f.start);
            render();
            body.focus({ preventScroll: true }); // the row is gone
          },
        },
      },
      [`⋯ ${f.count} unchanged line${f.count === 1 ? '' : 's'}`],
    );
    row.style.gridColumn = `1 / span ${columns}`;
    return row;
  }

  /** Line text, with the changed part of a paired line marked. */
  function text(line: DiffLine | undefined, span?: [number, number]): HTMLElement {
    const el = h('span', { class: 'diff-text' });
    if (!line) return el;
    if (!span || span[0] >= span[1]) {
      el.textContent = line.text;
      return el;
    }
    el.append(line.text.slice(0, span[0]), h('mark', { text: line.text.slice(span[0], span[1]) }), line.text.slice(span[1]));
    return el;
  }

  const num = (n: number | undefined, side: 'old' | 'new', kind: string): HTMLElement =>
    h('span', { class: `diff-num ${side} ${kind}`, text: n ? String(n) : '' });

  /** Clicking a line of the current text goes there in the editor. */
  function goto(el: HTMLElement, line: number | undefined): void {
    if (!line) return;
    el.classList.add('goto');
    el.title = `Line ${line}: click to go there in the editor`;
    el.addEventListener('click', () => goTo(line, 1));
  }

  function renderSplit(rows: (SplitRow | Fold)[]): HTMLElement {
    const grid = h('div', { class: 'diff-grid split' });
    for (const row of rows) {
      if ('fold' in row) {
        grid.append(foldRow(row, 4));
        continue;
      }
      const { left, right } = row;
      const paired = left?.kind === 'del' && right?.kind === 'add' ? changedSpan(left.text, right.text) : null;
      const lk = left ? left.kind : 'empty';
      const rk = right ? right.kind : 'empty';
      const lt = text(left, paired?.old);
      lt.classList.add(lk);
      const rt = text(right, paired?.new);
      rt.classList.add(rk);
      goto(rt, right?.new);
      grid.append(num(left?.old, 'old', lk), lt, num(right?.new, 'new', rk), rt);
    }
    return grid;
  }

  function renderInline(items: (DiffLine | Fold)[]): HTMLElement {
    const grid = h('div', { class: 'diff-grid inline' });
    // Changed lines are paired (the nth removed line with the nth added one) to mark what changed in them.
    const spans = new Map<DiffLine, [number, number]>();
    for (let i = 0; i < items.length; ) {
      const dels: DiffLine[] = [];
      const adds: DiffLine[] = [];
      while (i < items.length && !('fold' in items[i]) && (items[i] as DiffLine).kind === 'del') dels.push(items[i++] as DiffLine);
      while (i < items.length && !('fold' in items[i]) && (items[i] as DiffLine).kind === 'add') adds.push(items[i++] as DiffLine);
      for (let k = 0; k < Math.min(dels.length, adds.length); k++) {
        const span = changedSpan(dels[k].text, adds[k].text);
        spans.set(dels[k], span.old);
        spans.set(adds[k], span.new);
      }
      if (dels.length === 0 && adds.length === 0) i++;
    }
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if ('fold' in item) {
        grid.append(foldRow(item, 4));
        continue;
      }
      const sign = h('span', { class: `diff-sign ${item.kind}`, text: item.kind === 'add' ? '+' : item.kind === 'del' ? '−' : '' });
      const t = text(item, spans.get(item));
      t.classList.add(item.kind);
      if (item.kind !== 'del') goto(t, item.new);
      grid.append(num(item.old, 'old', item.kind), num(item.new, 'new', item.kind), sign, t);
    }
    return grid;
  }

  // ---- following changes

  let editTimer: ReturnType<typeof setTimeout> | undefined;
  onDocumentEdit((p) => {
    if (p !== path) return;
    clearTimeout(editTimer);
    editTimer = setTimeout(render, 150);
  });
  // A commit (or checkout) changes what it's compared with.
  gitStore.select(
    (s) => s.files,
    () => {
      if (path) void loadOriginal();
    },
  );
  // Another file opened, or this one closed: back to the editor.
  store.select(
    (s) => s.activePath,
    (p) => {
      if (path && p !== path) hide();
    },
  );
  store.select(
    (s) => !!activeFile() && s.files.length,
    () => {
      if (path && !store.get().files.some((f) => f.path === path)) hide();
    },
  );
  // The editor's font size and tab width.
  store.select(
    (s) => `${s.settings.editor.fontSize}|${activeFile()?.indentation.size ?? s.settings.editor.tabSize}`,
    (sizes) => {
      const [fontSize, tabSize] = sizes.split('|');
      view.style.setProperty('--editor-font-size', `${fontSize}px`);
      view.style.setProperty('--editor-tab-size', tabSize);
    },
  );
  view.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      hide();
    }
  });
  new ResizeObserver(() => {
    if (!view.hidden && effectiveLayout() !== (view.querySelector('.diff-grid.split') ? 'split' : 'inline')) render();
  }).observe(view);
}
