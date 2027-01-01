// Minimal DOM construction helper (no framework).

type Child = Node | string | null | undefined | false;

export interface Props {
  class?: string;
  text?: string;
  title?: string;
  attrs?: Record<string, string>;
  dataset?: Record<string, string>;
  on?: { [K in keyof HTMLElementEventMap]?: (event: HTMLElementEventMap[K]) => void };
}

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, children: Child[] = []): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props.class) el.className = props.class;
  if (props.text !== undefined) el.textContent = props.text;
  if (props.title) el.title = props.title;
  if (props.attrs) for (const [k, v] of Object.entries(props.attrs)) el.setAttribute(k, v);
  if (props.dataset) Object.assign(el.dataset, props.dataset);
  if (props.on) {
    for (const [type, handler] of Object.entries(props.on)) {
      el.addEventListener(type, handler as EventListener);
    }
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child);
  }
  return el;
}

/** Parses a trusted, static SVG string (icons bundled with the app). */
export function svg(markup: string): SVGElement {
  const template = document.createElement('template');
  template.innerHTML = markup.trim();
  return template.content.firstElementChild as SVGElement;
}

/**
 * Makes a mouse wheel scroll a sideways-scrolling row (tabs) left and right while it has
 * more than fits; a trackpad's sideways swipe works as it is.
 */
export function wheelScrollsSideways(row: HTMLElement): void {
  row.addEventListener(
    'wheel',
    (e) => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && row.scrollWidth > row.clientWidth) {
        row.scrollLeft += e.deltaY;
        e.preventDefault();
      }
    },
    { passive: false },
  );
}

/** Scrolls a sideways row (only it) so `item` is in view, with a little room beside it. */
export function scrollIntoRow(row: HTMLElement, item: HTMLElement, room = 12): void {
  const left = item.offsetLeft - row.offsetLeft;
  if (left < row.scrollLeft) row.scrollLeft = left - room;
  else if (left + item.offsetWidth > row.scrollLeft + row.clientWidth) row.scrollLeft = left + item.offsetWidth - row.clientWidth + room;
}

/**
 * Left and Right in a row of tabs go to the one beside the focused one, and open it. (The
 * focus goes first: what opens then knows that it's being looked through by keyboard.)
 */
export function arrowKeys(row: HTMLElement): void {
  row.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const tabs = [...row.querySelectorAll<HTMLElement>('[role=tab]')];
    const at = tabs.indexOf(e.target as HTMLElement); // not in a box inside one (a rename)
    const next = at < 0 ? undefined : tabs[at + (e.key === 'ArrowLeft' ? -1 : 1)];
    if (!next) return;
    e.preventDefault();
    next.focus();
    next.click();
  });
}

export function clearChildren(el: Element): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

export function isMac(): boolean {
  return /Mac|iPhone|iPad/.test(navigator.platform);
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** The open modals, innermost last: only the innermost one keeps focus. */
const traps: HTMLElement[] = [];

/**
 * Keeps keyboard focus in a modal: Tab and Shift+Tab go round its controls instead of into the
 * page behind it. The returned function ends that and puts focus back where it was before
 * (unless it has moved on from the modal meanwhile, e.g. to a file that was opened).
 */
export function trapFocus(modal: HTMLElement): () => void {
  const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  traps.push(modal);
  const onKey = (e: KeyboardEvent): void => {
    if (e.key !== 'Tab' || traps.at(-1) !== modal) return;
    const items = [...modal.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.getClientRects().length > 0);
    const active = document.activeElement;
    const i = items.indexOf(active as HTMLElement);
    if (items.length === 0) {
      e.preventDefault();
    } else if (!modal.contains(active) || (e.shiftKey && i === 0) || (!e.shiftKey && i === items.length - 1)) {
      e.preventDefault();
      (e.shiftKey ? items[items.length - 1] : items[0]).focus();
    }
  };
  document.addEventListener('keydown', onKey, true);
  return () => {
    document.removeEventListener('keydown', onKey, true);
    traps.splice(traps.indexOf(modal), 1);
    const now = document.activeElement;
    if (previous?.isConnected && (now === null || now === document.body || modal.contains(now))) previous.focus();
  };
}
