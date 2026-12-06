// A single floating context menu, closed by click-away, Escape, blur, scroll or resize.
import { h } from '../util/dom';

export interface MenuItem {
  label: string;
  action: () => void;
  danger?: boolean;
  /** Tooltip (e.g. the full path of a shortened label). */
  title?: string;
  /** A check box item: ticked or not. */
  checked?: boolean;
}

/** A non-clickable section title. */
export interface MenuHeading {
  heading: string;
}

/** `null` renders a separator. */
export type MenuEntry = MenuItem | MenuHeading | null;

let current: HTMLElement | null = null;
/** The element the open menu belongs to (clicking it again closes the menu). */
let currentAnchor: HTMLElement | null = null;
let cleanup: (() => void) | null = null;

export function closeContextMenu(): void {
  cleanup?.();
  cleanup = null;
  current?.remove();
  current = null;
  currentAnchor = null;
}

/** Whether the menu is open for `anchor` (a button that toggles its menu). */
export function contextMenuOpenFor(anchor: HTMLElement): boolean {
  return current !== null && currentAnchor === anchor;
}

/**
 * Opens the menu at (x, y). With `anchor` (the button that opened it) a press on that button
 * doesn't close the menu first, so the button's click can close it (see contextMenuOpenFor).
 */
export function showContextMenu(x: number, y: number, entries: MenuEntry[], anchor?: HTMLElement): void {
  closeContextMenu();
  const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  /** Focus goes back where it was (unless the action moved it), not to the page. */
  const restoreFocus = (): void => {
    if (document.activeElement === document.body && opener?.isConnected) opener.focus({ preventScroll: true });
  };

  const items = entries.map((entry) => {
    if (entry === null) return h('div', { class: 'menu-separator', attrs: { role: 'separator' } });
    if ('heading' in entry) return h('div', { class: 'menu-heading', attrs: { role: 'presentation' }, text: entry.heading });
    const checkable = entry.checked !== undefined;
    return h('button', {
      class: `menu-item${entry.danger ? ' danger' : ''}${checkable ? ' checkable' : ''}${entry.checked ? ' checked' : ''}`,
      text: entry.label,
      title: entry.title ?? '',
      attrs: checkable ? { role: 'menuitemcheckbox', 'aria-checked': String(entry.checked) } : { role: 'menuitem' },
      on: {
        click: () => {
          closeContextMenu();
          restoreFocus();
          entry.action();
        },
      },
    });
  });
  const menu = h('div', { class: 'context-menu', attrs: { role: 'menu' } }, items);
  document.body.append(menu);

  // Keep the menu inside the viewport.
  const rect = menu.getBoundingClientRect();
  menu.style.left = `${Math.min(x, window.innerWidth - rect.width - 4)}px`;
  menu.style.top = `${Math.min(y, window.innerHeight - rect.height - 4)}px`;

  const buttons = items.filter((el): el is HTMLButtonElement => el instanceof HTMLButtonElement);
  buttons[0]?.focus();

  const onPointer = (e: PointerEvent): void => {
    if (!menu.contains(e.target as Node) && !anchor?.contains(e.target as Node)) closeContextMenu();
  };
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.preventDefault();
      closeContextMenu();
      restoreFocus();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const next = e.key === 'ArrowDown' ? i + 1 : i - 1;
      buttons[(next + buttons.length) % buttons.length]?.focus();
    }
  };
  const close = (): void => closeContextMenu();

  document.addEventListener('pointerdown', onPointer, true);
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('blur', close);
  window.addEventListener('resize', close);
  document.addEventListener('scroll', close, true);
  cleanup = () => {
    document.removeEventListener('pointerdown', onPointer, true);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('blur', close);
    window.removeEventListener('resize', close);
    document.removeEventListener('scroll', close, true);
  };
  current = menu;
  currentAnchor = anchor ?? null;
}
