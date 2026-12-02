// One palette-style box (quick settings, quick open) at a time: opening one closes the other.
let current: (() => void) | null = null;

/** Registers an opening palette (closing whichever was open) with its close function. */
export function claimPalette(close: () => void): void {
  const previous = current;
  current = close;
  if (previous && previous !== close) previous();
}

/** A palette closed itself. */
export function releasePalette(close: () => void): void {
  if (current === close) current = null;
}
