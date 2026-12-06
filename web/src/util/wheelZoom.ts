import { isMac } from './dom';

/** Wheel distance (px) per font-size step. */
const STEP = 60;

/**
 * Ctrl+wheel (and trackpad pinch, which arrives as Ctrl+wheel) over `el` calls `change`
 * with +1 or -1 per step, instead of zooming the page or scrolling.
 */
export function onWheelZoom(el: HTMLElement, change: (delta: 1 | -1) => void): void {
  let accum = 0;
  let reset: ReturnType<typeof setTimeout> | undefined;
  el.addEventListener(
    'wheel',
    (e) => {
      if (!e.ctrlKey && !(isMac() && e.metaKey)) return;
      e.preventDefault(); // no page zoom
      e.stopPropagation(); // no scrolling underneath
      accum += e.deltaMode === WheelEvent.DOM_DELTA_LINE ? e.deltaY * 33 : e.deltaY;
      clearTimeout(reset);
      reset = setTimeout(() => (accum = 0), 300);
      while (Math.abs(accum) >= STEP) {
        const up = accum < 0;
        change(up ? 1 : -1);
        accum += up ? STEP : -STEP;
      }
    },
    { passive: false, capture: true },
  );
}
