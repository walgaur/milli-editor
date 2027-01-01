// Show Changes: a file next to what it was in the last commit, side by side (or in one
// column when narrow, or when chosen). It has a tab of its own, after the file's, and can stand
// beside it. It shows what's in the editor, unsaved edits included, and follows them as you type.
// Esc closes it; clicking a line goes there in the editor.
import * as api from '../api/client';
import type { GitOriginal } from '../api/types';
import type { FileKey } from '../dock/layout';
import { fileAt, fileById, showToast, store } from '../state/appState';
import { openFile } from '../state/codeFiles';
import { dropTabs, showChangesOf, showFile } from '../state/dock';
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
import type { PartView } from './part';

type Layout = 'split' | 'inline';
const LAYOUT_KEY = 'milli.diffLayout';
/** Below this width the diff is in one column, whatever was chosen. */
const NARROW = 480;

/** Redrawing waits at least this long after an edit, and longer for changes that take long to draw. */
const REDRAW_MS = 150;

/** Opens the file and shows its changes since the last commit. */
export async function showChanges(path: string): Promise<void> {
  await openFile(path);
  const file = fileAt(path);
  if (file?.status === 'ready') showChangesOf(file.id);
}

/** What the tab with a file's changes holds, until the tab closes (dispose). */
export interface ChangesView extends PartView {
  dispose(): void;
}

export function createChanges(id: FileKey): ChangesView {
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
  const header = h('div', { class: 'diff-header' }, [
    h('div', { class: 'diff-heading' }, [title, h('span', { class: 'diff-sub', text: 'changes since the last commit' }), stats]),
    h('div', { class: 'diff-layout', attrs: { role: 'group', 'aria-label': 'Layout' } }, layoutBtns),
  ]);
  const body = h('div', { class: 'diff-body', attrs: { tabindex: '-1' } });
  const view = h('section', { class: 'diff-view', attrs: { 'aria-label': 'Changes' } }, [header, body]);

  let original: GitOriginal | null = null;
  const open = new Set<number>();
  let layout: Layout = readLayout();
  let token = 0;
  let visible = false;
  /** How long the last drawing took. */
  let took = 0;

  /** The file's name now (a rename changes it), once what's in the editor is there. */
  const path = (): string | null => {
    const file = fileById(id);
    return file?.status === 'ready' ? file.path : null;
  };

  async function loadOriginal(): Promise<void> {
    const at = path();
    if (!at || !visible) return;
    const mine = ++token;
    try {
      const o = await api.getGitOriginal(at);
      if (mine !== token) return;
      original = o;
      render();
    } catch (err) {
      if (mine !== token) return;
      showToast(`Couldn't show the changes: ${api.errorMessage(err)}`);
      hide();
    }
  }

  /** Back to the file; this tab goes. */
  function hide(): void {
    showFile(id);
    dropTabs([`${id}^`]);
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
    const began = performance.now();
    draw();
    took = performance.now() - began;
  }

  function draw(): void {
    const at = path();
    if (!at || !original || !visible) return;
    title.textContent = at;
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
    const current = getContent(at) ?? '';
    const lines = diffLines(original.exists ? splitLines(original.content) : [], splitLines(current));
    const { added, removed } = countChanges(lines);
    stats.replaceChildren(h('span', { class: 'diff-added', text: `+${added}` }), h('span', { class: 'diff-removed', text: `−${removed}` }));
    if (added === 0 && removed === 0) {
      // Asked of git too: it may be set to convert line endings, and then they're no change.
      const changed = original.exists && (gitCode(at) !== '' || fileAt(at)?.dirty);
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
    el.addEventListener('click', () => {
      showFile(id);
      goTo(line, 1);
    });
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
  const ends = [
    onDocumentEdit((edited) => {
      if (edited !== path() || !visible) return;
      clearTimeout(editTimer);
      editTimer = setTimeout(render, Math.max(REDRAW_MS, took * 4));
    }),
    // A commit (or checkout) changes what it's compared with.
    gitStore.select(
      (s) => s.files,
      () => void loadOriginal(),
    ),
    // It's loaded (after a reload of the page), or has another name.
    store.select(path, () => void loadOriginal()),
    // The editor's font size and tab width.
    store.select(
      (s) => `${s.settings.editor.fontSize}|${fileById(id)?.indentation.size ?? s.settings.editor.tabSize}`,
      (sizes) => {
        const [fontSize, tabSize] = sizes.split('|');
        view.style.setProperty('--editor-font-size', `${fontSize}px`);
        view.style.setProperty('--editor-tab-size', tabSize);
      },
    ),
  ];
  view.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      hide();
    }
  });
  const sizes = new ResizeObserver(() => {
    if (visible && original && effectiveLayout() !== (view.querySelector('.diff-grid.split') ? 'split' : 'inline')) render();
  });
  sizes.observe(view);

  return {
    el: view,
    focus: () => body.focus({ preventScroll: true }),
    shown(on) {
      visible = on;
      if (on) void loadOriginal();
      else clearTimeout(editTimer);
    },
    dispose() {
      for (const end of ends) end();
      sizes.disconnect();
      clearTimeout(editTimer);
      token++;
      view.remove();
    },
  };
}
