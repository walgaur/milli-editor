// Notes at the bottom right (errors from background actions, notices), stacked: a new one
// goes under the others, none replaces another. A notice goes after a few seconds, an
// error after a few more; hovering one holds it, a click takes it away. One with a button
// ("Reload") stays until it's used or dismissed; with "Undo", as long as an error.
import { dismissToast, store, type Toast } from '../state/appState';
import { h } from '../util/dom';

const NOTICE_MS = 4500;
/** Errors stay longer: they may need reading. */
const ERROR_MS = 8000;

export function mountToast(parent: HTMLElement): void {
  const stack = h('div', { class: 'toasts', attrs: { role: 'status', 'aria-live': 'polite' } });
  parent.append(stack);
  /** The notes shown, by id: kept as they are while they stay (their time runs on). */
  const shown = new Map<number, { el: HTMLElement; stop: () => void }>();

  store.select(
    (s) => s.toasts,
    (toasts) => {
      const ids = new Set(toasts.map((t) => t.id));
      for (const [id, t] of shown) {
        if (ids.has(id)) continue;
        t.stop();
        t.el.remove();
        shown.delete(id);
      }
      for (const toast of toasts) {
        let t = shown.get(toast.id);
        if (!t) {
          t = note(toast);
          shown.set(toast.id, t);
        }
        stack.append(t.el); // in order, oldest first (a node already there just stays put)
      }
    },
  );
}

function note(toast: Toast): { el: HTMLElement; stop: () => void } {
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
  return { el, stop };
}
