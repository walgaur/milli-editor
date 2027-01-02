// Floating surfaces over the page (the menus, the status bar's panels, the timer): one place
// for how they open and close, so they all behave the same. A press outside closes one (a
// press on the button it belongs to doesn't: that button's click toggles it), Escape closes
// it and puts focus back, and menus also close when the window resizes, loses focus or
// scrolls.
import { leave } from './motion';

/** How a floating surface was closed. */
export type CloseReason = 'escape' | 'outside' | 'window' | 'code';

export interface FloatingOptions {
  /** The button it belongs to: marked expanded while open, and given focus back on Escape. */
  anchor?: HTMLElement;
  /** What belongs to it on the page: a press on it doesn't close it either. */
  within?: HTMLElement;
  /** Close when the window resizes or loses focus, and when anything scrolls (menus). */
  closeOnWindowChange?: boolean;
  /** Puts it in place: as it opens, and again whenever the window resizes (panels). */
  place?(): void;
  /** Other keys while it's open (e.g. arrows in a menu), seen before the page sees them. */
  onKey?(e: KeyboardEvent): void;
  /** Just before it closes (while focus is still where it was in it). */
  beforeClose?(reason: CloseReason): void;
  /** After it closed, however that happened. */
  onClose?(reason: CloseReason): void;
}

export interface Floating {
  readonly el: HTMLElement;
  close(): void;
}

/** Shows `el` over the page (appended to the body) until it's closed. */
export function openFloating(el: HTMLElement, opts: FloatingOptions = {}): Floating {
  const { anchor, within } = opts;
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  let open = true;

  const close = (reason: CloseReason): void => {
    if (!open) return;
    open = false;
    opts.beforeClose?.(reason);
    document.removeEventListener('pointerdown', onPointer, true);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('blur', onWindow);
    window.removeEventListener('resize', onWindow);
    document.removeEventListener('scroll', onWindow, true);
    window.removeEventListener('resize', onResize);
    const hadFocus = el.contains(document.activeElement);
    leave(el, 80);
    el.remove();
    anchor?.setAttribute('aria-expanded', 'false');
    // Escape (or focus left behind in it): back to the button, or where focus was before.
    if (reason === 'escape' || (hadFocus && document.activeElement === document.body)) {
      const back = anchor ?? opener;
      if (back?.isConnected) back.focus({ preventScroll: true });
    }
    opts.onClose?.(reason);
  };
  const onPointer = (e: PointerEvent): void => {
    const target = e.target as Node;
    if (!el.contains(target) && !anchor?.contains(target) && !within?.contains(target)) close('outside');
  };
  const onKey = (e: KeyboardEvent): void => {
    if (e.target instanceof Element && e.target.matches('.name-box')) return; // a name being typed has the keys
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close('escape');
    } else {
      opts.onKey?.(e);
    }
  };
  const onResize = (): void => opts.place?.();
  const onWindow = (e: Event): void => {
    // Its own scrolling (a long list in a menu) isn't the page moving under it.
    if (e.type === 'scroll' && e.target instanceof Node && el.contains(e.target)) return;
    close('window');
  };

  document.body.append(el);
  opts.place?.();
  if (opts.place) window.addEventListener('resize', onResize);
  anchor?.setAttribute('aria-expanded', 'true');
  document.addEventListener('pointerdown', onPointer, true);
  document.addEventListener('keydown', onKey, true);
  if (opts.closeOnWindowChange) {
    window.addEventListener('blur', onWindow);
    window.addEventListener('resize', onWindow);
    document.addEventListener('scroll', onWindow, true);
  }
  return { el, close: () => close('code') };
}

/** Places `el` at a point (a right-click), kept inside the window. */
export function placeAt(el: HTMLElement, x: number, y: number): void {
  const [left, top] = [Math.min(x, window.innerWidth - el.offsetWidth - 4), Math.min(y, window.innerHeight - el.offsetHeight - 4)];
  el.style.left = `${Math.max(4, left)}px`;
  el.style.top = `${Math.max(4, top)}px`;
  el.style.transformOrigin = `${left < x ? 'right' : 'left'} ${top < y ? 'bottom' : 'top'}`; // it comes out of that point
}

/**
 * Places `el` above or below `anchor`: its left edge on the anchor's (`start`) or its right
 * edge on the anchor's (`end`), kept inside the window. Above, it's held by its bottom edge,
 * so it grows upwards as its content changes.
 */
export function placeNear(el: HTMLElement, anchor: HTMLElement, side: 'above' | 'below', align: 'start' | 'end', gap = 6): void {
  const a = anchor.getBoundingClientRect();
  for (const p of ['left', 'right', 'top', 'bottom'] as const) el.style[p] = '';
  if (align === 'start') el.style.left = `${Math.max(8, Math.min(a.left, window.innerWidth - el.offsetWidth - 8))}px`;
  else el.style.right = `${Math.max(8, Math.min(window.innerWidth - a.right, window.innerWidth - el.offsetWidth - 8))}px`;
  if (side === 'below') el.style.top = `${a.bottom + gap}px`;
  else el.style.bottom = `${window.innerHeight - a.top + gap}px`;
  el.style.transformOrigin = `${align === 'start' ? 'left' : 'right'} ${side === 'below' ? 'top' : 'bottom'}`; // the corner at it
  el.style.setProperty('--rise', side === 'below' ? '-3px' : '3px');
}
