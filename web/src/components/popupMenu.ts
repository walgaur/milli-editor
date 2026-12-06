// A small menu that opens above an anchor (status bar items), or below it (top bar). Arrow keys move, Enter picks,
// Escape or any outside click closes it. One menu is open at a time. Items with a preview
// (color themes) are shown live while moving through them; closing without picking puts the
// saved choice back.

import { cancelPreview } from '../state/settings';
import { h } from '../util/dom';
import { icon } from '../util/icons';

export interface MenuItem {
  label: string;
  hint?: string;
  checked?: boolean;
  /** Items with a group get a heading where the group changes (e.g. "Dark", "Light"). */
  group?: string;
  onSelect(): void;
  /** A thin line above the item (for an action after a list of choices). */
  separated?: boolean;
  /** Shows the item live without saving it (while it is focused or hovered). */
  preview?(): void;
}

let openMenu: { close(): void } | null = null;

export function closePopupMenu(): void {
  openMenu?.close();
}

/** Opens a menu for `anchor` (or closes it if it is already open for that anchor). */
export function togglePopupMenu(anchor: HTMLElement, title: string, items: MenuItem[], placement: 'above' | 'below' = 'above'): void {
  const wasOpenHere = anchor.getAttribute('aria-expanded') === 'true';
  closePopupMenu();
  if (wasOpenHere) return;

  const buttons = items.map((item) => {
    const check = h('span', { class: 'popup-check' });
    if (item.checked) check.append(icon('check', 14));
    return h(
      'button',
      {
        class: `popup-item${item.checked ? ' checked' : ''}`,
        attrs: { type: 'button', role: 'menuitemradio', 'aria-checked': String(!!item.checked) },
        on: {
          click: () => {
            item.onSelect(); // before close: choosing ends the preview without reverting
            close();
            // Back to the button (unless the choice moved focus elsewhere), like Escape.
            if (document.activeElement === document.body && anchor.isConnected) anchor.focus({ preventScroll: true });
          },
          focus: () => item.preview?.(),
          mouseenter: (e) => (e.currentTarget as HTMLElement).focus({ preventScroll: true }),
        },
      },
      [
        check,
        h('span', { class: 'popup-text' }, [
          h('span', { class: 'popup-label', text: item.label }),
          item.hint ? h('span', { class: 'popup-hint', text: item.hint }) : null,
        ]),
      ],
    );
  });
  const rows: HTMLElement[] = [];
  let group: string | undefined;
  items.forEach((item, i) => {
    if (item.group && item.group !== group)
      rows.push(h('div', { class: 'popup-group', attrs: { role: 'presentation' }, text: item.group }));
    group = item.group;
    if (item.separated) rows.push(h('div', { class: 'popup-separator', attrs: { role: 'separator' } }));
    rows.push(buttons[i]);
  });
  const menu = h('div', { class: 'popup-menu', attrs: { role: 'menu', 'aria-label': title } }, [
    h('div', { class: 'popup-title', text: title }),
    ...rows,
  ]);
  document.body.append(menu);

  // Above (or below) the anchor, kept inside the window.
  const a = anchor.getBoundingClientRect();
  const m = menu.getBoundingClientRect();
  const left = Math.max(8, Math.min(a.left, window.innerWidth - m.width - 8));
  menu.style.left = `${left}px`;
  if (placement === 'below') {
    menu.style.top = `${a.bottom + 6}px`;
    menu.style.maxHeight = `${window.innerHeight - a.bottom - 18}px`;
  } else {
    menu.style.bottom = `${window.innerHeight - a.top + 6}px`;
  }

  anchor.setAttribute('aria-expanded', 'true');
  (buttons.find((b) => b.classList.contains('checked')) ?? buttons[0])?.focus({ preventScroll: true });
  // Long lists scroll: bring the current choice into view.
  buttons.find((b) => b.classList.contains('checked'))?.scrollIntoView({ block: 'center' });

  const onKey = (e: KeyboardEvent): void => {
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
      anchor.focus();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = (i + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
      buttons[next]?.focus();
    }
  };
  const onDown = (e: MouseEvent): void => {
    if (!menu.contains(e.target as Node) && !anchor.contains(e.target as Node)) close();
  };
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('mousedown', onDown, true);
  window.addEventListener('resize', close);

  function close(): void {
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('mousedown', onDown, true);
    window.removeEventListener('resize', close);
    anchor.setAttribute('aria-expanded', 'false');
    menu.remove();
    cancelPreview(); // closed without picking: back to the saved choice
    if (openMenu === handle) openMenu = null;
  }
  const handle = { close };
  openMenu = handle;
}
