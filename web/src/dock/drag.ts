// Dragging, on the page: a tab, a whole pane by its row, a file from Files, and Output or a
// case's result out of the panel that holds it. While it's held, an outline shows where it would
// land, or the tabs of a row make room (the rules are in aim.ts). Nothing moves before it's let
// go, except a window, which is carried along. Esc puts it back.
import { store } from '../state/appState';
import { openFileAt } from '../state/codeFiles';
import { aimAt, canArrange, dropHeld, windowHeld, windowsNow } from '../state/dock';
import { h } from '../util/dom';
import { animate, moves, sendOff } from '../util/motion';
import type { Held, TabRows, Target } from './aim';
import type { PaneId, Rect, TabKey } from './layout';
import { paneOf, shownTabs } from './moves';
import { PANELS, type PanelId } from './panels';

/** A press this far from where it began is a drag. */
const LIFT = 5;
/** How wide a place is made for what has no tab yet. */
const NEW_TAB = 110;

interface Grabbed extends Held {
  /** A file from Files, by its path: it gets a tab where it's dropped. */
  path?: string;
  /** What's shown at the pointer. */
  label: string;
}

/** Stands for a file that has no tab yet, while it's aimed. */
const NEW_FILE: TabKey = 'f0';

export function initDragging(dock: HTMLElement): void {
  const mark = h('div', { class: 'drop-mark', attrs: { 'aria-hidden': 'true' } });

  dock.addEventListener('pointerdown', (down) => {
    if (down.button !== 0 || down.pointerType === 'touch' || !canArrange()) return;
    const grabbed = grab(down.target as Element, down);
    if (grabbed) waitForLift(down, grabbed);
  });

  // A press on what can be dragged selects no text (what a file is called aside, while it's renamed).
  dock.addEventListener('mousedown', (e) => {
    const at = e.target as Element;
    if (at.closest('[data-drags]') && !at.closest('button, .selectable')) e.preventDefault();
  });

  /** What a press there takes hold of. */
  function grab(at: Element, { clientX, clientY }: PointerEvent): Grabbed | null {
    const button = at.closest('button, input, textarea');
    if (button && !button.matches('[data-drags]')) return null;
    const part = at.closest<HTMLElement>('[data-drags]');
    if (part && !at.closest('.selectable')) {
      const tab = part.dataset.drags as TabKey;
      if (paneOf(store.get().dock, tab)) return null; // it has a place of its own: its tab is dragged
      const r = part.getBoundingClientRect();
      return one(tab, '', { x: Math.min(40, clientX - r.x), y: 14 }, NEW_TAB, PANELS[tab.slice(1) as PanelId].title);
    }
    const file = at.closest<HTMLElement>('.tree-row[data-path]:not([aria-expanded])');
    if (file) {
      const path = file.dataset.path as string;
      return { ...one(NEW_FILE, '', { x: 20, y: 14 }, NEW_TAB, path.slice(path.lastIndexOf('/') + 1)), path };
    }
    const row = at.closest<HTMLElement>('.pane-row');
    const pane = row?.closest<HTMLElement>('.pane')?.dataset.pane as PaneId | undefined;
    if (!pane) return null;
    const { dock: d } = store.get();
    const el = at.closest<HTMLElement>('[role=tab]');
    const tab = el?.dataset.tab as TabKey | undefined;
    const r = (el ?? row)?.getBoundingClientRect() as DOMRect;
    const grip = { x: clientX - r.x, y: clientY - r.y };
    if (el && tab) return one(tab, pane, grip, r.width, nameOf(el));
    const tabs = shownTabs(d, pane);
    const front = d.panes[pane].front;
    if (front === '') return null;
    const names = [...(row?.querySelectorAll<HTMLElement>('[role=tab]') ?? [])];
    const width = names.reduce((w, t) => w + t.offsetWidth + 2, 0);
    return { tabs, front, from: pane, grip, width, label: names.map(nameOf).join(', ') };
  }

  const one = (tab: TabKey, from: PaneId | '', grip: Held['grip'], width: number, label: string): Grabbed => ({
    tabs: [tab],
    front: tab,
    from,
    grip,
    width,
    label,
  });

  function waitForLift(down: PointerEvent, held: Grabbed): void {
    const move = (e: PointerEvent): void => {
      if (e.pointerId !== down.pointerId || Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < LIFT) return;
      stop();
      carry(held, e);
    };
    const stop = (): void => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
  }

  /** From the lift until it's let go. */
  function carry(held: Grabbed, first: PointerEvent): void {
    let at = { x: first.clientX, y: first.clientY };
    let free = first.shiftKey;
    let to: Target | null = null;
    let origin = dock.getBoundingClientRect();
    let rows = rowsOf(dock, origin);
    let drawing = 0;
    let ended = false;
    const ghost = h('div', { class: 'drag-ghost', attrs: { 'aria-hidden': 'true' } }); // (the last one may still be on its way)
    const own = windowHeld(held);
    const carried = own ? dock.querySelector<HTMLElement>(`.pane[data-pane="${own}"]`) : null;
    dock.setPointerCapture(first.pointerId);
    document.body.classList.add('dragging');
    for (const k of held.tabs) tabOf(k)?.classList.add('held');
    ghost.textContent = held.label;
    dock.append(mark);
    document.body.append(ghost);
    carried?.classList.add('carried');

    function draw(): void {
      drawing = 0;
      to = aimAt(held, { x: at.x - origin.x, y: at.y - origin.y }, rows, free);
      // A window is carried itself: no outline where it would be.
      const rect = to?.kind === 'join' && to.at !== undefined ? undefined : to?.rect;
      const moves = carried !== null && to?.kind === 'float';
      mark.hidden = !rect || moves;
      mark.classList.toggle('free', to?.kind === 'float');
      if (rect) setRect(mark, rect);
      if (carried && to?.kind === 'float') setRect(carried, to.rect);
      ghost.hidden = moves;
      ghost.style.translate = `${at.x + 12}px ${at.y + 10}px`;
      makeRoom(to);
    }

    /** The tabs of the row it would go into move apart, and those of its own close up. */
    function makeRoom(target: Target | null): void {
      for (const [pane, row] of rows) {
        const own = pane === held.from;
        const was = own ? row.findIndex((t) => held.tabs.includes(t.tab)) : -1;
        const into = target?.kind === 'join' && target.pane === pane ? target.at : undefined;
        listOf(pane)?.style.setProperty('padding-right', into === undefined || own ? '' : `${held.width + 2}px`);
        let place = 0;
        row.forEach((t, i) => {
          if (held.tabs.includes(t.tab)) return;
          const by = (into !== undefined && place >= into ? held.width + 2 : 0) - (own && i > was ? held.width + 2 : 0);
          place++;
          const el = tabOf(t.tab, pane);
          if (el) el.style.transform = by === 0 ? '' : `translateX(${by}px)`;
        });
      }
    }

    const soon = (): void => {
      drawing ||= requestAnimationFrame(draw);
    };
    const move = (e: PointerEvent): void => {
      at = { x: e.clientX, y: e.clientY };
      free = e.shiftKey;
      soon();
    };
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Shift') {
        free = e.type === 'keydown';
        soon();
      } else if (e.key === 'Escape' && e.type === 'keydown') done(false);
      // Nothing else is done with the keyboard while something's held.
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    const up = (e: PointerEvent): void => {
      at = { x: e.clientX, y: e.clientY };
      free = e.shiftKey;
      draw();
      done(true);
    };
    const lost = (): void => done(false);
    // A program's output, or a shell that ends, can change the panes meanwhile.
    const stopWatching = store.select(
      (s) => s.dock,
      (now, before) => {
        if (before === undefined || ended) return;
        if (held.from !== '' && !held.tabs.every((k) => paneOf(now, k) === held.from)) return done(false);
        origin = dock.getBoundingClientRect();
        queueMicrotask(() => {
          rows = rowsOf(dock, origin);
          soon();
        });
      },
    );

    function done(drop: boolean): void {
      if (ended) return;
      ended = true;
      stopWatching();
      cancelAnimationFrame(drawing);
      for (const [type, listener] of listeners) window.removeEventListener(type, listener as EventListener, true);
      dock.removeEventListener('lostpointercapture', lost);
      if (dock.hasPointerCapture(first.pointerId)) dock.releasePointerCapture(first.pointerId);
      // Dropped while everything's still where it's seen: it goes on from there (dock/motion.ts).
      const dropped = drop && to !== null;
      if (dropped && to && held.path === undefined) dropHeld(held, to);
      document.body.classList.remove('dragging');
      for (const el of dock.querySelectorAll<HTMLElement>('[role=tab]')) {
        el.classList.remove('held');
        if (!dropped && el.style.transform) animate(el, { transform: [el.style.transform, 'none'] }, 120);
        el.style.transform = '';
      }
      for (const pane of rows.keys()) listOf(pane)?.style.removeProperty('padding-right');
      mark.remove();
      land(dropped);
      if (carried) {
        carried.classList.remove('carried');
        const at = own && windowsNow().get(own);
        if (at && dropped) setRect(carried, at);
        else if (at) putBack(carried, at);
      }
      if (dropped && to && held.path !== undefined) void openFileAt(held.path, held, to);
    }

    /** What's in the hand goes to its tab, or back to where it was taken, and fades into it. */
    function land(dropped: boolean): void {
      const tab = tabOf(held.front);
      // (A file from Files has no tab yet.)
      if (ghost.hidden || !moves() || (dropped && !tab)) {
        ghost.remove();
        return;
      }
      const r = tab?.getBoundingClientRect();
      const there = r && r.width > 0 ? `${r.x}px ${r.y}px` : `${first.clientX}px ${first.clientY}px`;
      const ms = dropped ? 150 : 180;
      if (tab) animate(tab, { opacity: ['0', '0', '1'], offset: [0, 0.5, 1] }, ms);
      ghost.style.animation = 'none';
      sendOff(ghost, ms, { translate: [ghost.style.translate, there], opacity: ['1', '1', '0'] });
    }

    /** A window that was carried goes back. */
    function putBack(window: HTMLElement, at: Rect): void {
      const by = `${Number.parseFloat(window.style.left) - at.x}px ${Number.parseFloat(window.style.top) - at.y}px`;
      setRect(window, at);
      animate(window, { translate: [by, '0 0'] }, 180);
    }

    const listeners: [string, (e: never) => void][] = [
      ['pointermove', move],
      ['pointerup', up],
      ['pointercancel', lost],
      ['blur', (e: Event) => e.target === window && lost()],
      ['keydown', key],
      ['keyup', key],
    ];
    for (const [type, listener] of listeners) window.addEventListener(type, listener as EventListener, true);
    dock.addEventListener('lostpointercapture', lost);
    draw();
  }

  function listOf(pane: PaneId): HTMLElement | null {
    return dock.querySelector(`.pane[data-pane="${pane}"] .tab-list`);
  }

  function tabOf(tab: TabKey, pane?: PaneId): HTMLElement | null {
    const inside = pane ? `.pane[data-pane="${pane}"] ` : '';
    return dock.querySelector(`${inside}[role=tab][data-tab="${CSS.escape(tab)}"]`);
  }
}

const nameOf = (tab: HTMLElement): string => tab.querySelector('.tab-name, .panel-name')?.textContent ?? '';

function setRect(el: HTMLElement, r: Rect): void {
  el.style.left = `${r.x}px`;
  el.style.top = `${r.y}px`;
  el.style.width = `${r.w}px`;
  el.style.height = `${r.h}px`;
}

/** Where every tab is that can be seen, measured once: nothing moves while something's held. */
function rowsOf(dock: HTMLElement, origin: DOMRect): TabRows {
  const rows = new Map<PaneId, { tab: TabKey; x: number; w: number }[]>();
  for (const pane of dock.querySelectorAll<HTMLElement>('.pane:not([hidden])')) {
    const tabs = [...pane.querySelectorAll<HTMLElement>(':scope > .pane-row [role=tab]')].map((el) => {
      const moved = new DOMMatrix(getComputedStyle(el).transform).m41;
      const r = el.getBoundingClientRect();
      return { tab: el.dataset.tab as TabKey, x: r.x - origin.x - moved, w: r.width };
    });
    rows.set(pane.dataset.pane as PaneId, tabs);
  }
  return rows;
}
