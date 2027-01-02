// The frame every modal dialog shares: the dimmed backdrop (a click on it dismisses the
// dialog), Escape (only for the dialog on top), focus kept inside, and the closing fade.
import { h, trapFocus } from './dom';
import { moves } from './motion';

export interface ModalOptions {
  /** Escape, or a click on the backdrop. */
  dismiss(): void;
  /** Escape belongs to something inside (a shortcut being recorded): left alone. */
  escapeTaken?(): boolean;
  /** Escape does something first (clears a search): true when it did, so it doesn't dismiss. */
  escapeFirst?(): boolean;
}

export interface Modal {
  /** Removes it (with its fade). Closing twice is harmless. */
  close(): void;
}

/** Shows `dialog` (a `.modal`) above the page. */
export function openModal(dialog: HTMLElement, opts: ModalOptions): Modal {
  const backdrop = h('div', { class: 'modal-backdrop' }, [dialog]);
  backdrop.addEventListener('mousedown', (e) => {
    if (e.target !== backdrop) return;
    e.preventDefault(); // the keyboard goes back to where it was, not to what was pressed
    opts.dismiss();
  });
  const onKey = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape' || opts.escapeTaken?.()) return;
    const stack = document.querySelectorAll('.modal-backdrop:not(.closing)');
    if (stack[stack.length - 1] !== backdrop) return; // a dialog above this one has it
    e.preventDefault();
    e.stopPropagation();
    if (!opts.escapeFirst?.()) opts.dismiss();
  };
  document.addEventListener('keydown', onKey, true);
  document.body.append(backdrop);
  const releaseFocus = trapFocus(dialog);
  let closed = false;
  return {
    close() {
      if (closed) return;
      closed = true;
      document.removeEventListener('keydown', onKey, true);
      releaseFocus();
      backdrop.classList.add('closing');
      setTimeout(() => backdrop.remove(), moves() ? 100 : 0); // modal.css
    },
  };
}
