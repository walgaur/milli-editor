// Draws the layout: a card for each pane, and the gaps between them, which are dragged. A pane's
// element stays where it is in the page; only its left, top, width and height change. That keeps
// editors, scroll positions, the keyboard and running programs as they are while everything
// around them moves. What the tabs show (the code, a panel, a file's changes) is put in its pane.
import { createChanges } from '../components/changes';
import { createCodeEditor } from '../components/codeEditor';
import type { CodePane } from '../components/codePane';
import { madePart, panelPart } from '../components/panels';
import { adopt, type PartView } from '../components/part';
import { createTerminal, initTerminalLook } from '../components/terminal';
import { store } from '../state/appState';
import { isInBoard } from '../state/board';
import {
  dragWindowEdge,
  dropNow,
  evenDivider,
  focusPane,
  glides,
  layoutNow,
  maximizePane,
  moveDivider,
  onKeyboard,
  setDesk,
  setDropHeight,
  windowsNow,
} from '../state/dock';
import { isInEditor } from '../state/editorBridge';
import { isInTerminal } from '../state/terminal';
import { h } from '../util/dom';
import { moves } from '../util/motion';
import { basename } from '../util/paths';
import { makeResizable } from '../util/resize';
import { fontChanged } from '../util/textWidth';
import { initDragging } from './drag';
import type { Divider, PaneId, Placed, Rect, TabKey } from './layout';
import { createGliding, seen as seenPane, type View } from './motion';
import { type Dock, fileOf, holderOf, inDrop, isFileTab, isTerminal, isTextTab, type Pane, paneOf, seenTabs, shownTabs } from './moves';
import { PANELS, type PanelId } from './panels';
import { createRow, type Row, tabsKey } from './row';
import type { Grip } from './windows';

/** A row of tabs at the usual font size (row.css). */
const ROW = 36;
const ARROW_STEP = 16;
/** A pane as wide and as low as this shows what belongs together side by side (Input and Output, a case and its result). */
const SIDEWAYS = { width: 560, height: 430 };

interface Drawn {
  el: HTMLElement;
  body: HTMLElement;
  row: Row;
  /** Made once the pane shows code. */
  code: CodePane | null;
  /** The file's tab it shows (also while another tab lies over it). */
  tab: TabKey | null;
  /** Where it is. */
  at: string;
  /** The edges of a floating one, to drag. */
  grips: HTMLElement[];
}

export function mountDock(parent: HTMLElement): void {
  // The drop-down slides down over the panes; its own are in it.
  const dropEdge = h('div', { class: 'drop-edge', attrs: { role: 'separator', 'aria-label': 'Resize the drop-down' } });
  const drop = h('section', { class: 'drop', attrs: { 'aria-label': 'Terminal' } }, [dropEdge]);
  const el = h('div', { class: 'dock' }, [drop]);
  parent.append(el);
  initTerminalLook();
  const editor = createCodeEditor();
  const panes = new Map<PaneId, Drawn>();
  /** What goes with its tab: a file's changes, a terminal. */
  const own = new Map<TabKey, PartView & { dispose(): void }>();
  let seen = new Set<PartView>();
  const gliding = createGliding(el);

  // ---------------------------------------------------------------- what a tab shows

  function partOf(tab: TabKey): PartView {
    if (!hasOwn(tab)) return panelPart(tab.slice(1) as PanelId);
    let part = own.get(tab);
    if (!part) {
      part = isTerminal(tab) ? createTerminal(tab) : createChanges(fileOf(tab));
      own.set(tab, part);
    }
    return part;
  }

  /** The same, if it was made already. */
  function made(tab: TabKey): PartView | undefined {
    if (isTextTab(tab)) return undefined;
    return hasOwn(tab) ? own.get(tab) : madePart(tab.slice(1) as PanelId);
  }

  function create(id: PaneId): Drawn {
    const row = createRow(id);
    const body = h('div', { class: 'pane-body' });
    // It has the keyboard itself when nothing in it can (a press on an empty spot, or it's folded).
    const pane = h('section', { class: 'pane card', dataset: { pane: id }, attrs: { tabindex: '-1' } }, [row.el, body]);
    const drawn: Drawn = { el: pane, body, row, code: null, tab: null, at: '', grips: [] };
    panes.set(id, drawn);
    return drawn;
  }

  // ---------------------------------------------------------------- drawing

  /** The panes as they can be seen on the page (its dock being `d`), but for a drop-down on its way. */
  function view(d: Dock, dropToo: boolean): View {
    const shown = [...panes].filter(([id, { el: one }]) => d.panes[id] && !one.hidden && (dropToo || one.parentElement === el));
    return new Map(shown.map(([id, p]) => [id, seenPane(p.el, p.grips.length > 0, d.max === id, d.panes[id].front)]));
  }

  /** Draws the layout; `before`, if it's shown moving, is what it was (and `up` how far the dock came up since). */
  function draw(before?: Dock, up = 0): void {
    const d = store.get().dock;
    const dropToo = before?.drop.open === true && d.drop.open;
    const was = before && moves() ? view(before, dropToo) : null;
    if (!was) gliding.stop();
    for (const one of was?.values() ?? []) one.rect.y += up;
    const ids = Object.keys(d.panes) as PaneId[];
    const main = layoutNow();
    const down = dropNow();
    const windows = windowsNow();
    const order = [...windows.keys()];
    const floating = [...windows].map(([id, r]): [PaneId, Placed] => [id, { ...r, folded: '', foldable: false }]);
    const rects = new Map([...main.panes, ...down.panes, ...floating]);
    const isOpen = (id: PaneId): boolean => rects.get(id)?.folded === '';
    const showsCode = (id: PaneId): boolean => d.panes[id].code && (d.panes[id].front === '' || isTextTab(d.panes[id].front));

    // A file's tab that goes to another pane: the one that shows it lets go first.
    const tabs = new Map(ids.map((id) => [id, codeTab(d.panes[id], panes.get(id)?.tab ?? null)]));
    for (const [id, p] of panes) if (p.tab && tabs.get(id) !== p.tab && [...tabs.values()].includes(p.tab)) p.code?.letGo();

    const nowSeen = new Set<PartView>();
    for (const id of ids) {
      const pane = d.panes[id];
      const p = panes.get(id) ?? create(id);
      const rect = rects.get(id);
      const dropped = inDrop(d, id);
      adopt(dropped ? drop : el, p.el);
      p.el.hidden = !rect;
      if (rect) put(p.el, rect);
      float(id, p, order.indexOf(id));
      let content: HTMLElement | null = null;
      for (const k of pane.tabs) {
        const part = made(k);
        if (part) adopt(p.body, part.el);
      }
      p.tab = tabs.get(id) ?? null;
      if (showsCode(id) && (p.code || isOpen(id))) {
        if (!p.code) {
          p.code = editor.createPane();
          p.body.append(p.code.el);
        }
        content = p.code.el;
      } else if (pane.front !== '' && isOpen(id)) {
        const part = partOf(pane.front);
        if (part.el.parentElement !== p.body) {
          adopt(p.body, part.el);
          part.moved?.();
        }
        content = part.el;
        if (!dropped || d.drop.open) nowSeen.add(part);
        const at = `${rect?.x},${rect?.y}`;
        if (at !== p.at) part.moved?.();
        p.at = at;
      }
      p.code?.show(p.tab);
      if (content) for (const child of p.body.children) (child as HTMLElement).hidden = child !== content;
      p.body.hidden = !isOpen(id);
      p.el.classList.toggle('editor-area', isFileTab(pane.front) || showsCode(id));
      p.el.classList.toggle('terminal-pane', isTerminal(pane.front));
      p.el.classList.toggle('focused', id === d.focus);
      p.el.dataset.folded = rect?.folded ?? '';
      p.el.classList.toggle('sideways', !!rect && rect.w >= SIDEWAYS.width && rect.h <= SIDEWAYS.height);
    }
    // Output is in Input, and a result in Tests, unless they have a place of their own.
    for (const id of Object.keys(PANELS) as PanelId[]) {
      const holder = holderOf(`:${id}`);
      const whole = holder && madePart(holder.slice(1) as PanelId);
      if (!whole?.slot || paneOf(d, `:${id}`)) continue;
      const part = panelPart(id);
      adopt(whole.slot, part.el);
      part.el.hidden = false;
      if (nowSeen.has(whole)) nowSeen.add(part);
    }
    for (const [id, p] of panes) {
      if (d.panes[id]) continue;
      p.code?.dispose();
      p.el.remove();
      panes.delete(id);
    }
    for (const [tab, part] of own) {
      if (ids.some((p) => d.panes[p].tabs.includes(tab))) continue;
      part.dispose();
      own.delete(tab);
    }
    for (const part of seen) if (!nowSeen.has(part)) part.shown?.(false);
    for (const part of nowSeen) if (!seen.has(part)) part.shown?.(true);
    seen = nowSeen;

    drop.style.height = `${down.height}px`;
    drop.classList.toggle('open', d.drop.open);
    drop.classList.toggle('full', d.drop.full);
    drawRows();
    drawDividers(main.dividers);
    drawDropDividers(down.dividers);
    editor.setCurrent(panes.get(d.code)?.code ?? null);
    if (was) gliding.run(was, view(d, dropToo));
    keepKeyboard();
  }

  /** A window lies over the panes (`order`: over the windows before it), and has edges to drag. -1: it's none. */
  function float(id: PaneId, p: Drawn, order: number): void {
    p.el.classList.toggle('floating', order >= 0);
    p.el.style.zIndex = order < 0 ? '' : `calc(var(--z-floating) + ${Math.min(order, 9)})`;
    if (order >= 0 === p.grips.length > 0) return;
    for (const grip of p.grips) grip.remove();
    p.grips = order < 0 ? [] : GRIPS.map((grip) => createGrip(id, grip));
    p.el.append(...p.grips);
  }

  function createGrip(id: PaneId, grip: Grip): HTMLElement {
    const edge = h('div', { class: 'window-grip', dataset: { x: String(grip.x), y: String(grip.y) }, attrs: { 'aria-hidden': 'true' } });
    edge.addEventListener('pointerdown', (down) => {
      if (down.button !== 0) return;
      down.preventDefault();
      edge.setPointerCapture(down.pointerId);
      const from: Dock = store.get().dock;
      const move = (e: PointerEvent): void => dragWindowEdge(from, id, grip, e.clientX - down.clientX, e.clientY - down.clientY);
      edge.addEventListener('pointermove', move);
      edge.addEventListener('lostpointercapture', () => edge.removeEventListener('pointermove', move), { once: true });
    });
    edge.addEventListener('mousedown', (e) => e.preventDefault()); // the keyboard stays where it is
    return edge;
  }

  function put(one: HTMLElement, r: Rect): void {
    one.style.left = `${r.x}px`;
    one.style.top = `${r.y}px`;
    one.style.width = `${r.w}px`;
    one.style.height = `${r.h}px`;
  }

  function drawRows(): void {
    const { dock: d, files } = store.get();
    const names = files.map((f) => basename(f.path));
    // Which file the run panels are about, when that isn't plain to see.
    const onScreen = new Set(seenTabs(d).filter(isTextTab).map(fileOf));
    const about = onScreen.size > 1 ? (store.get().activePath ?? '') : '';
    const twice = new Set(names.filter((name, i) => names.indexOf(name) !== i));
    const { panes: main } = layoutNow();
    const { panes: down } = dropNow();
    const windows = windowsNow();
    const width = Math.max(0, ...[...down.values()].map((r) => r.x + r.w));
    const isCorner = (r: Placed): boolean => r.y === 0 && r.x + r.w === width;
    for (const [id, p] of panes) {
      const pane = d.panes[id];
      const dropped = down.get(id);
      const rect = main.get(id) ?? dropped;
      const window = windows.get(id);
      const shown = rect ?? window;
      if (!shown) continue;
      const front = pane.front !== '' && !rect?.folded ? made(pane.front) : undefined;
      p.row.update({
        tabs: shownTabs(d, id),
        front: pane.front,
        code: pane.code,
        focused: id === d.focus,
        current: d.code === id ? d.current : '',
        folded: rect?.folded ?? '',
        foldable: rect?.foldable ?? false,
        maximized: dropped ? d.drop.full : d.max === id,
        corner: dropped !== undefined && isCorner(dropped),
        floating: window !== undefined,
        width: shown.w,
        buttons: front?.buttons ?? null,
        about: RUN_PANELS.has(pane.front) ? about : '',
        twice,
      });
    }
  }

  // ---------------------------------------------------------------- the keyboard

  /** It was in here last, when it wasn't nowhere. */
  let inside = true;
  document.addEventListener('focusin', (e) => {
    const target = e.target as Element;
    inside = el.contains(target);
    const pane = target.closest<HTMLElement>('.pane')?.dataset.pane as PaneId | undefined;
    if (inside && pane) focusPane(pane);
  });

  // What had it is gone from the page (a dialog, and what had opened it), or is switched off now
  // (a case's Run, pressed): it comes back here.
  document.addEventListener('focusout', (e) => {
    const was = e.target as Element;
    if (e.relatedTarget) return;
    requestAnimationFrame(() => {
      const gone = was.getClientRects().length === 0 || was.matches(':disabled');
      if (gone && document.activeElement === document.body && !document.querySelector(OVER)) toFront();
    });
  });

  // A window comes to the top with a press anywhere on it, also where nothing takes the keyboard.
  el.addEventListener(
    'pointerdown',
    (e) => {
      const window = (e.target as Element).closest<HTMLElement>('.pane.floating');
      if (window) focusPane(window.dataset.pane as PaneId);
    },
    { capture: true },
  );

  function toFront(): void {
    const d = store.get().dock;
    const p = panes.get(d.focus);
    const { front } = d.panes[d.focus];
    if (!p) return;
    if (front === '' || isTextTab(front)) p.code?.focus();
    else partOf(front).focus();
    if (!p.el.contains(document.activeElement)) p.el.focus({ preventScroll: true });
  }

  /**
   * What had the keyboard went out of sight, or the layout has it in another pane now (after a
   * reload it waits in the only pane there is until the files are back): it goes to what's in front there.
   */
  function keepKeyboard(): void {
    const active = document.activeElement;
    const gone = (one: Element): boolean => one.getClientRects().length === 0 || (drop.contains(one) && !drop.classList.contains('open'));
    const pane = active && el.contains(active) ? active.closest<HTMLElement>('.pane')?.dataset.pane : undefined;
    const elsewhere = pane !== undefined && pane !== store.get().dock.focus;
    const lost = active === null || active === document.body ? inside : elsewhere || (el.contains(active) && gone(active));
    if (lost) toFront();
  }

  onKeyboard((asked) => {
    // Not while the tabs are looked through with the arrow keys (util/dom.ts arrowKeys).
    if (asked || !document.activeElement?.matches('.dock [role=tab]:focus-visible')) toFront();
  });

  // Esc brings the rest back, unless it's what the keyboard is in that uses it.
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented || !store.get().dock.max) return;
    const { target } = e;
    if (isInEditor(target) || isInTerminal(target) || isInBoard(target) || (target as Element).closest('.modal-backdrop, .popover')) return;
    maximizePane();
  });

  // ---------------------------------------------------------------- dividers

  const drawDividers = createDividers(el, false);
  const drawDropDividers = createDividers(drop, true);

  function createDividers(place: HTMLElement, dropped: boolean): (next: Divider[]) => void {
    const handles: HTMLElement[] = [];
    let now: Divider[] = [];
    return (next) => {
      now = next;
      while (handles.length < next.length) {
        const i = handles.length;
        const handle = createHandle(() => now[i], dropped);
        handles.push(handle);
        place.append(handle);
      }
      for (const handle of handles.splice(next.length)) handle.remove();
      next.forEach((one, i) => {
        put(handles[i], one);
        handles[i].dataset.dir = one.dir;
        handles[i].setAttribute('aria-orientation', one.dir === 'row' ? 'vertical' : 'horizontal');
      });
    };
  }

  function createHandle(divider: () => Divider, dropped: boolean): HTMLElement {
    const handle = h('div', { class: 'divider', attrs: { role: 'separator', tabindex: '0', 'aria-label': 'Resize' } });
    handle.addEventListener('pointerdown', (down) => {
      if (down.button !== 0) return;
      down.preventDefault();
      handle.setPointerCapture(down.pointerId);
      const from: Dock = store.get().dock;
      const one = divider();
      const across = one.dir === 'row';
      document.body.classList.add(across ? 'resizing-x' : 'resizing-y');
      handle.classList.add('active');
      const move = (e: PointerEvent): void =>
        moveDivider(from, one, Math.round(across ? e.clientX - down.clientX : e.clientY - down.clientY), dropped);
      const done = (): void => {
        handle.removeEventListener('pointermove', move);
        document.body.classList.remove('resizing-x', 'resizing-y');
        handle.classList.remove('active');
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('lostpointercapture', done, { once: true });
    });
    handle.addEventListener('mousedown', (e) => e.preventDefault()); // the keyboard stays where it is
    handle.addEventListener('dblclick', () => evenDivider(divider(), dropped));
    handle.addEventListener('keydown', (e) => {
      const by = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[e.key];
      const across = divider().dir === 'row';
      if (!by || across !== (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) return;
      e.preventDefault();
      moveDivider(store.get().dock, divider(), by * ARROW_STEP, dropped);
    });
    return handle;
  }

  let height = 0;
  makeResizable(dropEdge, {
    axis: 'y',
    onStart: () => (height = drop.offsetHeight),
    onDrag: (by) => setDropHeight(height + by),
  });

  // ---------------------------------------------------------------- the room there is

  let drawn: { top: number; barHidden: boolean } | null = null;
  function measure(): void {
    const box = { x: 0, y: 0, w: el.clientWidth, h: el.clientHeight };
    if (box.w === 0) return;
    const scale = Number.parseFloat(document.documentElement.style.getPropertyValue('--ui-scale')) || 1;
    const was = drawn;
    drawn = { top: el.getBoundingClientRect().top, barHidden: store.get().barHidden };
    const before = store.get().dock;
    setDesk({ box, row: Math.round(ROW + (scale - 1) * 19) }, window.innerWidth);
    // The top bar that hides or comes back takes the panes along.
    if (was && was.barHidden !== drawn.barHidden) draw(before, was.top - drawn.top);
    else draw();
  }

  store.select(
    (s) => `${s.settings.editor.uiFont}|${s.settings.editor.uiFontSize}`,
    () => {
      fontChanged();
      measure();
    },
  );
  store.select(
    (s) => s.dock,
    (_, before) => draw(glides() ? before : undefined),
  );
  store.select(tabsKey, drawRows);
  store.select(
    (s) => [s.languages, s.overrides, s.settings.keybindings] as const,
    drawRows,
    (a, b) => a.every((v, i) => v === b[i]),
  );
  document.fonts.addEventListener('loadingdone', () => {
    fontChanged();
    drawRows();
  });
  new ResizeObserver(measure).observe(el);
  initDragging(el);
}

/** A window's edges, then its corners over them. */
const GRIPS: readonly Grip[] = [
  { x: 0, y: -1 },
  { x: 0, y: 1 },
  { x: -1, y: 0 },
  { x: 1, y: 0 },
  { x: -1, y: -1 },
  { x: 1, y: -1 },
  { x: -1, y: 1 },
  { x: 1, y: 1 },
];

/** The panels that are about the current file. */
const RUN_PANELS = new Set<string>([':console', ':input', ':output', ':tests', ':result']);

/** What lies over the page and has the keyboard to itself. */
const OVER = '.modal-backdrop:not(.closing), .popover';

/** What it shows belongs to the tab: made with it, and gone with it. */
const hasOwn = (tab: TabKey): boolean => isFileTab(tab) || isTerminal(tab);

/** The file's tab a pane's code view shows: the one in front, or the last one while another tab lies over it. */
function codeTab(pane: Pane, last: TabKey | null): TabKey | null {
  if (isTextTab(pane.front)) return pane.front as TabKey;
  return last && pane.tabs.includes(last) ? last : null;
}
