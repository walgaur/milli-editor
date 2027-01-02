// A list on the page that's kept, not drawn anew: what stays in it keeps its element, and so
// its focus, its hover, its place under a finger and its animation.

/** One item's element, and how it follows the item. */
export interface Kept<T> {
  el: HTMLElement;
  /** Called when it's new, and at every change of the list. */
  update?(item: T): void;
  /** Its item has gone: its element goes right after this. */
  removed?(): void;
}

/**
 * Keeps `parent`'s children in step with a list: returns what shows a new version of it.
 * `key` tells items apart (each has its own); `parent` holds nothing else.
 */
export function keyedList<T>(
  parent: Element,
  key: (item: T) => string | number,
  create: (item: T) => Kept<T>,
): (items: readonly T[]) => void {
  const kept = new Map<string | number, Kept<T>>();
  return (items) => {
    const keys = new Set(items.map(key));
    for (const [k, one] of kept) {
      if (keys.has(k)) continue;
      kept.delete(k);
      one.removed?.();
      one.el.remove();
    }
    // Only what isn't in its place is put there: moving an element takes its focus away and
    // starts its animation again.
    let at = parent.firstElementChild;
    for (const item of items) {
      const k = key(item);
      let one = kept.get(k);
      if (!one) {
        one = create(item);
        kept.set(k, one);
      }
      one.update?.(item);
      if (one.el === at) at = at.nextElementSibling;
      else parent.insertBefore(one.el, at);
    }
  };
}
