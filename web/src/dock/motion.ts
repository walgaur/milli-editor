// The panes' and tabs' movements (util/motion.ts): each glides from where it was to where it is.
// Only its place on screen is moved back and let go; its size is the new one from the start, so
// an editor or a terminal is laid out once. A pane that grew is uncovered from its old size on,
// and behind one that got smaller an empty card of the old size draws back.
import { h as make } from '../util/dom';
import { animate, moves, sendOff, slideMark } from '../util/motion';
import type { PaneId, Rect, TabKey } from './layout';

/** A pane as it's seen: where, and on what. */
export interface Seen {
  el: HTMLElement;
  rect: Rect;
  /** It lies over the others. */
  floating: boolean;
  /** It fills the window. */
  max: boolean;
  /** Its tabs, by where they are in it. None when it's folded. */
  tabs: Map<TabKey, { x: number; w: number }>;
  front: TabKey | '';
}

export type View = Map<PaneId, Seen>;

const GLIDE = 170;
/** How far a new pane comes. */
const COMES = 14;
/** What a clip leaves of a pane's shadow. */
const ROOM = 40;

/** Reads from the page where a pane is and its tabs are. What's being dragged is where it's held. */
export function seen(el: HTMLElement, floating: boolean, max: boolean, front: TabKey | ''): Seen {
  const { left, top, width, height } = el.style;
  const rect = { x: Number.parseFloat(left), y: Number.parseFloat(top), w: Number.parseFloat(width), h: Number.parseFloat(height) };
  const tabs: Seen['tabs'] = new Map();
  const list = el.querySelector<HTMLElement>(':scope > .pane-row > .tab-list');
  if (list && !el.dataset.folded) {
    const scrolled = list.scrollLeft;
    for (const tab of list.children) {
      if (!(tab instanceof HTMLElement) || !tab.dataset.tab) continue;
      const moved = Number.parseFloat(tab.style.transform.slice('translateX('.length)) || 0;
      tabs.set(tab.dataset.tab as TabKey, { x: tab.offsetLeft - scrolled + moved, w: tab.offsetWidth });
    }
  }
  return { el, rect, floating, max, tabs, front };
}

/** Shows how the panes in `dock` came from `was` to `now`. */
export function createGliding(dock: HTMLElement): { run(was: View, now: View): void; stop(): void } {
  let running: Animation[] = [];
  let cards: HTMLElement[] = [];

  /** All of it is where it belongs. */
  function stop(): void {
    for (const one of running) one.cancel();
    for (const card of cards) card.remove();
    running = [];
    cards = [];
  }

  const start = (...args: Parameters<typeof animate>): void => {
    const one = animate(...args);
    if (one) running.push(one);
  };

  /** An empty card, in place of a pane that isn't there (any more, or that big). */
  function card({ el, floating }: Seen, r: Rect, parent: Element): HTMLElement {
    const one = make('div', { class: `card pane-card${floating ? ' floating' : ''}`, attrs: { 'aria-hidden': 'true' } });
    Object.assign(one.style, {
      background: getComputedStyle(el).backgroundColor,
      left: `${r.x}px`,
      top: `${r.y}px`,
      width: `${r.w}px`,
      height: `${r.h}px`,
      zIndex: el.style.zIndex,
    });
    parent.prepend(one); // under the panes
    cards.push(one);
    return one;
  }

  function glide(a: Seen, b: Seen): void {
    const by = `${a.rect.x - b.rect.x}px ${a.rect.y - b.rect.y}px`;
    const w = b.rect.w - a.rect.w;
    const h = b.rect.h - a.rect.h;
    const radius = 'round var(--radius-card)';
    const frames: PropertyIndexedKeyframes = { translate: [by, '0 0'] };
    if (w > 0 || h > 0) {
      const cut = (part: number): string =>
        `inset(-${ROOM}px ${w > 0 ? w * part : -ROOM}px ${h > 0 ? h * part : -ROOM}px -${ROOM}px ${radius})`;
      frames.clipPath = [cut(1), cut(0)];
    }
    if (a.max || b.max) frames.zIndex = ['var(--z-carried)', 'var(--z-carried)'];
    start(b.el, frames, GLIDE);
    if (w >= 0 && h >= 0) return;
    const old = { x: b.rect.x, y: b.rect.y, w: Math.max(a.rect.w, b.rect.w), h: Math.max(a.rect.h, b.rect.h) };
    const behind = card(b, old, b.el.parentElement ?? dock);
    if (a.max) behind.style.zIndex = 'var(--z-floating)';
    const left = `inset(0 ${old.w - b.rect.w}px ${old.h - b.rect.h}px 0 ${radius})`;
    const whole = `inset(0 ${old.w - a.rect.w}px ${old.h - a.rect.h}px 0 ${radius})`;
    sendOff(behind, GLIDE, { translate: [by, '0 0'], clipPath: [whole, left] });
  }

  /** A new one comes from the side it's on. */
  function come(b: Seen): void {
    if (b.floating) {
      start(b.el, { opacity: ['0', '1'], scale: ['0.97', '1'] }, 150);
      return;
    }
    const x = (b.rect.x + b.rect.w / 2) / (dock.clientWidth || 1) - 0.5;
    const y = (b.rect.y + b.rect.h / 2) / (dock.clientHeight || 1) - 0.5;
    const by = Math.abs(x) >= Math.abs(y) ? `${Math.sign(x) * COMES}px 0` : `0 ${Math.sign(y) * COMES}px`;
    start(b.el, { opacity: ['0', '1'], translate: [by, '0 0'] }, 150);
  }

  function go(a: Seen): void {
    sendOff(card(a, a.rect, dock), a.floating ? 100 : 110, { opacity: ['1', '0'], ...(a.floating ? { scale: ['1', '0.98'] } : {}) });
  }

  function rowOf(a: Seen, b: Seen): void {
    const front = a.front && a.tabs.get(a.front);
    for (const el of b.el.querySelectorAll<HTMLElement>(':scope > .pane-row > .tab-list > [data-tab]')) {
      const tab = el.dataset.tab as TabKey;
      const [from, to] = [a.tabs.get(tab), b.tabs.get(tab)];
      if (!to || a.tabs.size === 0) continue;
      if (!from) start(el, { opacity: ['0', '1'], scale: ['0.94', '1'] }, 140);
      else if (Math.abs(from.x - to.x) >= 1) start(el, { translate: [`${from.x - to.x}px`, '0'] }, 150);
      if (tab !== b.front || tab === a.front || !front) continue;
      const file = el.classList.contains('tab');
      slideMark(el, file ? '::after' : '::before', front, { x: (from ?? to).x, w: to.w }, file ? 10 : 0);
    }
  }

  const moved = (a: Rect, b: Rect): boolean => a.x !== b.x || a.y !== b.y || a.w !== b.w || a.h !== b.h;

  return {
    stop,
    run(was, now) {
      if (!moves()) return;
      // (Another glide goes on when this is only about tabs, or the keyboard.)
      if (was.size !== now.size || [...now].some(([id, b]) => !was.has(id) || moved((was.get(id) as Seen).rect, b.rect))) stop();
      const back = [...was.values()].some((a) => a.max);
      let any = false;
      for (const [id, b] of now) {
        const a = was.get(id);
        if (!a) {
          if (back) continue; // behind one that gets smaller again, the others are just there
          come(b);
          any = true;
          continue;
        }
        rowOf(a, b);
        if (!moved(a.rect, b.rect)) continue;
        glide(a, b);
        any = true;
      }
      for (const [id, a] of was) {
        if (now.has(id)) continue;
        any = true;
        go(a);
      }
      if (any) for (const handle of dock.querySelectorAll('.divider')) start(handle, { opacity: [0, 0, 1], offset: [0, 0.6, 1] }, 220);
    },
  };
}
