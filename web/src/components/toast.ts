// Transient notification at the bottom of the window (errors from background actions).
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
      el.textContent = toast.message;
      el.className = `toast ${toast.kind}`;
      el.hidden = false;
      timer = setTimeout(() => store.set({ toast: null }), VISIBLE_MS);
    },
  );
  el.addEventListener('click', () => store.set({ toast: null }));
}
