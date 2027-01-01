// Renaming in place: a name becomes a text box, and a name again.
import { h } from '../util/dom';

interface NameBox {
  value: string;
  /** For a screen reader. */
  label: string;
  maxLength?: number;
  /** How much of it is selected at first (default: all). */
  selected?: number;
  /** A click elsewhere takes the new name; else only Enter does. */
  saveOnLeave?: boolean;
  /** Takes the new name. What it returns says why it can't be: the box stays. */
  save(name: string): undefined | Promise<string | undefined>;
  /** The name is back. left: the keyboard went elsewhere already. */
  done(left: boolean): void;
}

/** Puts a text box in place of `name` until Enter, Escape or a click elsewhere. */
export function editName(name: HTMLElement, o: NameBox): void {
  const box = h('input', {
    class: 'name-box',
    attrs: { type: 'text', spellcheck: 'false', 'aria-label': o.label, ...(o.maxLength ? { maxlength: String(o.maxLength) } : {}) },
  });
  box.value = o.value;
  let busy = false;
  let ended = false;
  const end = (left = false): void => {
    if (ended) return;
    ended = true; // (taking the box away is a blur too)
    box.replaceWith(name);
    o.done(left);
  };
  const save = async (left = false): Promise<void> => {
    if (busy || ended) return;
    const to = box.value.trim();
    busy = true;
    const refused = to === o.value ? undefined : await o.save(to);
    busy = false;
    if (refused === undefined) {
      end(left);
      return;
    }
    box.classList.add('invalid');
    box.title = refused;
    box.focus();
  };
  box.addEventListener('keydown', (e) => {
    e.stopPropagation(); // typing a name runs no shortcuts
    if (e.key !== 'Enter' && e.key !== 'Escape') return;
    e.preventDefault();
    if (e.key === 'Enter') void save();
    else end();
  });
  box.addEventListener('input', () => {
    box.classList.remove('invalid');
    box.title = '';
  });
  // Its clicks are its own, and its menu too (paste).
  for (const type of ['pointerdown', 'mousedown', 'click', 'dblclick', 'contextmenu'] as const)
    box.addEventListener(type, (e) => e.stopPropagation());
  box.addEventListener('blur', () => {
    if (o.saveOnLeave) void save(true);
    else if (!busy) end(true);
  });
  name.replaceWith(box);
  box.focus();
  box.setSelectionRange(0, o.selected ?? box.value.length);
}
