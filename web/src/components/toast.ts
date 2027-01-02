// Notes at the bottom right (errors from background actions, notices), stacked: a new one
// goes under the others, none replaces another. A notice goes after a few seconds, an
// error after a few more; hovering one holds it, a click takes it away. One with a button
// ("Reload") stays until it's used or dismissed; with "Undo", as long as an error.
import { dismissToast, store, type Toast } from '../state/appState';
import { h } from '../util/dom';
import { type Kept, keyedList } from '../util/keyed';
import { leave } from '../util/motion';

const NOTICE_MS = 4500;
/** Errors stay longer: they may need reading. */
const ERROR_MS = 8000;

export function mountToast(parent: HTMLElement): void {
  const stack = h('div', { class: 'toasts', attrs: { role: 'status', 'aria-live': 'polite' } });
  parent.append(stack);
  // Oldest first. One that stays is left alone: its time runs on, and it doesn't come in again.
  store.select(
    (s) => s.toasts,
    keyedList<Toast>(stack, (t) => t.id, note),
  );
}

function note(toast: Toast): Kept<Toast> {
  const el = h('div', { class: `toast ${toast.kind}` }, [h('span', { text: toast.message })]);
  const action = toast.action;
  if (action) {
    el.append(
      h('button', {
        class: 'btn btn-small btn-primary toast-action',
        text: action.label,
        attrs: { type: 'button' },
        on: {
          click: (e) => {
            e.stopPropagation();
            dismissToast(toast.id);
            action.run();
          },
        },
      }),
    );
  }
  el.addEventListener('click', () => dismissToast(toast.id));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = (): void => clearTimeout(timer);
  const start = (): void => {
    stop();
    if (action && !action.brief) return;
    timer = setTimeout(() => dismissToast(toast.id), toast.kind === 'error' || action ? ERROR_MS : NOTICE_MS);
  };
  el.addEventListener('mouseenter', stop); // held while read
  el.addEventListener('mouseleave', start);
  start();
  return {
    el,
    removed() {
      stop();
      // (Said again, it's the new one that's seen.)
      const again = store.get().toasts.some((t) => t.message === toast.message && t.kind === toast.kind);
      if (!again) leave(el, 110, { opacity: '0', translate: '0 4px' });
    },
  };
}
