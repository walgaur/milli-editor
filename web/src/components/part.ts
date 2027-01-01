// What every panel is to the place it's shown in: an element, and how to tell it things.

/** A panel's content. It's made the first time it's shown, and kept. */
export interface PartView {
  el: HTMLElement;
  /** Puts the keyboard where you'd want it there. */
  focus(): void;
  /** It can be seen, or no longer: what it shows is loaded and drawn only while it can. */
  shown?(visible: boolean): void;
  /** It was put somewhere else or has a new size (for what measures its place by itself). */
  moved?(): void;
  /** Its own buttons, for the right end of its heading. */
  buttons?: HTMLElement;
  /** Where the panel goes that is a part of this one (dock/panels.ts partOf), while it has no place of its own. */
  slot?: HTMLElement;
}

/** Puts a part into another place; the keyboard stays in it, and what's scrolled stays so. */
export function adopt(place: Element, el: HTMLElement): void {
  if (el.parentElement === place) return;
  if (!el.isConnected) {
    place.append(el);
    return;
  }
  // A move loses the scroll positions, moveBefore's too.
  const scrolled = [el, ...el.querySelectorAll<HTMLElement>('*')].flatMap((one) =>
    one.scrollTop || one.scrollLeft ? [{ one, top: one.scrollTop, left: one.scrollLeft }] : [],
  );
  const focused = el.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null;
  if ('moveBefore' in place && place.isConnected) place.moveBefore(el, null);
  else {
    place.append(el);
    focused?.focus({ preventScroll: true });
  }
  for (const { one, top, left } of scrolled) one.scrollTo(left, top);
}
