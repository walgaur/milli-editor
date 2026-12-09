// Notification at the bottom of the window (errors from background actions, notices). It
// goes after a few seconds, or when clicked; one with a button stays until it's used or
// dismissed.
import { store } from '../state/appState';
import { h } from '../util/dom';

const VISIBLE_MS = 4500;

export function mountToast(parent: HTMLElement): void {
  const el = h('div', { class: 'toast', attrs: { role: 'status', 'aria-live': 'polite' } });
  el.hidden = true;
  parent.append(el);
  let timer: ReturnType<typeof setTimeout> | undefined;

  store.select(
    (s) => s.toast,
    (toast) => {
      if (timer !== undefined) clearTimeout(timer);
      if (!toast) {
        el.hidden = true;
        return;
      }
      el.replaceChildren(h('span', { text: toast.message }));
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
                store.set({ toast: null });
                action.run();
              },
            },
          }),
        );
      }
      el.className = `toast ${toast.kind}`;
      el.hidden = false;
      if (!action) timer = setTimeout(() => store.set({ toast: null }), VISIBLE_MS);
    },
  );
  el.addEventListener('click', () => store.set({ toast: null }));
}
