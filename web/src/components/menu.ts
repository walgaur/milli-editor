// Menus. Two looks, one behaviour: a menu of actions at a point (a right-click, or below a
// button), and a picker with a title that opens above or below a button (the status bar's
// and the top bar's choices). One menu is open at a time; arrow keys move, Enter picks,
// Escape or a press outside closes it (util/floating.ts). A picker's items can preview
// themselves (color themes, shown live while moving through them); closing without
// picking puts the saved choice back.
import { cancelPreview } from '../state/settings';
import { h } from '../util/dom';
import { type Floating, openFloating, placeAt, placeNear } from '../util/floating';
import { type IconName, icon } from '../util/icons';

export interface MenuItem {
  label: string;
  /** A second line (in a picker). */
  hint?: string;
  /** Tooltip (e.g. the full path of a shortened label). */
  title?: string;
  /** A tick: in a picker, the current choice; in a menu, something that's on. */
  checked?: boolean;
  danger?: boolean;
  /** Shows the item live without saving it, while it's focused or hovered (in a picker). */
  preview?(): void;
  run(): void;
}

/** A non-clickable section title. */
export interface MenuHeading {
  heading: string;
}

/** A few choices beside each other, as small pictures (only in a menu). */
export interface MenuPictures {
  pictures: { label: string; icon: IconName /** It's so now. */; on?: boolean; run(): void }[];
}

/** `null` is a separator line. */
export type MenuEntry = MenuItem | MenuHeading | null;

let current: { floating: Floating; anchor: HTMLElement | null } | null = null;

export function closeMenu(): void {
  current?.floating.close();
}

/** Whether the open menu belongs to `anchor` (its button). */
export function menuOpenFor(anchor: HTMLElement): boolean {
  return current !== null && current.anchor === anchor;
}

/**
 * A menu of actions at (x, y). With `anchor` (the button that opened it), a press on that
 * button doesn't close it first, so the button can toggle it (see menuOpenFor).
 */
export function showMenu(entries: (MenuEntry | MenuPictures)[], x: number, y: number, anchor?: HTMLElement): void {
  closeMenu();
  const buttons: HTMLButtonElement[] = [];
  /** First: focus goes back where it was, then the action may move it. */
  const pick = (run: () => void): void => {
    closeMenu();
    run();
  };
  const rows = entries.map((entry) => {
    if (entry === null) return h('div', { class: 'menu-separator', attrs: { role: 'separator' } });
    if ('heading' in entry) return h('div', { class: 'menu-heading', attrs: { role: 'presentation' }, text: entry.heading });
    if ('pictures' in entry) {
      const pictures = entry.pictures.map((p) =>
        h(
          'button',
          {
            class: `menu-picture${p.on ? ' on' : ''}`,
            title: p.label,
            attrs: {
              type: 'button',
              ...(p.on === undefined ? { role: 'menuitem' } : { role: 'menuitemradio', 'aria-checked': String(p.on) }),
              'aria-label': p.label,
            },
            on: { click: () => pick(p.run) },
          },
          [icon(p.icon)],
        ),
      );
      buttons.push(...pictures);
      return h('div', { class: 'menu-pictures', attrs: { role: 'group' } }, pictures);
    }
    const checkable = entry.checked !== undefined;
    const button = h('button', {
      class: `menu-item${entry.danger ? ' danger' : ''}${checkable ? ' checkable' : ''}${entry.checked ? ' checked' : ''}`,
      text: entry.label,
      title: entry.title ?? '',
      attrs: checkable ? { role: 'menuitemcheckbox', 'aria-checked': String(entry.checked) } : { role: 'menuitem' },
      on: { click: () => pick(entry.run) },
    });
    buttons.push(button);
    return button;
  });
  const menu = h('div', { class: 'popover context-menu', attrs: { role: 'menu' } }, rows);
  open(menu, buttons, anchor ?? null);
  placeAt(menu, x, y);
  buttons[0]?.focus();
}

/** A picker for `anchor` with a title (or, if it's open for that anchor, closes it). */
export function togglePicker(anchor: HTMLElement, title: string, entries: MenuEntry[], side: 'above' | 'below' = 'above'): void {
  const wasOpen = menuOpenFor(anchor);
  closeMenu();
  if (wasOpen) return;

  const buttons: HTMLButtonElement[] = [];
  const rows = entries.map((entry) => {
    if (entry === null) return h('div', { class: 'popup-separator', attrs: { role: 'separator' } });
    if ('heading' in entry) return h('div', { class: 'popup-group', attrs: { role: 'presentation' }, text: entry.heading });
    const check = h('span', { class: 'popup-check' });
    if (entry.checked) check.append(icon('check'));
    const button = h(
      'button',
      {
        class: `popup-item${entry.checked ? ' checked' : ''}`,
        title: entry.title ?? '',
        attrs: { type: 'button', role: 'menuitemradio', 'aria-checked': String(!!entry.checked) },
        on: {
          click: () => {
            entry.run(); // before closing: choosing ends the preview without reverting it
            closeMenu();
          },
          focus: () => entry.preview?.(),
          mouseenter: (e) => (e.currentTarget as HTMLElement).focus({ preventScroll: true }),
        },
      },
      [
        check,
        h('span', { class: 'popup-text' }, [
          h('span', { class: 'popup-label', text: entry.label }),
          entry.hint ? h('span', { class: 'popup-hint', text: entry.hint }) : null,
        ]),
      ],
    );
    buttons.push(button);
    return button;
  });
  const menu = h('div', { class: 'popover popup-menu', attrs: { role: 'menu', 'aria-label': title } }, [
    h('div', { class: 'popup-title', text: title }),
    ...rows,
  ]);
  open(menu, buttons, anchor, cancelPreview); // closed without picking: the saved choice comes back
  placeNear(menu, anchor, side, 'start');
  if (side === 'below') menu.style.maxHeight = `${window.innerHeight - anchor.getBoundingClientRect().bottom - 18}px`;

  const chosen = buttons.find((b) => b.classList.contains('checked'));
  (chosen ?? buttons[0])?.focus({ preventScroll: true });
  chosen?.scrollIntoView({ block: 'center' }); // long lists scroll: the current choice in view
}

/** Shows a menu, with arrow keys moving through its items; the only open one. */
function open(menu: HTMLElement, buttons: HTMLButtonElement[], anchor: HTMLElement | null, onClose?: () => void): void {
  const floating = openFloating(menu, {
    anchor: anchor ?? undefined,
    closeOnWindowChange: true,
    onKey: (e) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const next = i + (e.key === 'ArrowDown' ? 1 : -1);
      buttons[(next + buttons.length) % buttons.length]?.focus();
    },
    onClose: () => {
      if (current?.floating === floating) current = null;
      onClose?.();
    },
  });
  current = { floating, anchor };
}
