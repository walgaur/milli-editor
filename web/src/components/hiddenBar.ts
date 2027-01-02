// The top bar while it's hidden: it comes over the panes while the pointer is at the window's top
// edge, and goes again after it. A small handle there shows it for good. It never comes while a
// mouse button is down: something is being dragged or selected then.
import { store } from '../state/appState';
import { isInBoard } from '../state/board';
import { focusFront, setBarHidden } from '../state/dock';
import { isInEditor } from '../state/editorBridge';
import { withShortcut } from '../state/keybindings';
import { isInTerminal } from '../state/terminal';
import { h } from '../util/dom';
import { animate, leave } from '../util/motion';

/** How near the edge the pointer has to be, and for how long; and how long the bar stays after it. */
const EDGE = 8;
const REST_MS = 200;
const STAY_MS = 250;
/** As the panes take to follow it (dock/motion.ts). */
const SLIDE_MS = 170;
/** In a narrow window the bar is always there (state/dock.ts NARROW). */
const WIDE = '(min-width: 760px)';

/**
 * Hides and shows `bar`, the first thing in `app`, and says so to `changed`. What's returned
 * brings it out for a moment.
 */
export function hiddenBar(app: HTMLElement, bar: HTMLElement, changed: () => void): () => void {
  const wide = window.matchMedia(WIDE);
  let coming: ReturnType<typeof setTimeout> | undefined;
  let going: ReturnType<typeof setTimeout> | undefined;
  const isHidden = (): boolean => app.classList.contains('bar-hidden');
  const isOut = (): boolean => app.classList.contains('bar-out');
  /** A menu of it is open. */
  const inUse = (): boolean =>
    bar.querySelector('[aria-expanded="true"]') !== null || document.querySelector('.context-menu:not([inert])') !== null;

  const handle = h('button', { class: 'bar-handle', attrs: { type: 'button' }, on: { click: () => setBarHidden(false) } });
  app.append(handle);

  const ABOVE = '0 -100%';
  const slideIn = (ms: number): void => void animate(bar, { translate: [ABOVE, '0 0'] }, ms);
  const slideOut = (ms: number): void => leave(bar, ms, { translate: ABOVE });

  function stopComing(): void {
    clearTimeout(coming);
    coming = undefined;
  }
  function stay(): void {
    clearTimeout(going);
    going = undefined;
  }
  function comeOut(slides = true): void {
    stopComing();
    stay();
    if (!isHidden() || isOut()) return;
    app.classList.add('bar-out');
    if (slides) slideIn(110);
  }
  function goSoon(): void {
    going ??= setTimeout(() => {
      going = undefined;
      if (inUse()) goSoon();
      else goBack();
    }, STAY_MS);
  }
  function goBack(): void {
    stay();
    const inside = bar.contains(document.activeElement);
    if (isOut() && isHidden()) slideOut(110);
    app.classList.remove('bar-out');
    if (inside && isHidden()) focusFront();
  }

  function apply(slides: boolean): void {
    const on = store.get().barHidden && wide.matches;
    if (on === isHidden()) return;
    stopComing();
    if (slides && on) slideOut(SLIDE_MS);
    else if (slides && !isOut()) slideIn(SLIDE_MS);
    app.classList.toggle('bar-hidden', on);
    goBack();
    changed();
  }
  store.select(
    (s) => s.barHidden,
    (_, before) => apply(before !== undefined),
  );
  wide.addEventListener('change', () => apply(false));
  store.select(
    (s) => s.settings.keybindings,
    () => {
      handle.title = withShortcut('Show the top bar', 'toggleBar');
      handle.setAttribute('aria-label', 'Show the top bar');
    },
  );

  window.addEventListener(
    'pointermove',
    (e) => {
      if (!isHidden() || e.pointerType === 'touch') return;
      const atEdge = e.clientY < EDGE;
      if (isOut()) {
        if (atEdge || bar.contains(e.target as Node)) stay();
        else goSoon();
      } else if (!atEdge || e.buttons !== 0) stopComing();
      else coming ??= setTimeout(() => comeOut(), REST_MS);
    },
    { capture: true, passive: true },
  );
  document.documentElement.addEventListener('pointerleave', () => {
    stopComing();
    if (isOut()) goSoon();
  });
  window.addEventListener(
    'pointerdown',
    (e) => {
      stopComing();
      if (!isHidden() || handle.contains(e.target as Node)) return;
      if (!isOut()) {
        if (e.clientY < EDGE && e.button === 0) comeOut();
      } else if (!bar.contains(e.target as Node) && !inUse()) goBack();
    },
    { capture: true },
  );
  // Escape puts it away, and still reaches the editor, the terminal or the board.
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.key !== 'Escape' || !isOut() || inUse()) return;
      goBack();
      if (!isInEditor(e.target) && !isInTerminal(e.target) && !isInBoard(e.target)) e.preventDefault();
    },
    { capture: true },
  );

  return () => {
    comeOut(false); // a menu is placed at one of its buttons right after this
    if (isHidden()) goSoon();
  };
}
