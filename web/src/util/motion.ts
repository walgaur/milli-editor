// Small movements that show what came, went or changed its place. The change itself is made at
// once, with the keyboard where it belongs; only then is it shown moving. Nothing waits for
// that. What goes away moves as a copy, as the real one is gone already.
//
// None of it with Settings → Appearance → Animations off, or when the system asks for less
// motion: the page has data-still then (theme/appearance.ts; the CSS for it: base/motion.css).

const EASE = 'cubic-bezier(0.2, 0.7, 0.2, 1)';

/** Whether anything moves. */
export const moves = (): boolean => !document.documentElement.hasAttribute('data-still');

/** Shows `el` going through `frames`, if anything moves. What it ends with is how it is anyway. */
export function animate(
  el: Element,
  frames: PropertyIndexedKeyframes | Keyframe[],
  duration: number,
  more: KeyframeAnimationOptions = {},
): Animation | undefined {
  return moves() ? el.animate(frames, { duration, easing: EASE, ...more }) : undefined;
}

/** To be called just before `el` is removed: a copy of it goes to what `frame` says, where it was. */
export function leave(el: HTMLElement, duration: number, frame: PropertyIndexedKeyframes = { opacity: '0' }): void {
  if (!moves() || !el.isConnected) return;
  const r = el.getBoundingClientRect();
  const copy = el.cloneNode(true) as HTMLElement;
  copy.inert = true;
  copy.setAttribute('aria-hidden', 'true');
  Object.assign(copy.style, {
    position: 'fixed',
    inset: `${r.top}px auto auto ${r.left}px`,
    width: `${el.offsetWidth}px`,
    height: `${el.offsetHeight}px`,
    margin: '0',
    animation: 'none',
    pointerEvents: 'none',
  });
  document.body.append(copy);
  copy.scrollTop = el.scrollTop;
  sendOff(copy, duration, frame);
}

/** Removes a copy once it has gone to `frame`. */
export function sendOff(copy: Element, duration: number, frame: PropertyIndexedKeyframes): void {
  const away = animate(copy, frame, duration);
  if (away) away.onfinish = away.oncancel = () => copy.remove();
  else copy.remove();
}

interface Span {
  x: number;
  w: number;
}

/**
 * The mark under (or behind) what's chosen, a pseudo-element of it as wide as it is but for
 * `inset` at each side, slides over from where it was.
 */
export function slideMark(chosen: Element, mark: '::before' | '::after', from: Span, to: Span, inset = 0): void {
  const width = Math.max(1, to.w - 2 * inset);
  animate(
    chosen,
    {
      translate: [`${from.x - to.x}px`, '0'],
      scale: [`${Math.max(1, from.w - 2 * inset) / width} 1`, '1'],
      transformOrigin: ['0 50%', '0 50%'],
    },
    170,
    { pseudoElement: mark },
  );
}

/** Keeps the mark of a few choices (`.segment`s, or a list's rows) sliding from one to the next. */
export function slidingChoice(): (chosen: HTMLElement | undefined) => void {
  let last: HTMLElement | undefined;
  return (chosen) => {
    const was = last;
    last = chosen;
    if (!was || !chosen || was === chosen || !was.isConnected || !moves()) return;
    const [from, to] = [was.getBoundingClientRect(), chosen.getBoundingClientRect()];
    if (from.width === 0 || to.width === 0) return;
    animate(
      chosen,
      {
        translate: [`${from.x - to.x}px ${from.y - to.y}px`, '0 0'],
        scale: [`${from.width / to.width} ${from.height / to.height}`, '1 1'],
        transformOrigin: ['0 0', '0 0'],
      },
      170,
      { pseudoElement: '::before' },
    );
  };
}

/** Makes a change that folds or opens one of `list`'s children: those below slide to their new place. */
export function slideRest(list: Element | null, change: () => void): void {
  const was = moves() && list ? [...list.children].map((el) => ({ el, y: el.getBoundingClientRect().y })) : [];
  change();
  for (const { el, y } of was) {
    const by = y - el.getBoundingClientRect().y;
    if (Math.abs(by) >= 1) animate(el, { translate: [`0 ${by}px`, '0 0'] }, 150);
  }
}

/** One thing has taken another's place. */
export const swapped = (el: Element): void => void animate(el, { opacity: ['0', '1'] }, 90);

/** Makes a change to all the page's colours, which fades over where the browser can do that. */
export function fadeOver(change: () => void): void {
  if (moves() && document.startViewTransition) document.startViewTransition(change);
  else change();
}
