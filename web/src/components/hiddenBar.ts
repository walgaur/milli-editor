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

/** How near the edge the pointer has to be, and for how long; and how long the bar stays after it. */
const EDGE = 8;
const REST_MS = 200;
const STAY_MS = 250;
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
  const inUse = (): boolean => bar.querySelector('[aria-expanded="true"]') !== null || document.querySelector('.context-menu') !== null;

  const handle = h('button', { class: 'bar-handle', attrs: { type: 'button' }, on: { click: () => setBarHidden(false) } });
  app.append(handle);

  function stopComing(): void {
    clearTimeout(coming);
    coming = undefined;
  }
  function stay(): void {
    clearTimeout(going);
    going = undefined;
  }
  function comeOut(): void {
    stopComing();
    stay();
    if (isHidden()) app.classList.add('bar-out');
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
    app.classList.remove('bar-out');
    if (inside && isHidden()) focusFront();
  }

  function apply(): void {
    const on = store.get().barHidden && wide.matches;
    if (on === isHidden()) return;
    app.classList.toggle('bar-hidden', on);
    stopComing();
    goBack();
    changed();
  }
  store.select((s) => s.barHidden, apply);
  wide.addEventListener('change', apply);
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
      else coming ??= setTimeout(comeOut, REST_MS);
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
    comeOut();
    if (isHidden()) goSoon();
  };
}
