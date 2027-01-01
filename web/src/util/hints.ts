// Milli's own hints, in place of the browser's tooltips: one small box for the whole page.
// What has a `title` gets one without knowing about it. While the pointer is on such an
// element its title is blank (an empty one, so that the browser doesn't show the title of
// what's around it either), and it has it back once the pointer has left.
import { h } from './dom';

/** How long the pointer rests on something before its hint shows. */
const WAIT_MS = 480;
/** Going from one to the next within this time, the next one's shows at once. */
const GRACE_MS = 300;
/** How often a hint checks that what it belongs to is still there. */
const CHECK_MS = 200;
/** Rows of a list: the files, a menu, the results of a search. */
const ROWS = '[role=treeitem], [role=option], [role^=menuitem]';
/** Room between an element and its hint. */
const GAP = 6;
/** Room between a hint and the window's edges. */
const MARGIN = 8;

/** `isShortcut` says whether a title's last part, in brackets, is a shortcut: it's drawn as a key. */
export function installHints(isShortcut: (text: string) => boolean): void {
  const box = h('div', { class: 'popover hover-hint', attrs: { 'aria-hidden': 'true' } });
  /** What the pointer is on, and its title while it's blank. */
  let target: Element | null = null;
  let text = '';
  let timer = 0;
  let checks = 0;
  let shown = false;
  let hiddenAt = Number.NEGATIVE_INFINITY;
  const pointer = { x: 0, y: 0 };
  /** Where the pointer was at a press or a key: no hint until it has moved on to something else. */
  let quietAt: { x: number; y: number } | null = null;

  /** The page gave it another title meanwhile. */
  const retitled = (): void => {
    if (!target) return;
    text = target.getAttribute('title') ?? '';
    blank(target);
    if (!text) hide();
    else if (shown) show();
    else if (!timer && !quietAt) wait();
  };
  const titles = new MutationObserver(retitled);

  function blank(el: Element): void {
    el.setAttribute('title', '');
    titles.takeRecords(); // that was us
  }

  function enter(el: Element): void {
    target = el;
    text = el.getAttribute('title') ?? '';
    titles.observe(el, { attributeFilter: ['title'] });
    blank(el);
    if (!text || quietAt) hide();
    else if (shown || performance.now() - hiddenAt < GRACE_MS) show();
    else wait();
  }

  function leave(): void {
    if (!target) return;
    if (titles.takeRecords().length) text = target.getAttribute('title') ?? '';
    titles.disconnect();
    target.setAttribute('title', text);
    target = null;
  }

  function wait(): void {
    clearTimeout(timer);
    timer = window.setTimeout(show, WAIT_MS);
  }

  function hide(): void {
    clearTimeout(timer);
    timer = 0;
    if (!shown) return;
    shown = false;
    clearInterval(checks);
    hiddenAt = performance.now();
    box.classList.remove('shown');
  }

  function show(): void {
    clearTimeout(timer);
    timer = 0;
    // Not over the menu it has just opened.
    if (!target || (target.hasAttribute('aria-haspopup') && target.getAttribute('aria-expanded') === 'true')) {
      hide();
      return;
    }
    const [, label, last] = /^(.*) \(([^()]+)\)$/s.exec(text) ?? [];
    if (last && isShortcut(last)) box.replaceChildren(label, h('kbd', { text: last }));
    else box.textContent = text;
    if (!box.isConnected) document.body.append(box);
    place(target);
    if (shown) return;
    shown = true;
    box.classList.add('shown');
    // The browser doesn't tell when what's under a pointer at rest goes away or is drawn anew.
    checks = window.setInterval(() => {
      const under = document.elementFromPoint(pointer.x, pointer.y);
      if (!target?.contains(under)) over(under);
    }, CHECK_MS);
  }

  /**
   * Under the element, or above it where there's no room; at the pointer on a big one. Beside
   * a row of a list, not over the next ones.
   */
  function place(el: Element): void {
    const r = el.getBoundingClientRect();
    const [width, height] = [box.offsetWidth, box.offsetHeight];
    if (el.matches(ROWS) && r.right + GAP + width <= window.innerWidth - MARGIN) {
      box.style.left = `${Math.round(r.right + GAP)}px`;
      box.style.top = `${Math.round(Math.max(MARGIN, Math.min(r.top, window.innerHeight - height - MARGIN)))}px`;
      return;
    }
    const x = r.width > 240 ? pointer.x : r.left + r.width / 2;
    const [top, bottom] = r.height > 80 ? [pointer.y - GAP, pointer.y + 3 * GAP] : [r.top, r.bottom];
    const below = bottom + GAP;
    const above = below + height > window.innerHeight - MARGIN;
    box.style.left = `${Math.round(Math.max(MARGIN, Math.min(x - width / 2, window.innerWidth - width - MARGIN)))}px`;
    box.style.top = `${Math.round(Math.max(MARGIN, above ? top - GAP - height : below))}px`;
  }

  /** Puts the hint away until the pointer is on something else. */
  function quiet(): void {
    quietAt = { ...pointer };
    hide();
    hiddenAt = Number.NEGATIVE_INFINITY;
  }

  /** The pointer is on `el` now. */
  function over(el: Element | null): void {
    const next = el?.closest('[title]') ?? null;
    if (next === target) return;
    leave();
    if (quietAt && (quietAt.x !== pointer.x || quietAt.y !== pointer.y)) quietAt = null;
    if (next) enter(next);
    else hide();
  }

  const moved = (e: PointerEvent): void => {
    pointer.x = e.clientX;
    pointer.y = e.clientY;
  };
  document.addEventListener('pointermove', moved, { capture: true, passive: true });
  document.addEventListener(
    'pointerover',
    (e) => {
      moved(e);
      if (e.buttons) quiet(); // dragging something over it
      over(e.pointerType !== 'touch' && e.target instanceof Element ? e.target : null);
    },
    true,
  );
  document.documentElement.addEventListener('pointerleave', () => {
    leave();
    hide();
  });
  document.addEventListener(
    'pointerdown',
    (e) => {
      moved(e);
      quiet();
    },
    true,
  );
  document.addEventListener('keydown', quiet, true);
  document.addEventListener('wheel', quiet, { capture: true, passive: true });
  window.addEventListener('blur', quiet);
}
